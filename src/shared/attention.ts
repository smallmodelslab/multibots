import {
  cardsWaiting,
  draftsWaiting,
  type Bot,
} from "@wrkrsh/multibots-runtime";

// What of a bot's is for the user to look at: what it asks of them, and what
// it said that they haven't seen.

// What a bot says it is doing while it uses its server's screen, as the user
// would.
export const usingScreen = "Using the screen";

// What of a bot's waits for the user: the drafts to send or not, and the
// cards to decide.
export const waits = (bot: Pick<Bot, "drafts" | "waiting">) => [
  ...(bot.drafts ? [draftsWaiting(bot.drafts)] : []),
  ...(bot.waiting ? [cardsWaiting(bot.waiting)] : []),
];

// How far the user has seen a bot's conversation, by its id: to the message
// that was its newest at `at`, or none when they marked it unread then.
export type Seen = { id: string | null; at: number };
export type SeenBots = { [botId: string]: Seen };

// When a change to what was kept at `before` is made: later than it, though
// another computer's clock is ahead of this one's.
export const after = (before: number | undefined) =>
  Math.max(Date.now(), (before ?? 0) + 1);

// Whether one says more than another: the one that came later.
export const laterSeen = (a: Seen, b: Seen | undefined) => !b || a.at > b.at;

// Whether a bot said something the user hasn't seen, or another of their bots
// did to it, or they marked it unread and haven't written to it since. What
// shows what the user did themselves (`known`) is no news to them.
export const unread = ({ last }: Pick<Bot, "last">, seen: Seen | undefined) => {
  const theirs = last?.role === "user" && !last.from;
  return seen?.id === null
    ? !(theirs && last.at > seen.at)
    : Boolean(last) && !theirs && !last!.known && seen?.id !== last!.id;
};
