import { Collapsible } from "@base-ui/react/collapsible";
import { Grid2x2Plus, LogIn, LogOut, RefreshCw, Settings } from "lucide-react";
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
  refresh,
  useBotsFailure,
} from "../data";
import type { ActionAt } from "../feature";
import { openBot, openPane, type Pane } from "../open";
import { Failure } from "../shell/Failure";
import { Hint } from "../shell/Hint";
import {
  createHoverCard,
  HoverCardBody,
  HoverCardLine,
} from "../shell/HoverCard";
import { PlusIcon } from "../shell/icons";
import { keysLabel } from "../shell/shortcuts";
import { botSearch, makingBot } from "../shell/sidebar";
import {
  actions,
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
import type { Arranged } from "./arrange";
import { avatarSize, ChatRow, ChatRowPlaceholders } from "./ChatRow";
import { cue, settle } from "./avatars";
import { NewBotDialog } from "./NewBotDialog";
import { pin } from "./pin";
import { useSeen } from "./seen";

const cards = createHoverCard();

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

const onSelect = (bot: Pick<Bot, "id">) => openBot(bot.id);

// How big the avatars are while the sidebar shows them alone.
const compactAvatarSize = 36;

const topActions = actions.filter(({ top }) => top);
const menuActions = actions.filter(({ menu }) => menu);

// The chats as Messages lists them: the pinned bots in a grid at the top,
// every other bot of the user's below them, whichever computer runs it,
// newest first, those a feature groups under their headings, then an update
// on its way, the user with their menu, and plugins and settings. Compact, it
// shows the bots' avatars alone.
export const Sidebar = ({
  active,
  arranged,
  at,
  bots: own,
  compact,
  hosts,
  listed: others,
  pane,
  update,
  user,
  chatgptSignedIn,
  grokSignedIn,
}: {
  active: Bot | null;
  // The user's bots and the features' own, as the sidebar shows them.
  arranged: Arranged;
  at: ActionAt;
  // Null until this computer's are known.
  bots: Bot[] | null;
  compact: boolean;
  hosts: Host[];
  // Those of the features' own.
  listed: ListedBot[];
  pane: Pane | null;
  update: UpdateState;
  user: string;
  chatgptSignedIn: boolean;
  grokSignedIn: boolean;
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
  const search = botSearch.use();
  // What was picked of the New menu: a new bot, or a feature's dialog.
  const makingBotNow = makingBot.use();
  const [making, setMaking] = useState({ open: false, what: "bot" });
  const make = (what: string) =>
    what === "bot" ? makingBot.set(true) : setMaking({ open: true, what });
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
  const { groups, pinned } = query
    ? { groups: [], pinned: [] }
    : { groups: arranged.groups, pinned: arranged.pinned };
  // What was searched for is found wherever the sidebar has it.
  const listed = query
    ? (bots ?? [])
        .filter((bot) =>
          `${bot.name} ${bot.last?.text ?? ""}`.toLowerCase().includes(query),
        )
        .sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0))
    : arranged.listed;
  const select = (bot: Bot) => {
    if (active?.id !== bot.id) cue(bot.id, "greeted");
    openBot(bot.id);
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

  const rowSize = compact ? compactAvatarSize : avatarSize;
  const row = (bot: Bot) => (
    <ContextMenu key={bot.id}>
      <ContextMenuTrigger>
        <ChatRow
          active={isActive(bot)}
          avatar={
            <>
              <BotAvatar
                bot={bot}
                size={rowSize}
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
        <MenuItem onClick={() => pins(bot, bot.pinnedAt === null)}>
          {bot.pinnedAt === null ? "Pin" : "Unpin"}
        </MenuItem>
        {other(bot) ? null : (
          <BotMenuItems bot={bot} hosts={hosts} onSelect={onSelect} />
        )}
        {compact ? (
          <MenuItem
            onClick={() => void remove(bot, removes(bot))}
            variant="destructive"
          >
            {removes(bot).action}
          </MenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
  const group = ({
    bots: held,
    group: { closed, foot, heading, key },
  }: Arranged["groups"][number]) => (
    <section className={cn("sidebar-group", foot && "is-foot")} key={key}>
      {heading(held)}
      <Collapsible.Root open={!closed}>
        <Collapsible.Panel className="sidebar-group-bots">
          {held.map(row)}
        </Collapsible.Panel>
      </Collapsible.Root>
    </section>
  );

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        {search === null ? (
          <>
            {topActions.map(({ hold, Icon, id, keys, label, run }) => {
              const held = hold?.(at) ?? null;
              return (
                <Hint
                  key={id}
                  label={held ?? label}
                  shortcut={held || !keys ? undefined : keysLabel(keys[0]!)}
                  side="bottom"
                >
                  <button
                    aria-disabled={held !== null || undefined}
                    aria-label={label}
                    className="icon-button sidebar-round"
                    onClick={() => held === null && run?.(at, 0)}
                    type="button"
                  >
                    {Icon ? (
                      <Icon aria-hidden size={16} strokeWidth={1.5} />
                    ) : null}
                  </button>
                </Hint>
              );
            })}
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
                    openPane(next);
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
              if (!search.trim()) botSearch.set(null);
            }}
            onChange={(event) => botSearch.set(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") botSearch.set(null);
              // The first one found.
              if (event.key === "Enter" && query && listed[0]) {
                select(listed[0]);
                botSearch.set(null);
              }
            }}
            placeholder="Search bots"
            value={search}
          />
        )}
      </div>
      <NewBotDialog
        finalFocus={newButton}
        hues={(bots ?? []).map((bot) => bot.hue)}
        onMultibot={(botId) => openBot(botId)}
        onOpenChange={makingBot.set}
        open={makingBotNow}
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
                    size={compact ? compactAvatarSize : 56}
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
          onPane={openPane}
          onSelect={onSelect}
          pane={pane}
          query={query}
        />
        <div className="sidebar-chats">
          {failure && compact ? (
            <Hint label={`Couldn't load your bots: ${failure}`} side="right">
              <button
                aria-label="Try loading your bots again"
                className="icon-button sidebar-round self-center"
                onClick={() => void refresh(botsKey)}
                type="button"
              >
                <RefreshCw aria-hidden size={16} strokeWidth={1.5} />
              </button>
            </Hint>
          ) : failure ? (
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
            listed.map(row)
          ) : failure ? null : (
            <ChatRowPlaceholders count={3} />
          )}
        </div>
        {bots ? groups.map(group) : null}
      </div>
      <SidebarUpdate state={update} />
      <div className="sidebar-footer">
        <Menu>
          <MenuTrigger className="sidebar-profile glow">
            <UserAvatar person={{ name: user, picture: null }} size={30} />
            <span className="sidebar-profile-text">
              <span className="sidebar-profile-name">{user}</span>
              {self.server && !self.model ? (
                <span className="sidebar-profile-note">Connect a model</span>
              ) : null}
            </span>
          </MenuTrigger>
          <MenuContent className="min-w-56" side="top">
            <MenuItem onClick={() => openPane("settings")}>
              <Settings aria-hidden size={16} strokeWidth={1.5} />
              Settings
            </MenuItem>
            {menuActions.map(({ hold, Icon, id, label, run }) => (
              <MenuItem
                hold={hold?.(at) ?? null}
                key={id}
                onClick={() => run?.(at, 0)}
              >
                {Icon ? <Icon aria-hidden size={16} strokeWidth={1.5} /> : null}
                {label}
              </MenuItem>
            ))}
            {!self.server ? null : chatgptSignedIn || grokSignedIn ? (
              <>
                <MenuSeparator />
                {chatgptSignedIn ? (
                  <MenuItem
                    onClick={() =>
                      void bridge
                        .signOut()
                        .catch((error: unknown) => toastError(messageOf(error)))
                    }
                    variant="destructive"
                  >
                    <LogOut aria-hidden size={16} strokeWidth={1.5} />
                    Sign out of ChatGPT
                  </MenuItem>
                ) : null}
                {grokSignedIn ? (
                  <MenuItem
                    onClick={() =>
                      void bridge
                        .signOutGrok()
                        .catch((error: unknown) => toastError(messageOf(error)))
                    }
                    variant="destructive"
                  >
                    <LogOut aria-hidden size={16} strokeWidth={1.5} />
                    Sign out of Grok
                  </MenuItem>
                ) : null}
              </>
            ) : (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => openPane("settings")}>
                  <LogIn aria-hidden size={16} strokeWidth={1.5} />
                  Connect a model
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
            onClick={() => openPane("plugins")}
            type="button"
          >
            <Grid2x2Plus aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
        <PaneButtons pane={pane} />
        <Hint label="Settings">
          <button
            aria-current={pane === "settings" ? "page" : undefined}
            aria-label="Settings"
            className="icon-button sidebar-round"
            onClick={() => openPane("settings")}
            type="button"
          >
            <Settings aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
      </div>
    </aside>
  );
};
