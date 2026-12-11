import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import type {
  Bot,
  BotDetail,
  Card,
  Host,
  Message,
} from "@wrkrsh/multibots-runtime";
import type { AppState } from "../shared/bridge";
import type { Mention } from "./mentions/useMentions";

// What a feature adds to the window, in a file of its own named in
// ./features.ts: how its cards look, and its sections in a bot's details, in
// Settings and in the sidebar, its page, and its panel beside a conversation
// (README, "Adding a feature").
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
// page is.
export type AlwaysProps = {
  bots: Bot[] | null;
  hosts: Host[];
  shown: Bot | null;
};

export type WindowFeature = {
  // The feature's name, as the runtime has it (src/runtime/features.ts),
  // which the window tells the runtime it can do.
  name: string;
  // How its cards look, by kind. A kind with no look shows as its text.
  cards?: { [kind: string]: ComponentType<CardProps<never>> };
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
  // Its panel beside a bot's conversation, in place of the bot's details,
  // opened with `showBeside` (./beside.ts).
  beside?: ComponentType<{
    bot: Bot;
    input: string;
    onClose: () => void;
  }>;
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
  // opens, after Pin. Not `lazy`: an open menu doesn't grow.
  menu?: ComponentType<BotMenuProps>;
  // Its page, opened by a button of its own at the foot of the sidebar, when
  // it has an icon, or from its section there.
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
