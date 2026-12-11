import {
  Grid2x2Plus,
  PanelLeft,
  PanelRight,
  Settings,
  SquarePen,
} from "lucide-react";

import { composing } from "../bots/composing";
import { bridge } from "../data";
import type { Action, ActionAt } from "../feature";
import { openBot, openPane, revisit, toggleDetails } from "../open";
import { botSearch, compactSidebar, makingBot } from "./sidebar";

// What the window itself does at a keystroke, as Grok Bot's does; a feature
// lists its own (./shortcuts.ts).

const mac = bridge.platform === "darwin";

const noBot = ({ bot }: ActionAt) => (bot ? null : "Open a bot first");

// The bot after the one shown, or before it, in the order the sidebar has
// them: past its end to the other when they go `round`.
const beside = ({ bot, order }: ActionAt, step: -1 | 1, round: boolean) => {
  if (!order.length) return;
  const now = order.findIndex(({ id }) => id === bot?.id);
  const next =
    now < 0
      ? step > 0
        ? 0
        : order.length - 1
      : round
        ? (now + step + order.length) % order.length
        : now + step;
  const to = order[next];
  if (to) openBot(to.id);
};

// The words selected in the window, as a quote.
const selected = () => {
  const text = getSelection()?.toString().trim();
  return text ? `${text.replace(/^/gm, "> ")}\n\n` : null;
};

const revisitKnown = (step: -1 | 1) => (at: ActionAt) =>
  revisit(step, (botId) => at.bots.some(({ id }) => id === botId));

export const windowActions: Action[] = [
  {
    id: "bots.search",
    keys: ["mod+shift+f"],
    label: "Search bots",
    run: () => {
      compactSidebar.set(false);
      botSearch.set(botSearch.get() ?? "");
      document.querySelector<HTMLElement>(".sidebar-search")?.focus();
    },
  },
  {
    Icon: SquarePen,
    id: "bot.new",
    keys: ["mod+n"],
    label: "New bot",
    palette: true,
    run: () => {
      botSearch.set(null);
      makingBot.set(true);
    },
  },
  {
    Icon: PanelLeft,
    id: "sidebar.compact",
    keys: ["mod+b"],
    label: "Compact sidebar",
    palette: true,
    run: () => compactSidebar.set(!compactSidebar.get()),
  },
  {
    hold: noBot,
    id: "prompt.focus",
    keys: ["mod+i"],
    label: "Focus the prompt",
    run: () => composing()?.focus(),
  },
  {
    hold: noBot,
    id: "prompt.add",
    keys: ["mod+l"],
    label: "Add selected text to chat",
    run: () => {
      const quote = selected();
      if (quote) composing()?.add(quote);
      else composing()?.focus();
    },
  },
  {
    id: "bot.nth",
    keys: Array.from({ length: 9 }, (_, n) => `mod+${n + 1}`),
    label: "Open bot 1 to 9 in the sidebar",
    run: ({ order }, nth) => {
      const bot = order[nth];
      if (bot) openBot(bot.id);
    },
    shown: mac ? "⌘1 – ⌘9" : "Ctrl+1 – Ctrl+9",
  },
  {
    id: "bot.previous",
    keys: ["alt+up"],
    label: "Previous bot",
    repeats: true,
    run: (at) => beside(at, -1, false),
  },
  {
    id: "bot.next",
    keys: ["alt+down"],
    label: "Next bot",
    repeats: true,
    run: (at) => beside(at, 1, false),
  },
  {
    id: "visit.back",
    keys: ["mod+["],
    label: "Back",
    repeats: true,
    run: revisitKnown(-1),
  },
  {
    id: "visit.forward",
    keys: ["mod+]"],
    label: "Forward",
    repeats: true,
    run: revisitKnown(1),
  },
  {
    id: "bots.cycle",
    keys: ["ctrl+tab"],
    label: "Cycle through bots",
    repeats: true,
    run: (at) => beside(at, 1, true),
  },
  {
    id: "bots.cycleBack",
    keys: ["ctrl+shift+tab"],
    label: "Cycle through bots backwards",
    repeats: true,
    run: (at) => beside(at, -1, true),
  },
  {
    Icon: Grid2x2Plus,
    hold: ({ hosts }) =>
      hosts[0]?.server
        ? null
        : "Plugins are a server's: turn on server mode in Settings",
    id: "plugins",
    keys: ["mod+shift+m", "mod+shift+w"],
    label: "Connect apps",
    palette: true,
    run: () => openPane("plugins"),
  },
  {
    hold: noBot,
    id: "bot.settings",
    keys: ["mod+shift+,"],
    label: "Bot settings",
    run: () => toggleDetails("details"),
  },
  {
    Icon: PanelRight,
    hold: noBot,
    id: "details",
    keys: mac ? ["mod+shift+i", "mod+alt+b"] : ["mod+alt+b"],
    label: "Conversation details",
    palette: true,
    run: () => toggleDetails(),
  },
  {
    hold: noBot,
    id: "prompt.send",
    keys: ["mod+enter"],
    label: "Send from anywhere",
    run: () => composing()?.send(),
  },
  { id: "prompt.enter", keys: ["enter"], label: "Send" },
  { id: "prompt.line", keys: ["shift+enter"], label: "New line" },
  {
    Icon: Settings,
    id: "settings",
    keys: ["mod+,"],
    label: "Settings",
    palette: true,
    run: () => openPane("settings"),
  },
  { id: "zoom.in", keys: ["mod+="], label: "Zoom in" },
  { id: "zoom.out", keys: ["mod+-"], label: "Zoom out" },
  { id: "zoom.reset", keys: ["mod+0"], label: "Actual size" },
  {
    id: "fullscreen",
    keys: mac ? ["ctrl+mod+f"] : ["F11"],
    label: "Full screen",
  },
];
