import type { Message, Routine } from "@wrkrsh/multibots-runtime";
import {
  lineWith,
  matcher,
  textOf,
  type Found,
  type FoundFile,
  type FoundLink,
  type FoundMessage,
  type Matcher,
  type Reached,
  type SearchCommands,
} from "../../shared/features/search";
import { describeOne, triggersOf } from "../../shared/routines";
import { defineFeature, type FeatureHost } from "../features";

// Finds what was said, sent and linked to in every bot's chat, and their
// files and routines. It reads what the server has in memory anyway and keeps
// no index: half a million messages take it a tenth of a second, in turns
// short enough that what the server does meanwhile isn't held up.

// How many messages a search goes through before the user asks for older
// ones, and how many of each kind it answers.
export const recentMessages = 50_000;
const most = { files: 10, links: 10, messages: 30, routines: 10 };
const turnMs = 8;

const pause = () => new Promise<void>((done) => setTimeout(done, 0));

// Every chat's messages at once, newest first, from those sent before
// `before`: until `cap` things are found, or `budget` messages were read. It
// goes back a stretch of time at once, through each chat's messages in it.
const stretch = 256;
const walk = async <T extends Found>(
  host: FeatureHost,
  before: Reached,
  { budget, cap }: { budget: number; cap: number },
  find: (botId: string, message: Message, found: T[]) => void,
): Promise<{ found: T[]; reached: Reached }> => {
  const bots = host.bots.list();
  const here = new Set(bots.map(({ id }) => id));
  let chats = bots.map(({ id }) => {
    const messages = host.bots.messages(id);
    let next = messages.length - 1;
    if (before !== null)
      while (next >= 0 && messages[next]!.at >= before) next -= 1;
    return { botId: id, messages, next };
  });
  const found: T[] = [];
  let read = 0;
  let began = performance.now();
  for (;;) {
    chats = chats.filter(({ messages, next }) => messages[next]);
    if (!chats.length) return { found, reached: null };
    const since = Math.max(
      // The next itself at the most: a message another computer's clock put
      // later than those after it ends no stretch before it begins.
      ...chats.map(({ messages, next }) =>
        Math.min(messages[next]!.at, messages[Math.max(0, next - stretch)]!.at),
      ),
    );
    const now: T[] = [];
    for (const chat of chats) {
      for (
        let message = chat.messages[chat.next];
        message && message.at >= since;
        message = chat.messages[(chat.next -= 1)]
      ) {
        read += 1;
        if (
          message.role !== "error" &&
          // What a bot sent another is in both chats: it is found in the
          // other's, unless that bot is gone.
          !(message.to && here.has(message.to.botId)) &&
          (before === null || message.at < before)
        )
          find(chat.botId, message, now);
      }
      if (performance.now() - began > turnMs) {
        await pause();
        began = performance.now();
      }
    }
    found.push(...now.sort((a, b) => b.at - a.at));
    if (found.length >= cap) {
      // Those of the same moment stay together, as going on starts before it.
      const reached = found[cap - 1]!.at;
      return { found: found.filter(({ at }) => at >= reached), reached };
    }
    if (read >= budget && chats.some(({ next }) => next >= 0))
      return { found, reached: since };
  }
};

// The words around the first of those found in a line.
const around = (line: string, found: Matcher) => {
  const first = Math.min(...found.words.map((word) => line.search(word)));
  const from = first > 60 ? line.lastIndexOf(" ", first - 40) + 1 : 0;
  const cut = line.slice(from, from + 200);
  return `${from ? "…" : ""}${cut}${from + 200 < line.length ? "…" : ""}`;
};

const inMessages =
  (words: Matcher) =>
  (botId: string, message: Message, found: FoundMessage[]) => {
    const line = lineWith(message, words);
    if (line)
      found.push({
        at: message.at,
        botId,
        messageId: message.id,
        role: message.role,
        text: around(line, words),
        ...(message.from && { from: message.from.name }),
        ...(message.to && { to: message.to.name }),
      });
  };

// An address, with what a markdown link calls it.
const link =
  /(?:\[([^\]\n]+)\]\()?(https?:\/\/(?:[^\s<>"'()[\]`]|\([^\s<>"'()]*\))+)/g;

// The links whose address or name has the words, each where it was last sent.
const inLinks = (words: Matcher) => {
  const seen = new Set<string>();
  return (botId: string, message: Message, found: FoundLink[]) => {
    const text = textOf(message);
    if (!text.includes("://")) return;
    for (const [, title, address] of text.matchAll(link)) {
      const url = address!.replace(/[.,;:!?*_]+$/, "");
      const key = `${botId} ${url}`;
      if (seen.has(key) || !words.in(`${title ?? ""} ${url}`)) continue;
      seen.add(key);
      found.push({
        at: message.at,
        botId,
        messageId: message.id,
        url,
        ...(title && title !== url && { title }),
      });
    }
  };
};

// Where a file came up last in its bot's chat: the message it was sent with,
// else the newest that names it.
const messageWith = (
  messages: readonly Message[],
  path: string,
): Found["messageId"] => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    (
      messages.findLast(({ attachments }) =>
        attachments?.some((file) => file.path === path),
      ) ?? messages.findLast(({ text }) => text.includes(name))
    )?.id ?? null
  );
};

const inFiles = (host: FeatureHost, found: Matcher): FoundFile[] =>
  host.bots
    .list()
    .flatMap(({ id: botId }) =>
      host.bots.files(botId).flatMap(([path, at]) =>
        // macOS may write an accent after its letter.
        found.in(path.normalize("NFC")) ? [{ at, botId, path }] : [],
      ),
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, most.files)
    .map((file) => ({
      ...file,
      messageId: messageWith(host.bots.messages(file.botId), file.path),
    }));

// What a routine is called and does, and all that starts it, as its details
// say it.
const wordsOf = (routine: Routine) =>
  [
    routine.title,
    routine.instructions,
    ...triggersOf(routine).flatMap((trigger) => {
      const { narrowed, text } = describeOne(
        trigger,
        routine.nextRunAt,
        undefined,
      );
      return [text, ...narrowed];
    }),
  ].join(" ");

// One letter is in everything, though one of another script may be a word.
const worth = (query: string) =>
  query.trim().length > 1 || /[^\u0000-\u007f]/.test(query);

export const search = defineFeature<SearchCommands>({
  commands: {
    find: async ({ query }, { host }) => {
      const found = worth(query) ? matcher(query) : null;
      if (!found)
        return {
          files: [],
          links: [],
          messages: [],
          reached: { links: null, messages: null },
          routines: [],
        };
      const messages = await walk(
        host,
        null,
        { budget: recentMessages, cap: most.messages },
        inMessages(found),
      );
      const links = await walk(
        host,
        null,
        { budget: recentMessages, cap: most.links },
        inLinks(found),
      );
      return {
        files: inFiles(host, found),
        links: links.found,
        messages: messages.found,
        reached: { links: links.reached, messages: messages.reached },
        routines: host.bots
          .list()
          .flatMap(({ id: botId }) =>
            host.routines
              .of(botId)
              .filter((routine) => found.in(wordsOf(routine)))
              .map(({ id, title }) => ({ botId, id, title })),
          )
          .slice(0, most.routines),
      };
    },
    older: async ({ query, reached }, { host }) => {
      const found = matcher(query);
      const none = { found: [], reached: null };
      const everything = { budget: Infinity };
      const messages =
        found && reached.messages !== null
          ? await walk(
              host,
              reached.messages,
              { ...everything, cap: most.messages },
              inMessages(found),
            )
          : none;
      const links =
        found && reached.links !== null
          ? await walk(
              host,
              reached.links,
              { ...everything, cap: most.links },
              inLinks(found),
            )
          : none;
      return {
        links: links.found,
        messages: messages.found,
        reached: { links: links.reached, messages: messages.reached },
      };
    },
  },
  name: "search",
});
