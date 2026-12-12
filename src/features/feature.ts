import type { LucideIcon } from "lucide-react";
import type { ComponentType, ReactNode, RefObject } from "react";

import type {
  Attachment,
  Bot,
  BotDetail,
  Card,
  Host,
  Message,
} from "@wrkrsh/multibots-runtime";
import type { AppState } from "../shared/bridge";
import type { Matcher } from "../shared/features/search";
import type { Mention } from "./mentions/useMentions";
import type { LinkLook } from "./messages/Markdown";

// What a feature adds to the window, in a file of its own named in
// ./features.ts: how its cards look, its button in the composer, its sections
// in a bot's details, in Settings and in the sidebar, its page, and its panel
// beside a conversation (README, "Adding a feature").
// Each part is left out by a feature without it. A part that is more than a
// few lines is loaded when it is first shown (React's `lazy`), so the window
// starts as fast with the feature as without.

// A card in a bot's conversation, as its kind draws it.
export type CardProps<D = unknown> = {
  bot: Bot;
  message: Message;
  card: Card<D>;
  // Why the user can't decide it now, which its buttons say as their hint,
  // disabled; null when they can.
  hold: string | null;
  // A decision is on its way to the bot's server.
  deciding: boolean;
  // Decides it: `choice` is one the kind's `decide` knows, with what the
  // user entered. What fails is shown to them.
  decide: (choice: string, input?: unknown) => void;
};

// Files in a message, the bot's or the user's, in the order they were sent.
export type FilesProps = {
  bot: Bot;
  files: Attachment[];
  message: Message;
};

// How a feature draws files in a message, of the types it takes: one still on
// its way to the bot's folder has no `path` yet. A file no feature takes is a
// card that opens it.
export type FilesLook = {
  takes: (file: Attachment) => boolean;
  Files: ComponentType<FilesProps>;
  // What can be done with them, in the message's menu.
  Menu?: ComponentType<FilesProps>;
  // Opens one of them over the window, as the bot's library does; without
  // it, the library previews it.
  open?: (bot: Bot, files: Attachment[], index: number) => void;
};

// How the files the user sends with a message reach the bot's folder, and the
// message with them, in place of the few that fit in one (`uploadLimits`).
export type FilesSender = {
  // Why a file can't go with those picked before it, or null when it can.
  refuse: (file: File, picked: File[]) => string | null;
  // Brings one there, saying how much of it is, from 0 to 1.
  upload: (
    bot: Bot,
    file: File,
    arrived: (part: number) => void,
  ) => Promise<Attachment>;
  send: (
    bot: Bot,
    message: Pick<Message, "comments"> & {
      text: string;
      replyTo?: string;
      files: Attachment[];
    },
  ) => Promise<Message>;
};

// What a feature adds to a bot's library, such as a page the bot made.
export type LibraryItem = {
  // The same for good, as its pin goes by it: starting with the feature's
  // name.
  id: string;
  type: "page" | "app";
  name: string;
  // When it last changed.
  at: number;
  open: () => void;
  // Beside its name, as that it is shared.
  mark?: ReactNode;
  // Its own items in its row's menu, under Pin.
  menu?: ReactNode;
};

// The tabs of a bot's details.
export type DetailsTab = "computer" | "library" | "details";

// The page of a feature's, in place of a conversation, by the feature's name
// and, for one that has many, such as a group's chat, the feature's own name
// for the one shown: `feature:groups:<id>`.
export type FeaturePane = `feature:${string}`;

// What a feature's page, and what is beside it, are given.
export type PaneProps = {
  state: AppState;
  // Which of its pages this is; null for the one it has no name for.
  place: string | null;
  // Goes to another of them, or with nothing leaves for the conversation.
  onPlace: (place?: string | null) => void;
};

// A row the search palette shows of a feature's, under its `group`, with
// `name` marked where it has what was typed.
export type FoundRow = {
  key: string;
  group: string;
  icon: ReactNode;
  name: string;
  detail?: string;
  run: () => void;
};

// What a feature's section in the sidebar is given.
export type SidebarProps = {
  active: Bot | null;
  // Null until they are known.
  bots: Bot[] | null;
  hosts: Host[];
  onSelect: (bot: Pick<Bot, "id">) => void;
  // Which of the feature's pages the window shows, as `PaneProps.place`;
  // undefined while it shows none of them.
  place: string | null | undefined;
  onPlace: PaneProps["onPlace"];
  // What the user searches the sidebar for, in small letters; empty for
  // nothing.
  query: string;
};

// What a feature's section in Settings is given.
export type SettingsProps = {
  state: AppState;
  onSelect: SidebarProps["onSelect"];
};

// What a feature's items in a bot's menu are given.
export type BotMenuProps = {
  bot: Bot;
  hosts: Host[];
  onSelect: (bot: Pick<Bot, "id">) => void;
};

// What a feature's part that is always there is given: every bot, null until
// they are known, and the one whose conversation is on screen, null while a
// page is; and where the window is, as an action has it.
export type AlwaysProps = {
  at: ActionAt;
  bots: Bot[] | null;
  hosts: Host[];
  shown: Bot | null;
};

// A bot of a feature's own, which no server of the user's runs
// (`Feature.elsewhere`), as the window lists it with the user's.
export type FeatureBot = {
  bot: Bot;
  // What its card in the sidebar says of it, such as who shares it.
  note: string;
  // What of it waits for the user but their chat doesn't show, which the mark
  // on its avatar says; null when nothing does.
  asks: string | null;
  // Why it can't answer any more, shown above the composer; null when it can.
  hold: string | null;
  // Pins it or not, shown at once.
  pin: (pinned: boolean) => void;
  // What `bot.delete` is to it, as the window asks before it.
  remove: { action: string; detail?: string; title: string };
};

// What a dialog the sidebar's New menu opens is given.
export type DialogProps = {
  // The menu's button, as its item is gone by the time the dialog closes.
  finalFocus: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  // Opens a bot's conversation.
  onSelect: SidebarProps["onSelect"];
  open: boolean;
};

// What a feature's button in a bot's composer is given.
export type ComposerProps = {
  bot: Bot;
  host: Host | undefined;
  // Where the user writes.
  field: RefObject<HTMLTextAreaElement | null>;
  // Puts words where their caret is, as they would write them.
  write: (words: string) => void;
  // How many messages they sent from it.
  sent: number;
};

// How a feature groups bots in the sidebar: under a heading of its own, below
// the bots no group has.
export type BotGroup = {
  key: string;
  // Given the bots under it.
  heading: (bots: Bot[]) => ReactNode;
  // A bot is in the first group that has it.
  has: (bot: Bot) => boolean;
  // Put at the foot of the list, past every other group, with the pinned
  // bots it has too, which else stay at the top.
  foot?: true;
  // Only its heading shows.
  closed?: boolean;
};

// Where the window is when an action is taken.
export type ActionAt = {
  // The bot whose conversation it shows; null on any other page.
  bot: Bot | null;
  // Every bot, and those the sidebar shows, from the top down.
  bots: Bot[];
  order: Bot[];
  // The user's computers, this one first.
  hosts: Host[];
};

// Something the window does at a keystroke, and from the search palette.
export type Action = {
  id: string;
  label: string;
  // Its keystrokes, the first the one named in hints: names joined by +, of
  // `mod` (Command on a Mac, Control elsewhere), `ctrl`, `alt`, `shift` and
  // last the key as it is without Shift, such as `mod+shift+f` or `alt+up`.
  keys?: string[];
  // How the list of shortcuts says its keystrokes, for a run of them.
  shown?: string;
  // Offered in the search palette.
  palette?: true;
  Icon?: LucideIcon;
  // A button at the top of the sidebar does it too.
  top?: true;
  // So does an item of the user's menu, at its foot.
  menu?: true;
  // Holding its keys down does it again.
  repeats?: true;
  // Why it can't be done now, as its hint; null when it can.
  hold?: (at: ActionAt) => string | null;
  // `nth` is which of its keystrokes was pressed. One without it is the
  // system's or the composer's to do, and only listed.
  run?: (at: ActionAt, nth: number) => void;
};

export type WindowFeature = {
  // The feature's name, as the runtime has it (src/runtime/features.ts),
  // which the window tells the runtime it can do.
  name: string;
  // How its cards look, by kind. A kind with no look shows as its text.
  cards?: { [kind: string]: ComponentType<CardProps<never>> };
  // Its button in a bot's composer, beside the voice chat's. It is there from
  // the start, so not loaded later.
  composer?: ComponentType<ComposerProps>;
  // How it draws files in a message.
  files?: FilesLook;
  // How the files the user sends with a message get there.
  carries?: FilesSender;
  // How a link on a line of its own in a bot's message looks.
  link?: LinkLook;
  // What it adds to a bot's library, as the library shows.
  library?: {
    useItems: (of: { bot: Bot; detail: BotDetail }) => LibraryItem[];
  };
  // Its sections in a bot's details, each under a tab's own, or over it when
  // it comes `first`.
  details?: {
    tab: DetailsTab;
    first?: true;
    Section: ComponentType<{ bot: Bot; detail: BotDetail; host: Host }>;
  }[];
  // What a bot is doing while it answers the feature, `about` as
  // `Run.about`, said in its own conversation.
  working?: ComponentType<{ about: string; bot: Bot }>;
  // What `@` offers in a bot's composer, such as the user's other bots: a
  // hook, asked as the conversation is drawn.
  mentions?: (bot: Bot) => Mention[];
  // What the search palette finds of its own below the bots, such as group
  // chats, for what was typed: a hook, asked as the palette is drawn.
  found?: (query: Matcher | null, at: ActionAt) => FoundRow[];
  // Its panel beside a bot's conversation, in place of the bot's details,
  // opened with `showBeside` (./beside.ts).
  beside?: ComponentType<{
    bot: Bot;
    input: string;
    onClose: () => void;
  }>;
  // What it adds to another computer's screen, live in the details of a bot
  // there: rows of the grid whose first is the screen.
  screen?: ComponentType<{ bot: Bot; detail: BotDetail; host: Host }>;
  // Its section in Settings (`SettingsSection`), above Updates; `onSelect`
  // opens a bot's conversation in place of Settings.
  settings?: ComponentType<SettingsProps>;
  // Its section in the sidebar, above the list of bots.
  sidebar?: ComponentType<SidebarProps>;
  // Its mark after a bot's name in the sidebar, for those that have one; and,
  // `inCard`, what it means as a `HoverCardLine` in the card hovering the bot
  // shows.
  mark?: ComponentType<{ bot: Bot; inCard: boolean }>;
  // Its items (`MenuItem`) in the menu right-clicking a bot in the sidebar
  // opens, after Pin, but for one of a feature's own. Not `lazy`: an open menu
  // doesn't grow.
  menu?: ComponentType<BotMenuProps>;
  // Bots of its own, listed with the user's and shown as they are.
  bots?: {
    // A hook, asked as the window is drawn; null until they are known.
    use: () => FeatureBot[] | null;
    // Beside one's conversation, in place of a bot's details.
    Details: ComponentType<{ bot: Bot; onClose: () => void }>;
    // At the top right of one's conversation.
    Corner?: ComponentType<{ bot: Bot }>;
    // Why they have no voice chats.
    voice: string;
  };
  // Dialogs of its own that the sidebar's New menu opens, by what the menu
  // calls each, and why one can't be used now; null when it can.
  dialogs?: {
    label: string;
    hold: (hosts: Host[]) => string | null;
    Dialog: ComponentType<DialogProps>;
  }[];
  // Its page, opened by a button of its own at the foot of the sidebar, when
  // it has an icon, or from its section there.
  // A hook: how it groups the bots in the sidebar.
  useGroups?: () => BotGroup[];
  // What it does at a keystroke.
  actions?: Action[];
  // Drawn over the top of a bot's conversation; `messages` is the element its
  // messages are in.
  conversation?: ComponentType<{
    bot: Bot;
    detail: BotDetail | undefined;
    messages: RefObject<HTMLElement | null>;
  }>;
  pane?: {
    label: string;
    Icon?: LucideIcon;
    Pane: ComponentType<PaneProps & { onOpenDetails: () => void }>;
    // What is beside a page with a place, as a bot's details are beside its
    // conversation, opened and closed with them.
    Details?: ComponentType<PaneProps & { onClose: () => void }>;
  };
  // What it adds to the sidebar's New menu, such as a new group chat: its
  // page, with no place.
  create?: string;
  // A part with no place of its own, there for as long as the window is: for
  // what follows the window, or a dialog that opens over any of it.
  Always?: ComponentType<AlwaysProps>;
  // What its links do, by name: `multibots://app/v1/<name>?<params>`, opened
  // from outside the app. `bot` is the one whose conversation the window
  // shows, or would on leaving its page. Anyone can write a link, so one does
  // nothing the user hasn't seen and agreed to.
  links?: {
    [name: string]: (
      params: URLSearchParams,
      app: { bot: Bot | null; bots: Bot[] },
    ) => void;
  };
};
