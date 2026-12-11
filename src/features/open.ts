import type { DetailsTab, FeaturePane } from "./feature";
import { cell, rememberedCell } from "./cell";

// Where the window is: the bot whose conversation it shows, or a page in its
// place, the bot's details beside it, and what was visited, to go back to.
// Anything in the window opens a bot or a page through here.

// A page the window shows in place of a conversation.
export type Pane = "plugins" | "settings" | FeaturePane;

type Visit = { botId: string | null; pane: Pane | null };

// What to show of a bot that is opened: a message, which its conversation
// scrolls to; a tab of its details; and something in that tab, by what its
// element says it is (`data-reveal`), such as `file:report.pdf`.
export type At = { messageId?: string; tab?: DetailsTab; reveal?: string };

const chosen = rememberedCell<{ id: string } | null>("openbots.chosen", null);
const details = rememberedCell("openbots.details", true);
const tab = cell<DetailsTab>("computer");
// What was asked for and is still to be shown.
const message = cell<{
  botId: string;
  id: string;
  behavior?: ScrollBehavior;
} | null>(null);
const reveal = cell<string | null>(null);

// A place of a feature's, such as a group chat, is come back to as a
// conversation is.
const place = rememberedCell<Pane | null>("openbots.place", null);

const visits = cell<{ all: Visit[]; now: number }>({
  all: [{ botId: chosen.get()?.id ?? null, pane: place.get() }],
  now: 0,
});
const keptVisits = 100;
const here = () => visits.get().all[visits.get().now]!;

const show = (next: Visit) => {
  if (next.botId !== here().botId) tab.set("computer");
  if (next.botId) chosen.set({ id: next.botId });
  place.set(next.pane?.startsWith("feature:") ? next.pane : null);
};
const visit = (next: Visit) => {
  const { all, now } = visits.get();
  const at = all[now]!;
  if (at.botId === next.botId && at.pane === next.pane) return;
  show(next);
  const kept = [...all.slice(0, now + 1), next].slice(-keptVisits);
  visits.set({ all: kept, now: kept.length - 1 });
};

// Opens a bot's conversation, at what `at` names.
export const openBot = (botId: string, at: At = {}) => {
  visit({ botId, pane: null });
  if (at.tab) {
    tab.set(at.tab);
    details.set(true);
  }
  message.set(at.messageId ? { botId, id: at.messageId } : null);
  reveal.set(at.reveal ?? null);
};

// The bot the window shows before any was opened is where it starts from.
export const startAt = (botId: string) => {
  const { all, now } = visits.get();
  if (!here().botId)
    visits.set({ all: all.with(now, { ...all[now]!, botId }), now });
};

// Opens a page in place of the conversation; null goes back to it.
export const openPane = (pane: Pane | null) =>
  visit({ botId: here().botId, pane });

// Goes back (-1) or forward (1) to the place visited before or after this
// one, past those whose bots `there` says are gone.
export const revisit = (step: -1 | 1, there: (botId: string) => boolean) => {
  const { all, now } = visits.get();
  for (let next = now + step; all[next]; next += step) {
    const to = all[next]!;
    if (to.pane === null && (!to.botId || !there(to.botId))) continue;
    show(to);
    message.set(null);
    reveal.set(null);
    visits.set({ all, now: next });
    return;
  }
};

export const closeDetails = () => details.set(false);
// Opens the bot's details, at a tab when one is named.
export const openDetails = (at?: DetailsTab) => {
  if (at) tab.set(at);
  details.set(true);
};
// Opens them, or closes them when they show that already.
export const toggleDetails = (at?: DetailsTab) =>
  details.get() && here().pane === null && (!at || tab.get() === at)
    ? closeDetails()
    : openDetails(at);

// Where the window is now.
export const usePlace = () => {
  const { all, now } = visits.use();
  return { ...all[now]!, details: details.use() };
};
export const useDetailsTab = () =>
  [tab.use(), (next: DetailsTab) => tab.set(next)] as const;

// What is still to be shown, by what shows it: a bot's conversation the
// message, once it has it, and its details what is in their tab.
export const useMessageAsked = (botId: string) => {
  const asked = message.use();
  return asked?.botId === botId ? asked : null;
};
// Shows a message of the conversation on screen, a bot's.
export const openMessage = (
  botId: string,
  id: string,
  behavior?: ScrollBehavior,
) => message.set({ behavior, botId, id });
export const messageShown = () => message.set(null);
export const useRevealAsked = () => reveal.use();
export const revealed = () => reveal.set(null);

// Brings something into view in the middle of what scrolls it, and lights it
// a moment.
export const pointAt = (element: Element, behavior?: ScrollBehavior) => {
  element.scrollIntoView({ behavior, block: "center" });
  element.classList.remove("is-jumped");
  void (element as HTMLElement).offsetWidth;
  element.classList.add("is-jumped");
};
