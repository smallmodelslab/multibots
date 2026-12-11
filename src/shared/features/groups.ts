import type { Attachment, Bot, Quote, Upload } from "@wrkrsh/multibots-runtime";

// Group chats: two to six of the user's bots in one conversation with them.
// What windows and the runtime share of them.

export const groupSize = { least: 2, most: 6 };

// Who wrote a message, as they were called then.
export type Author = { botId: string; name: string };

export type Group = {
  id: string;
  // What the user or a bot called it; null until one does, when it goes by
  // its members (`groupName`).
  name: string | null;
  // Its bots, by their ids, some of which may be deleted since.
  members: string[];
  createdAt: number;
  last: GroupLast | null;
};
// What was said there last, as a list shows it.
export type GroupLast = {
  messageId: string;
  at: number;
  // Null for the user, and for what the group says itself.
  from: Author | null;
  role: GroupMessage["role"];
  text: string;
};

export type GroupMessage = {
  id: string;
  at: number;
  // An error is why a bot (`from`), or the group, couldn't answer.
  role: "user" | "bot" | "error";
  text: string;
  // The bot that wrote it.
  from?: Author;
  // The message it replies to, and who wrote that when a bot did.
  replyTo?: Omit<Quote, "from"> & { from?: Author };
  // In the folder the bots share, by path there.
  attachments?: Attachment[];
  // The bot handed a message on to these, with what it told them.
  passed?: { messageId: string; to: Author[] };
};

export type GroupsCommands = {
  list: { input: null; result: Group[] };
  // Null once it is deleted.
  get: {
    input: { groupId: string };
    result: { group: Group; messages: GroupMessage[] } | null;
  };
  create: { input: { members: string[] }; result: Group };
  // An empty name takes it back to its members' names.
  change: {
    input: { groupId: string; name?: string; members?: string[] };
    result: null;
  };
  delete: { input: { groupId: string }; result: null };
  // The user writes there. It goes to the bots it names with `@`, or all of
  // them with `@everyone`, and to the one whose message it replies to; with
  // neither, one of them reads it and answers or hands it on.
  send: {
    input: {
      groupId: string;
      text: string;
      uploads: Upload[];
      // The id of the message it replies to.
      replyTo?: string;
    };
    result: GroupMessage;
  };
  // A message for a member to read, asked of the server writing that bot by
  // the one that has the message: `as` says whether it is for the bot alone,
  // for whoever suits it best, or handed on by another.
  wake: {
    input: {
      groupId: string;
      // Names the wake.
      id: string;
      message: GroupMessage;
      as:
        | { kind: "theirs" }
        | { kind: "anyone" }
        | { kind: "passed"; by: string; note: string };
    };
    result: null;
  };
};

// What a group is called: its own name, or its members'.
export const groupName = (
  { members, name }: Pick<Group, "members" | "name">,
  bots: Pick<Bot, "id" | "name">[],
) => {
  if (name) return name;
  const names = members.flatMap(
    (id) => bots.find((bot) => bot.id === id)?.name ?? [],
  );
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "Group");
};

export const everyone = "everyone";

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const named = (names: string[], before: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_@.])${before}(${names
      .filter(Boolean)
      .toSorted((a, b) => b.length - a.length)
      .map(escaped)
      .join("|")})(?![\\p{L}\\p{N}_])`,
    "giu",
  );

// Where a text mentions any of `names` with `@`, in order.
export const mentions = (text: string, names: string[]) =>
  names.some(Boolean)
    ? [...text.matchAll(named(names, "@"))].map((match) => ({
        at: match.index,
        length: match[0].length,
        name: match[1]!,
      }))
    : [];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// The members a text mentions, and all of them with `@everyone`.
export const mentioned = <B extends Pick<Bot, "id" | "name">>(
  text: string,
  members: B[],
) => {
  const found = mentions(text, [everyone, ...members.map(({ name }) => name)]);
  return members.filter(({ name }) =>
    found.some((each) => same(each.name, everyone) || same(each.name, name)),
  );
};

// The members a text names in passing, without `@`.
export const calledByName = <B extends Pick<Bot, "id" | "name">>(
  text: string,
  members: B[],
) => {
  const found = [
    ...text.matchAll(
      named(
        members.map(({ name }) => name),
        "",
      ),
    ),
  ].map((match) => match[1]!);
  return members.filter(({ name }) => found.some((each) => same(each, name)));
};
