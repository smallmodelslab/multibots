import { ChevronRight, Ellipsis } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { cn } from "@/lib/utils";
import { waits } from "../../shared/attention";
import { useUnread } from "../bots/seen";
import { cell } from "../cell";
import { useFeatureHold } from "../data";
import type { BotGroup, WindowFeature } from "../feature";
import { Hint } from "../shell/Hint";
import { compactSidebar } from "../shell/sidebar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuTrigger,
} from "../ui/menu";
import {
  hide,
  move,
  moveToNew,
  naming,
  remove,
  rename,
  sectionsOf,
  useRoster,
} from "./roster";
import "./roster.css";

// The user's sections of the sidebar, and the bots they hid from it, which
// work as before.

const showingHidden = cell(false);

// A bot's items in its menu: where to move it, and hiding it.
const BotItems = ({ bot }: { bot: Bot }) => {
  const roster = useRoster();
  const hold = useFeatureHold("roster");
  const sections = sectionsOf(roster);
  const at = roster.moved[bot.id]?.section;
  const now = sections.find(({ id }) => id === at);
  const hidden = roster.hidden[bot.id]?.hidden ?? false;
  const newSection = (label: string) => (
    <MenuItem hold={hold} onClick={() => moveToNew(bot)}>
      {label}
    </MenuItem>
  );
  return (
    <>
      {hidden ? null : sections.length && hold === null ? (
        <MenuSub label="Move to">
          {sections
            .filter(({ id }) => id !== now?.id)
            .map(({ id, name }) => (
              <MenuItem key={id} onClick={() => move(bot, id)}>
                <span className="truncate">{name}</span>
              </MenuItem>
            ))}
          {now ? (
            <MenuItem onClick={() => move(bot, null)}>No section</MenuItem>
          ) : null}
          {sections.length > (now ? 1 : 0) || now ? <MenuSeparator /> : null}
          {newSection("New section")}
        </MenuSub>
      ) : (
        newSection("Move to new section")
      )}
      <MenuItem hold={hold} onClick={() => hide(bot.id, !hidden)}>
        {hidden ? "Show in sidebar" : "Hide from sidebar"}
      </MenuItem>
    </>
  );
};

const SectionName = ({ id, name }: { id: string; name: string }) => {
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  // Once the menu it was asked from has closed, and given the focus back.
  useEffect(() => {
    const timer = setTimeout(() => input.current?.select(), 120);
    return () => clearTimeout(timer);
  }, []);
  return (
    <input
      aria-label="Section name"
      className="roster-name-field"
      maxLength={40}
      onBlur={() => {
        const next = draft.trim();
        if (next && next !== name && !cancelled.current) rename(id, next);
        naming.set(null);
      }}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") cancelled.current = true;
        if (event.key === "Escape" || event.key === "Enter")
          event.currentTarget.blur();
      }}
      ref={input}
      spellCheck={false}
      value={draft}
    />
  );
};

const SectionHeading = ({ id, name }: { id: string; name: string }) => {
  const writing = naming.use() === id;
  const hold = useFeatureHold("roster");
  const items = (
    <>
      <MenuItem hold={hold} onClick={() => naming.set(id)}>
        Rename
      </MenuItem>
      <MenuItem hold={hold} onClick={() => remove(id)} variant="destructive">
        Delete section
      </MenuItem>
    </>
  );
  if (writing)
    return (
      <div className="roster-heading">
        <SectionName id={id} name={name} />
      </div>
    );
  return (
    <ContextMenu>
      <ContextMenuTrigger className="roster-heading hover-actions">
        <h2 className="roster-name">{name}</h2>
        <Menu>
          <MenuTrigger
            aria-label={`${name}: more`}
            className="icon-button hover-action roster-more"
          >
            <Ellipsis aria-hidden size={16} strokeWidth={1.5} />
          </MenuTrigger>
          <MenuContent align="end">{items}</MenuContent>
        </Menu>
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  );
};

const HiddenHeading = ({ bots }: { bots: Bot[] }) => {
  const open = showingHidden.use();
  const unread = useUnread();
  // What a hidden bot says or asks for isn't lost while its row is away.
  const news = !open && bots.some((bot) => unread(bot) || waits(bot).length);
  const compact = compactSidebar.use();
  return (
    <Hint label={compact ? "Hidden Bots" : null} side="right">
      <button
        aria-expanded={open}
        className="roster-hidden glow"
        onClick={() => showingHidden.set(!open)}
        type="button"
      >
        <ChevronRight
          aria-hidden
          className={cn("roster-chevron", open && "is-open")}
          size={14}
          strokeWidth={1.5}
        />
        <span className="roster-name">Hidden Bots</span>
        {news ? <span aria-label="Unread" className="chat-row-unread" /> : null}
      </button>
    </Hint>
  );
};

const useGroups = (): BotGroup[] => {
  const roster = useRoster();
  const open = showingHidden.use();
  const hidden = (bot: Bot) => roster.hidden[bot.id]?.hidden ?? false;
  return [
    ...sectionsOf(roster).map(({ id, name }): BotGroup => ({
      has: (bot) => !hidden(bot) && roster.moved[bot.id]?.section === id,
      heading: () => <SectionHeading id={id} name={name} />,
      key: `section:${id}`,
    })),
    ...(Object.values(roster.hidden).some((each) => each.hidden)
      ? [
          {
            closed: !open,
            foot: true,
            has: hidden,
            heading: (bots) =>
              bots.length ? <HiddenHeading bots={bots} /> : null,
            key: "hidden",
          } satisfies BotGroup,
        ]
      : []),
  ];
};

export const rosterWindow: WindowFeature = {
  menu: BotItems,
  name: "roster",
  useGroups,
};
