import type { Bot } from "@wrkrsh/multibots-runtime";

// How lists and quotes say a message in a line: its text without markdown,
// and when it was said.

// Only what markdown means by them: `user_id` and C# keep theirs.
export const previewOf = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, (row) => row.replace(/\|/g, " "))
    .replace(/\*\*|~~|`/g, "")
    .replace(/(^|[^\w*])([*_]{1,2})(\S|\S.*?\S)\2(?![\w*])/gm, "$1$3")
    .replace(/\s+/g, " ")
    .trim();

// What a reply quotes of a message: its words, or for one of files alone,
// their names.
export const quoteOf = (message: {
  text: string;
  draft?: { text: string };
  forwarded?: { text: string };
  attachments?: { name: string }[];
}) =>
  message.draft?.text ||
  message.text ||
  message.forwarded?.text ||
  (message.attachments ?? []).map((file) => file.name).join(", ");

// What a bot last said, or what it is for before it said anything.
export const botPreview = (bot: Bot) =>
  previewOf(
    bot.last
      ? (bot.last.draft &&
          `iMessage to ${bot.last.draft.to}: ${bot.last.draft.text}`) ||
          (bot.last.to && `To ${bot.last.to.name}: ${bot.last.text}`) ||
          (bot.last.from && `${bot.last.from.name}: ${bot.last.text}`) ||
          quoteOf(bot.last)
      : bot.instructions,
  );

const dayMs = 24 * 60 * 60 * 1000;
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

// How many days before `now`'s day `at` fell.
export const daysAgo = (at: number, now: number) =>
  Math.round((startOfDay(now) - startOfDay(at)) / dayMs);

// When a chat last spoke, as a list says it.
export const listTime = (at: number, now: number) => {
  const days = daysAgo(at, now);
  const date = new Date(at);
  if (days <= 0)
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "numeric",
    year: "2-digit",
  });
};
