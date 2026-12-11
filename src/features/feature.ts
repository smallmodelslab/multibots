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
// Settings and in the sidebar, and its page (README, "Adding a feature").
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

// The page of a feature's, in place of a conversation, by the feature's name.
export type FeaturePane = `feature:${string}`;

// What a feature's section in the sidebar is given.
export type SidebarProps = {
  active: Bot | null;
  // Null until they are known.
  bots: Bot[] | null;
  hosts: Host[];
  onSelect: (bot: Pick<Bot, "id">) => void;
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

export type WindowFeature = {
  // The feature's name, as the runtime has it (src/runtime/features.ts),
  // which the window tells the runtime it can do.
  name: string;
  // How its cards look, by kind. A kind with no look shows as its text.
  cards?: { [kind: string]: ComponentType<CardProps<never>> };
  // Its sections in a bot's details, each under a tab's own.
  details?: {
    tab: DetailsTab;
    Section: ComponentType<{ bot: Bot; detail: BotDetail; host: Host }>;
  }[];
  // What `@` offers in a bot's composer, such as the user's other bots: a
  // hook, asked as the conversation is drawn.
  mentions?: (bot: Bot) => Mention[];
  // Its section in Settings (`SettingsSection`), above Updates; `onSelect`
  // opens a bot's conversation in place of Settings.
  settings?: ComponentType<SettingsProps>;
  // Its section in the sidebar, above the list of bots.
  sidebar?: ComponentType<SidebarProps>;
  // Its items (`MenuItem`) in the menu right-clicking a bot in the sidebar
  // opens, after Pin. Not `lazy`: an open menu doesn't grow.
  menu?: ComponentType<BotMenuProps>;
  // Its page, opened by a button of its own at the foot of the sidebar.
  pane?: {
    label: string;
    Icon: LucideIcon;
    Pane: ComponentType<{ state: AppState }>;
  };
};
