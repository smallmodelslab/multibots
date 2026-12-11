import type { Message } from "@wrkrsh/multibots-runtime";
import { previewOf } from "../preview";

// What a search finds across every bot's chat.

export type Found = {
  botId: string;
  // The message it is in, which opening it goes to; null for a file no
  // message has or names, and a routine.
  messageId: string | null;
  at: number;
};
export type FoundMessage = Found & {
  role: Message["role"];
  // The other bot, when one sent it or was sent it.
  from?: string;
  to?: string;
  // The words around what was found.
  text: string;
};
export type FoundFile = Found & { path: string };
// `title` is what the message calls it, where it does.
export type FoundLink = Found & { url: string; title?: string };
export type FoundRoutine = { botId: string; id: string; title: string };

// How far back a search of the messages got: to those sent before this, or
// null once it has been through them all.
export type Reached = number | null;

export type SearchResult = {
  messages: FoundMessage[];
  links: FoundLink[];
  files: FoundFile[];
  routines: FoundRoutine[];
  reached: { messages: Reached; links: Reached };
};

export type SearchCommands = {
  // Everything that matches, newest first: of the messages and the links in
  // them, those of the newest messages alone.
  find: { input: { query: string }; result: SearchResult };
  // The messages and links further back than an answer before reached.
  older: {
    input: { query: string; reached: SearchResult["reached"] };
    result: Pick<SearchResult, "links" | "messages" | "reached">;
  };
};

// The Latin letters a search takes for one another: each with no accent, then
// every one that is it with some.
const accented = new Map<string, string>(
  Object.entries({ d: "đ", i: "ı", l: "ł", o: "ø" }),
);
for (const [first, last] of [
  [0xdf, 0x24f],
  [0x1e00, 0x1eff],
] as const)
  for (let code = first; code <= last; code += 1) {
    const letter = String.fromCharCode(code);
    const [base, accent] = letter.normalize("NFD");
    if (accent && /[a-z]/.test(base!))
      accented.set(base!, (accented.get(base!) ?? "") + letter);
  }
const bases = new Map(
  [...accented].flatMap(([base, letters]) =>
    [...letters].map((letter) => [letter, base] as const),
  ),
);

// Finds some words as they are written, whatever their case and accents.
export const wordsPattern = (words: string) =>
  new RegExp(
    [...words.normalize("NFC").toLowerCase()]
      .map((letter) => {
        const base = bases.get(letter) ?? letter;
        const others = accented.get(base);
        return others
          ? `[${base}${others}]`
          : /\s/.test(letter)
            ? "\\s+"
            : letter.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
      })
      .join(""),
    "i",
  );

// What a search looks for: text with every one of its words, anywhere in it
// and in any order.
export type Matcher = {
  words: RegExp[];
  // Whether some text has them all.
  in: (text: string) => boolean;
};
export const matcher = (query: string): Matcher | null => {
  const words = [...new Set(query.trim().split(/\s+/).filter(Boolean))]
    // The longest, which the least has, is looked for first.
    .sort((a, b) => b.length - a.length)
    .map(wordsPattern);
  return words.length
    ? { in: (text) => words.every((word) => word.test(text)), words }
    : null;
};

export const textOf = (message: Message) =>
  message.draft?.text || message.text || message.forwarded?.text || "";

// A message as its chat shows it, on one line, when it has what is looked
// for: what only a bot's markdown has, such as the address of a link, is no
// words of its.
export const lineWith = (message: Message, found: Matcher) => {
  const text = textOf(message);
  if (!text || !found.in(text)) return null;
  const typed = message.role === "user" && !message.from && message.text;
  const line = typed ? text.replace(/\s+/g, " ").trim() : previewOf(text);
  return found.in(line) ? line : null;
};

// Text in parts, those a search's words found marked.
export const marked = (text: string, { words }: Pick<Matcher, "words">) => {
  const on = words
    .flatMap((word) =>
      [...text.matchAll(new RegExp(word, "gi"))].map(
        (match): [number, number] => [
          match.index,
          match.index + match[0].length,
        ],
      ),
    )
    .sort(([a], [b]) => a - b);
  const parts: { text: string; found: boolean }[] = [];
  let from = 0;
  for (const [start, end] of on) {
    if (end <= from) continue;
    if (start > from)
      parts.push({ found: false, text: text.slice(from, start) });
    parts.push({ found: true, text: text.slice(Math.max(start, from), end) });
    from = end;
  }
  if (from < text.length) parts.push({ found: false, text: text.slice(from) });
  return parts;
};
