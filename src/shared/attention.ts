import {
  cardsWaiting,
  draftsWaiting,
  type Bot,
} from "@wrkrsh/multibots-runtime";

// What of a bot's is for the user to look at: what it asks of them, and what
// it said that they haven't seen.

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

// Whether one says more than another: the one that came later.
export const laterSeen = (a: Seen, b: Seen | undefined) => !b || a.at > b.at;

// Whether a bot said something the user hasn't seen, or they marked it
// unread and haven't written to it since.
export const unread = ({ last }: Pick<Bot, "last">, seen: Seen | undefined) =>
  seen?.id === null
    ? !(last?.role === "user" && last.at > seen.at)
    : Boolean(last) && last!.role !== "user" && seen?.id !== last!.id;
