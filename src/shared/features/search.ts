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
  // Who sent it, when another bot did.
  from?: string;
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

// Letters that a search takes for one another, with the accents and without.
const accented: { [letter: string]: string } = {
  a: "àáâãäåāăą",
  c: "çćčĉ",
  d: "ďđ",
  e: "èéêëēėęě",
  g: "ğĝġ",
  i: "ìíîïīįı",
  l: "łľĺ",
  n: "ñńňņ",
  o: "òóôõöøōő",
  r: "řŕ",
  s: "śšşșŝ",
  t: "ťțţ",
  u: "ùúûüūůűų",
  y: "ýÿ",
  z: "žźż",
};
const plain = (text: string) =>
  text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Finds some words as they are written, whatever their case and accents.
export const wordsPattern = (words: string) =>
  new RegExp(
    [...plain(words)]
      .map((letter) =>
        accented[letter]
          ? `[${letter}${accented[letter]}]`
          : /\s/.test(letter)
            ? "\\s+"
            : letter.replace(/[\\^$.*+?()[\]{}|/-]/, "\\$&"),
      )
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

// A message as it reads, on one line, when it has what is looked for: what
// only its markdown has, such as the address of a link, is no words of its.
export const lineWith = (message: Message, found: Pick<Matcher, "in">) => {
  const text = textOf(message);
  if (!text || !found.in(text)) return null;
  const line = previewOf(text);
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
