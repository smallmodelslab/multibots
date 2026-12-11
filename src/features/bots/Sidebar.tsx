import { Grid2x2Plus, LogIn, LogOut, Search, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { UpdateState } from "@wrkrsh/electron-update/state";
import { cn } from "@/lib/utils";
import { botPreview, listTime } from "../../shared/preview";
import { unread as isUnread, waits as botWaits } from "../../shared/attention";
import type { Bot, Host } from "@wrkrsh/multibots-runtime";
import {
  botsKey,
  bridge,
  call,
  messageOf,
  patch,
  refresh,
  useBotsFailure,
} from "../data";
import type { FeaturePane } from "../feature";
import { Failure } from "../shell/Failure";
import { Hint } from "../shell/Hint";
import {
  createHoverCard,
  HoverCardBody,
  HoverCardLine,
} from "../shell/HoverCard";
import { PlusIcon } from "../shell/icons";
import {
  BotMarks,
  BotMenuItems,
  CreateItems,
  DialogItems,
  FeatureDialog,
  PaneButtons,
  SidebarSections,
  type ListedBot,
} from "../slots";
import { SidebarUpdate } from "../shell/SidebarUpdate";
import { toastError } from "../shell/Toasts";
import { UserAvatar } from "../shell/UserAvatar";
import { confirm } from "../ui/confirm";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { BotAvatar } from "./BotAvatar";
import { avatarSize, ChatRow, ChatRowPlaceholders } from "./ChatRow";
import { cue, settle } from "./avatars";
import { NewBotDialog } from "./NewBotDialog";
import { useSeen } from "./seen";

const cards = createHoverCard();

const pin = (bot: Bot, pinned: boolean) => {
  patch<Bot[]>(botsKey, (list) =>
    list.map((each) =>
      each.id === bot.id
        ? { ...each, pinnedAt: pinned ? Date.now() : null }
        : each,
    ),
  );
  call({ botId: bot.id, pinned, type: "bot.update" }).catch((error: unknown) =>
    toastError(messageOf(error)),
  );
};

const deletes = (bot: Bot) => ({
  action: "Delete",
  detail: "Its conversation, routines and files go with it.",
  title: `Delete ${bot.name}?`,
});
const remove = async (bot: Bot, asked: ListedBot["remove"]) => {
  if (!(await confirm(asked))) return;
  await call({ botId: bot.id, type: "bot.delete" }).catch((error: unknown) =>
    toastError(messageOf(error)),
  );
};

// What the mark on a bot's avatar says, for who can't see it.
const Waiting = ({ lines }: { lines: string[] }) =>
  lines.map((line) => (
    <span className="sr-only" key={line}>
      {line}.
    </span>
  ));

// When a bot last did something, which orders the list, newest first.
const activity = (bot: Bot) => bot.last?.at ?? bot.createdAt;

// A page the window shows in place of a conversation.
export type Pane = "plugins" | "settings" | FeaturePane;

// The chats as Messages lists them: the pinned bots in a grid at the top,
// every other bot of the user's below them, whichever computer runs it,
// newest first, then an update on its way, the user with their menu, and
// plugins and settings.
export const Sidebar = ({
  active,
  bots: own,
  hosts,
  listed: others,
  onPane,
  onSelect,
  pane,
  update,
  user,
  signedIn,
}: {
  active: Bot | null;
  // Null until this computer's are known.
  bots: Bot[] | null;
  hosts: Host[];
  // Those of the features' own.
  listed: ListedBot[];
  onPane: (pane: Pane | null) => void;
  onSelect: (bot: Pick<Bot, "id">) => void;
  pane: Pane | null;
  update: UpdateState;
  user: string;
  signedIn: boolean;
}) => {
  const bots = useMemo(
    () => own && [...own, ...others.map(({ bot }) => bot)],
    [others, own],
  );
  const other = useCallback(
    (bot: Bot) => others.find((each) => each.bot.id === bot.id),
    [others],
  );
  const pins = (bot: Bot, pinned: boolean) =>
    other(bot) ? other(bot)!.pin(pinned) : pin(bot, pinned);
  const removes = (bot: Bot) => other(bot)?.remove ?? deletes(bot);
  // What of a bot's waits for the user: the drafts to send or not, the cards
  // to decide, and what its feature asks.
  const waits = useCallback(
    (bot: Bot) => [
      ...botWaits(bot),
      ...(other(bot)?.asks ? [other(bot)!.asks!] : []),
    ],
    [other],
  );
  const [search, setSearch] = useState<string | null>(null);
  // What was picked of the New menu: a new bot, or a feature's dialog.
  const [making, setMaking] = useState({ open: false, what: "bot" });
  const make = (what: string) => setMaking({ open: true, what });
  const setOpen = (open: boolean) => setMaking((now) => ({ ...now, open }));
  const newButton = useRef<HTMLButtonElement>(null);
  // Or a feature's page, which then has the focus, not the menu's button.
  const went = useRef(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const seen = useSeen();
  const failure = useBotsFailure();
  const self = hosts[0]!;

  useEffect(() => {
    for (const bot of bots ?? [])
      settle(
        bot,
        bot.working ? "working" : waits(bot).length ? "asking" : "resting",
        bot.working,
      );
  }, [bots, waits]);

  const query = search?.trim().toLowerCase() ?? "";
  const pinned = query
    ? []
    : (bots ?? [])
        .filter((bot) => bot.pinnedAt !== null)
        .sort((a, b) => a.pinnedAt! - b.pinnedAt!);
  const listed = (bots ?? [])
    .filter((bot) =>
      query
        ? `${bot.name} ${bot.last?.text ?? ""}`.toLowerCase().includes(query)
        : bot.pinnedAt === null,
    )
    .sort((a, b) => activity(b) - activity(a));
  const select = (bot: Bot) => {
    if (active?.id !== bot.id) cue(bot.id, "greeted");
    onSelect(bot);
  };
  const isActive = (bot: Bot) => !pane && active?.id === bot.id;
  // What the conversation on screen says is seen as it comes; marked unread
  // by the user, it stays so until they come back to it.
  const unread = (bot: Bot) =>
    isUnread(bot, seen[bot.id]) &&
    (!isActive(bot) || seen[bot.id]?.id === null);
  // What it asks of the user, then what it is doing, in place of what it last
  // said.
  const status = (bot: Bot) => {
    const asks = waits(bot)[0];
    return asks
      ? { kind: "asking" as const, text: asks }
      : bot.working
        ? { kind: "working" as const, text: bot.working }
        : null;
  };
  // What a bot's row or pin has no room for; `shown` is the line its row has.
  const card = (bot: Bot, shown?: string) => {
    const host = hosts.find((each) => each.id === bot.server);
    return (
      <HoverCardBody title={bot.name}>
        <BotMarks bot={bot} inCard />
        {bot.instructions ? (
          <HoverCardLine kind="text">{bot.instructions}</HoverCardLine>
        ) : null}
        {[bot.working, ...waits(bot)].map((line) =>
          line && line !== shown ? (
            <HoverCardLine key={line}>{line}</HoverCardLine>
          ) : null,
        )}
        {host && !host.self ? (
          <HoverCardLine>On {host.name}</HoverCardLine>
        ) : null}
        {other(bot) ? <HoverCardLine>{other(bot)!.note}</HoverCardLine> : null}
      </HoverCardBody>
    );
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        {search === null ? (
          <>
            <Hint label="Search" side="bottom">
              <button
                aria-label="Search"
                className="icon-button sidebar-round"
                onClick={() => setSearch("")}
                type="button"
              >
                <Search aria-hidden size={16} strokeWidth={1.5} />
              </button>
            </Hint>
            <Menu
              onOpenChange={(open) => {
                if (open) went.current = false;
              }}
            >
              <Hint label="New" side="bottom">
                <MenuTrigger
                  aria-label="New"
                  className="icon-button sidebar-round"
                  ref={newButton}
                >
                  <PlusIcon />
                </MenuTrigger>
              </Hint>
              <MenuContent align="end" finalFocus={() => !went.current}>
                <MenuItem onClick={() => make("bot")}>New bot</MenuItem>
                <CreateItems
                  onPane={(next) => {
                    went.current = true;
                    onPane(next);
                  }}
                />
                <DialogItems hosts={hosts} onPick={make} />
              </MenuContent>
            </Menu>
          </>
        ) : (
          <input
            aria-label="Search bots"
            autoFocus
            className="sidebar-search"
            onBlur={() => {
              if (!search.trim()) setSearch(null);
            }}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setSearch(null);
            }}
            placeholder="Search"
            value={search}
          />
        )}
      </div>
      <NewBotDialog
        finalFocus={newButton}
        hues={(bots ?? []).map((bot) => bot.hue)}
        onMultibot={(botId) => onSelect({ id: botId })}
        onOpenChange={setOpen}
        open={making.open && making.what === "bot"}
      />
      <FeatureDialog
        finalFocus={newButton}
        onOpenChange={setOpen}
        onSelect={onSelect}
        open={making.open}
        picked={making.what}
      />
      <cards.Cards />
      {pinned.length ? (
        <div className="sidebar-pins">
          {pinned.map((bot) => (
            <ContextMenu key={bot.id}>
              <ContextMenuTrigger className="sidebar-pin-slot">
                <cards.Trigger
                  aria-current={isActive(bot) ? "page" : undefined}
                  card={card(bot)}
                  className={cn(
                    "sidebar-pin glow",
                    isActive(bot) && "is-active",
                  )}
                  onClick={() => select(bot)}
                  type="button"
                >
                  <BotAvatar
                    bot={bot}
                    size={56}
                    waiting={waits(bot).length > 0}
                    working={Boolean(bot.working)}
                  />
                  <Waiting lines={waits(bot)} />
                  <span className="sidebar-pin-name">
                    {unread(bot) ? (
                      <span aria-label="Unread" className="chat-row-unread" />
                    ) : null}
                    <span className="truncate">{bot.name}</span>
                    <BotMarks bot={bot} />
                  </span>
                </cards.Trigger>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <MenuItem onClick={() => pins(bot, false)}>Unpin</MenuItem>
                {other(bot) ? null : (
                  <BotMenuItems bot={bot} hosts={hosts} onSelect={onSelect} />
                )}
                <MenuItem
                  onClick={() => void remove(bot, removes(bot))}
                  variant="destructive"
                >
                  {removes(bot).action}
                </MenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </div>
      ) : null}
      <div className="sidebar-scroll">
        <SidebarSections
          active={active}
          bots={own}
          hosts={hosts}
          onPane={onPane}
          onSelect={onSelect}
          pane={pane}
          query={query}
        />
        <div className="sidebar-chats">
          {failure ? (
            <div className="sidebar-failure">
              <strong>
                {bots
                  ? "Couldn't refresh your bots"
                  : "Couldn't load your bots"}
              </strong>
              <Failure message={failure} onRetry={() => refresh(botsKey)} />
            </div>
          ) : null}
          {bots ? (
            listed.map((bot) => (
              <ContextMenu key={bot.id}>
                <ContextMenuTrigger>
                  <ChatRow
                    active={isActive(bot)}
                    avatar={
                      <>
                        <BotAvatar
                          bot={bot}
                          size={avatarSize}
                          waiting={waits(bot).length > 0}
                          working={Boolean(bot.working)}
                        />
                        <Waiting lines={waits(bot)} />
                      </>
                    }
                    card={card(bot, status(bot)?.text)}
                    cards={cards}
                    marks={<BotMarks bot={bot} />}
                    name={bot.name}
                    onSelect={() => select(bot)}
                    preview={botPreview(bot)}
                    status={status(bot)}
                    remove={{
                      label: `${removes(bot).action} ${bot.name}`,
                      onRemove: () => void remove(bot, removes(bot)),
                    }}
                    time={bot.last ? listTime(bot.last.at, now) : null}
                    unread={unread(bot)}
                  />
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <MenuItem onClick={() => pins(bot, true)}>Pin</MenuItem>
                  {other(bot) ? null : (
                    <BotMenuItems bot={bot} hosts={hosts} onSelect={onSelect} />
                  )}
                </ContextMenuContent>
              </ContextMenu>
            ))
          ) : failure ? null : (
            <ChatRowPlaceholders count={3} />
          )}
        </div>
      </div>
      <SidebarUpdate state={update} />
      <div className="sidebar-footer">
        <Menu>
          <MenuTrigger className="sidebar-profile glow">
            <UserAvatar person={{ name: user, picture: null }} size={30} />
            <span className="sidebar-profile-text">
              <span className="sidebar-profile-name">{user}</span>
              {self.server && !self.model ? (
                <span className="sidebar-profile-note">Sign in to ChatGPT</span>
              ) : null}
            </span>
          </MenuTrigger>
          <MenuContent className="min-w-56" side="top">
            <MenuItem onClick={() => onPane("settings")}>
              <Settings aria-hidden size={16} strokeWidth={1.5} />
              Settings
            </MenuItem>
            {!self.server ? null : signedIn ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => void bridge.signOut()}>
                  <LogOut aria-hidden size={16} strokeWidth={1.5} />
                  Sign out of ChatGPT
                </MenuItem>
              </>
            ) : (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => onPane("settings")}>
                  <LogIn aria-hidden size={16} strokeWidth={1.5} />
                  Sign in to ChatGPT
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
        <Hint label="Plugins">
          <button
            aria-current={pane === "plugins" ? "page" : undefined}
            aria-label="Plugins"
            className="icon-button sidebar-round"
            onClick={() => onPane("plugins")}
            type="button"
          >
            <Grid2x2Plus aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
        <PaneButtons onPane={onPane} pane={pane} />
        <Hint label="Settings">
          <button
            aria-current={pane === "settings" ? "page" : undefined}
            aria-label="Settings"
            className="icon-button sidebar-round"
            onClick={() => onPane("settings")}
            type="button"
          >
            <Settings aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
      </div>
    </aside>
  );
};
