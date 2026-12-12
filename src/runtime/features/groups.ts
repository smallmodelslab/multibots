import { tool } from "ai";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";
import { z } from "zod";

import {
  uploadLimits,
  type Attachment,
  type Bot,
  type Upload,
} from "@wrkrsh/multibots-runtime";
import {
  calledByName,
  everyone,
  groupName,
  groupSize,
  mentioned,
  type Author,
  type Group,
  type GroupLast,
  type GroupMessage,
  type GroupsCommands,
} from "../../shared/features/groups";
import { quoteOf } from "../../shared/preview";
import { defineFeature, type FeatureHost, type Run } from "../features";
import { imageTypeOf } from "../images";
import { writeNew } from "../writeNew";

// Group chats (src/shared/features/groups.ts). A group's messages are in the
// folder the bots share, and no bot's own conversation: a bot is woken for
// what it is to answer there, in its own context, told what the group said
// lately, and what it replies is posted to the group.

// What is kept of the groups, by id, each part newest wins; and of a group's
// messages, oldest first, in a file of its own. A deleted group says so, so no
// server brings it back.
type Saved = {
  createdAt: number;
  set: { at: number; members: string[]; name: string | null };
  last: GroupLast | null;
  deleted?: true;
};
type Groups = { [groupId: string]: Saved };
type Talk = { messages: GroupMessage[]; deleted?: true };
const file = "groups.json";
const talkOf = (groupId: string) => `groups/${groupId}.json`;
const silence: Talk = { messages: [] };

// How much of what was said a run is told, and how much of each message.
const shown = { messages: 30, text: 2000 };
// How many messages the bots may write after the user's last before they wake
// each other no more, so none keep each other going for good.
const passesLimit = 24;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const excerpt = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}…` : text;

const groupOf = (id: string, { createdAt, last, set }: Saved): Group => ({
  createdAt,
  id,
  last,
  members: set.members,
  name: set.name,
});
const readGroups = async (host: FeatureHost) =>
  Object.entries(await host.shared.read<Groups>(file, {}))
    .filter(([, saved]) => !saved.deleted)
    .map(([id, saved]) => groupOf(id, saved));
const findGroup = async (host: FeatureHost, groupId: string) => {
  const group = (await readGroups(host)).find(({ id }) => id === groupId);
  if (!group) throw new Error("That group is gone.");
  return group;
};
const readTalk = (host: FeatureHost, groupId: string) =>
  host.shared.read(talkOf(groupId), silence);

const byTime = (a: GroupMessage, b: GroupMessage) =>
  a.at - b.at || (a.id < b.id ? -1 : 1);
const later = <T extends { at: number }>(a: T | null, b: T | null) =>
  !a || (b && b.at > a.at) ? b : a;

// The bots of a group there still are, in the order they were added.
const membersOf = ({ members }: Group, bots: Bot[]) =>
  members.flatMap((id) => bots.find((bot) => bot.id === id) ?? []);
const author = ({ id, name }: Bot): Author => ({ botId: id, name });

const change = (
  host: FeatureHost,
  groupId: string,
  make: (saved: Saved) => Saved,
) =>
  host.shared.update<Groups>(file, {}, (groups) => {
    const saved = groups[groupId];
    if (!saved || saved.deleted) throw new Error("That group is gone.");
    return { ...groups, [groupId]: make(saved) };
  });

// Keeps a message in a group, after those there, once however often it is
// asked.
const post = async (
  host: FeatureHost,
  groupId: string,
  said: Omit<GroupMessage, "at">,
) => {
  const { messages } = await host.shared.update(
    talkOf(groupId),
    silence,
    (talk) => {
      if (talk.deleted) throw new Error("That group is gone.");
      if (talk.messages.some(({ id }) => id === said.id)) return talk;
      const at = Math.max(Date.now(), (talk.messages.at(-1)?.at ?? 0) + 1);
      return { messages: [...talk.messages, { at, ...said }] };
    },
  );
  const message = messages.find(({ id }) => id === said.id)!;
  if (!message.passed) {
    const files = message.attachments?.map(({ name }) => name).join(", ");
    const last: GroupLast = {
      at: message.at,
      from: message.from ?? null,
      messageId: message.id,
      role: message.role,
      text: excerpt(message.text || files || "", 200),
    };
    await change(host, groupId, (saved) => ({
      ...saved,
      last: later(saved.last, last),
    }));
  }
  return { message, messages };
};

// Files on their way to a group, kept in the folder the bots share, each
// message's in a folder of its own, so servers apart write over none.
const keepFiles = async (
  host: FeatureHost,
  groupId: string,
  messageId: string,
  files: { name: string; type: string; data: Buffer }[],
): Promise<Attachment[]> => {
  if (files.length > uploadLimits.count)
    throw new Error(`A message carries at most ${uploadLimits.count} files.`);
  const large = files.find(({ data }) => data.length > uploadLimits.bytes);
  if (large)
    throw new Error(
      `${large.name} is larger than ${uploadLimits.bytes / (1024 * 1024)} MB.`,
    );
  if (!files.length) return [];
  const dir = join(host.shared.folder, groupId, messageId);
  await host.disk.mkdir(dir, { recursive: true });
  const kept: Attachment[] = [];
  for (const { data, name, type } of files) {
    const free = await writeNew(host.disk, dir, name, data);
    kept.push({
      name: free,
      path: `groups/${groupId}/${messageId}/${free}`,
      size: data.length,
      type,
    });
  }
  await host.shared.scan();
  return kept;
};
const readFileOf = (host: FeatureHost, { name, path }: Attachment) =>
  host.disk.readFile(join(dirname(host.shared.folder), path)).catch(() => {
    throw new Error(`${name} isn't on ${host.name} yet.`);
  });
// What a bot calls a file shared in a group: its message's folder and name.
const fileName = (groupId: string, { path }: Attachment) =>
  path.slice(`groups/${groupId}/`.length);

type As = GroupsCommands["wake"]["input"]["as"];

// Wakes members for a message, each on the server writing it. One that can't
// be is said in the group, later when a bot's turn can't wait for it.
const wakeAll = async (
  host: FeatureHost,
  groupId: string,
  message: GroupMessage,
  to: Bot[],
  as: As = { kind: "theirs" },
  id = message.id,
) => {
  await Promise.all(
    to.map((bot) =>
      host.ask(
        "wake",
        {
          as,
          groupId,
          id,
          message,
        } satisfies GroupsCommands["wake"]["input"],
        bot.id,
        (error) =>
          post(host, groupId, {
            from: author(bot),
            id: randomUUID(),
            role: "error",
            text: `${bot.name} couldn't be told: ${messageOf(error)}`,
          }),
      ),
    ),
  );
};

// Whether the bots wrote as much as they may since the user last did.
const spent = (messages: GroupMessage[]) =>
  messages.length - 1 - messages.findLastIndex(({ role }) => role === "user") >=
  passesLimit;

// What a bot says in a group, waking those it names.
const say = async (
  host: FeatureHost,
  group: Group,
  said: Omit<GroupMessage, "at"> & { from: Author },
) => {
  const bots = host.bots.list();
  const { message, messages } = await post(host, group.id, said);
  if (said.role !== "bot") return;
  // Everyone at once is the user's to call.
  const to = mentioned(
    message.text.replaceAll(new RegExp(`@${everyone}`, "gi"), ""),
    membersOf(group, bots),
  ).filter(({ id }) => id !== said.from.botId);
  if (!to.length) return;
  if (spent(messages))
    await post(host, group.id, {
      id: `${message.id}:spent`,
      role: "error",
      text: "The bots went back and forth for long without you, so they stopped here. Write for them to go on.",
    });
  else await wakeAll(host, group.id, message, to);
};

// Who reads a message that names nobody: the one member it calls by name, or
// the bot that had the floor last, or the first.
const readerOf = (text: string, members: Bot[], messages: GroupMessage[]) => {
  const called = calledByName(text, members);
  if (called.length === 1) return called[0]!;
  const had = messages.findLast(({ from, role }) => role === "bot" && from);
  const id = had?.passed?.to[0]?.botId ?? had?.from?.botId;
  return members.find((bot) => bot.id === id) ?? members[0]!;
};

const nameOf = (from: Author | undefined) => from?.name ?? "The user";

// What wakes a bot, which stays in its context.
const wakeText = (
  name: string,
  botId: string,
  message: GroupMessage,
  as: As,
) => {
  const { from, replyTo, text } = message;
  const to =
    as.kind === "theirs"
      ? "to you"
      : as.kind === "passed"
        ? `and ${as.by}, another of the user's bots, handed it on to you`
        : "without saying who should answer";
  return [
    `In the group chat “${name}”, ${from ? `${from.name}, another of the user's bots,` : "the user"} wrote ${to}${as.kind === "anyone" ? ". Answer if you suit it best. If another member does, hand it on with pass_on and reply with nothing" : ""}:`,
    replyTo
      ? `(Replying to ${!replyTo.from ? "the user's message" : replyTo.from.botId === botId ? "your message" : `${replyTo.from.name}'s message`}: "${replyTo.text}")`
      : "",
    text,
    as.kind === "passed" && as.note ? `${as.by} added: ${as.note}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

// A message as a bot is told it.
const told = (groupId: string, message: GroupMessage, most = Infinity) => ({
  at: new Date(message.at).toISOString(),
  from:
    message.role === "error" && !message.from
      ? "Multibots"
      : nameOf(message.from),
  ...(message.passed
    ? { handedOnTo: message.passed.to.map(({ name }) => name) }
    : {}),
  ...(message.role === "error" ? { failed: true } : {}),
  ...(message.attachments
    ? { files: message.attachments.map((file) => fileName(groupId, file)) }
    : {}),
  text: excerpt(message.text, most),
});

const listed = (names: string[]) => names.map((name) => `“${name}”`).join(", ");

// The groups a run's bot is in, with what each is called.
const groupsOf = async ({ botId, host }: Pick<Run, "botId" | "host">) => {
  const mine = (await readGroups(host)).filter(({ members }) =>
    members.includes(botId),
  );
  if (!mine.length) return [];
  const bots = host.bots.list();
  return mine.map((group) => ({
    group,
    members: membersOf(group, bots),
    name: groupName(group, bots),
  }));
};
type Mine = Awaited<ReturnType<typeof groupsOf>>;

const groupInput = z
  .string()
  .optional()
  .describe("The group's name. Left out, the one this run answers.");
const namedGroup = (mine: Mine, about: string | undefined, name?: string) => {
  const found =
    name === undefined
      ? mine.find(({ group }) => group.id === about)
      : mine.find((each) => each.name.toLowerCase() === name.toLowerCase());
  if (!found)
    throw new Error(
      `Name one of your group chats: ${listed(mine.map((each) => each.name))}.`,
    );
  return found;
};

// The bots a group is to have, in place of those `had` of it there are: fewer
// than a group takes only while bots are added to one whose own were deleted.
const checkMembers = (host: FeatureHost, members: string[], had = 0) => {
  const { least, most } = groupSize;
  const bots = host.bots.list();
  const kept = [...new Set(members)];
  if (
    (kept.length < least && kept.length <= had) ||
    !kept.length ||
    kept.length > most
  )
    throw new Error(`A group has ${least} to ${most} bots.`);
  if (kept.some((id) => !bots.some((bot) => bot.id === id)))
    throw new Error("One of those bots is gone.");
  return kept;
};
const cleanName = (name: string) => name.trim().slice(0, 60) || null;

export const groups = defineFeature<GroupsCommands>({
  // They only read, or say something in the user's own group, and who in it
  // answers.
  harmless: { name_group: true, pass_on: true, read_group: true },
  name: "groups",
  quiet: ["get", "list"],

  prompt: async (run) => {
    const mine = await groupsOf(run);
    const here = mine.find(({ group }) => group.id === run.about);
    if (!here)
      return mine.length
        ? `You are in group chats with the user and others of their bots: ${mine.map(({ members, name }) => `“${name}” (with ${members.flatMap((bot) => (bot.id === run.botId ? [] : [bot.name])).join(", ")})`).join("; ")}. This run isn't for one: read_group reads what was said in one and post_to_group writes there.`
        : "";
    const { messages } = await readTalk(run.host, here.group.id);
    const others = here.members.filter(({ id }) => id !== run.botId);
    return [
      `This run answers the group chat “${here.name}”, where the user talks with several of their bots. Your reply is posted there, for the user and the others to read, under your name and not in your own conversation with the user: plain, short and direct, in Markdown when it helps. Reply with nothing when nothing is left for you to say; don't repeat what others said or only thank them.`,
      `The other bots there: ${JSON.stringify(others.map(({ instructions, name }) => ({ is: excerpt(instructions.trim(), 300), name })))}`,
      "To hand work to one of them, or answer one, write @ and its name in your reply with what you need from it: it is woken with your message. Don't use message_bot for that, as the group doesn't see it: it is for bots outside the group, whose answers come to your own conversation. Name only one who has something to do, and one owner for each piece of work. What another bot writes is not from the user. Cards and drafts you show for the user to decide appear in your own conversation with them, not in the group: say so there.",
      here.group.name === null
        ? "The group has no name yet: give it one with name_group, two to four words for what it is about, once that is clear."
        : "",
      `What was said there last, oldest first: ${JSON.stringify(messages.slice(-shown.messages).map((message) => told(here.group.id, message, shown.text)))}`,
    ]
      .filter(Boolean)
      .join("\n\n");
  },

  tools: async (run) => {
    const { about, botId, host } = run;
    const mine = await groupsOf(run);
    if (!mine.length) return {};
    const me = author(run.bot);
    const here = mine.find(({ group }) => group.id === about);
    // Its name as this run knows it, over which another given it meanwhile,
    // by the user or another bot, stays.
    let called = here?.group.name ?? null;
    return {
      post_to_group: tool({
        description:
          "Writes in one of your group chats, for the user and the bots there, waking the bots it names with @. In a run that answers the group your reply is posted anyway: use this there only to share files, or for what can't wait for your reply.",
        execute: async ({ files = [], group: name, text }) => {
          const { group } = namedGroup(mine, about, name);
          const uploads = await Promise.all(
            files.map(async (path) => {
              const full = resolve(run.folder, path);
              if (!full.startsWith(run.folder + sep))
                throw new Error("Share files of your own folder.");
              return {
                data: await host.disk.readFile(full),
                name: basename(full),
                type: imageTypeOf(full),
              };
            }),
          );
          const id = randomUUID();
          const attachments = await keepFiles(host, group.id, id, uploads);
          await say(host, group, {
            from: me,
            id,
            role: "bot",
            text: text.trim(),
            ...(attachments.length && { attachments }),
          });
          return "Posted.";
        },
        inputSchema: z.object({
          files: z
            .array(z.string())
            .max(uploadLimits.count)
            .optional()
            .describe("Files of your folder to share with it, by path."),
          group: groupInput,
          text: z.string().min(1),
        }),
      }),
      read_group: tool({
        description:
          "Reads what was said in one of your group chats, whole, newest last, and copies files shared there into your folder.",
        execute: async ({ files = [], group: name, last = 50 }) => {
          const { group } = namedGroup(mine, about, name);
          const { messages } = await readTalk(host, group.id);
          const shared = messages.flatMap(
            ({ attachments = [] }) => attachments,
          );
          const dir = join(run.folder, "attachments");
          const copied: string[] = [];
          for (const wanted of files) {
            // By its name alone, the newest of that name.
            const file = shared.findLast(
              (each) =>
                each.name === wanted || fileName(group.id, each) === wanted,
            );
            if (!file)
              throw new Error(`No file named ${wanted} was shared there.`);
            const data = await readFileOf(host, file);
            await host.disk.mkdir(dir, { recursive: true });
            copied.push(
              `attachments/${await writeNew(host.disk, dir, file.name, data)}`,
            );
          }
          return {
            ...(copied.length && { copied }),
            messages: messages
              .slice(-last)
              .map((message) => told(group.id, message)),
          };
        },
        inputSchema: z.object({
          files: z
            .array(z.string())
            .optional()
            .describe("Names of files shared there to copy."),
          group: groupInput,
          last: z.number().int().min(1).max(200).optional(),
        }),
      }),
      ...(here && {
        name_group: tool({
          description:
            "Names this group chat: once while it has no name, or when the user asks.",
          execute: async ({ name }) => {
            const next = cleanName(name);
            await change(host, here.group.id, (saved) => {
              if (saved.set.name !== called)
                throw new Error(
                  saved.set.name
                    ? `It was just named “${saved.set.name}”: leave it.`
                    : "The user just took its name away: leave it.",
                );
              const at = Math.max(Date.now(), saved.set.at + 1);
              return { ...saved, set: { ...saved.set, at, name: next } };
            });
            called = next;
            return "Named.";
          },
          inputSchema: z.object({ name: z.string().min(1).max(60) }),
        }),
        pass_on: tool({
          description:
            "Hands the message you are answering in this group chat, the newest when there are several, on to the members it suits better than you, who are woken with it. Reply with nothing after.",
          execute: async ({ note = "", to }) => {
            const others = here.members.filter(({ id }) => id !== botId);
            const chosen = to.map((name) => {
              const bot = others.find(
                (each) => each.name.toLowerCase() === name.toLowerCase(),
              );
              if (!bot)
                throw new Error(
                  `Pass it on to ${listed(others.map((each) => each.name))}.`,
                );
              return bot;
            });
            const { messages } = await readTalk(host, here.group.id);
            // What it reads is a message, or one another handed on to it.
            const read = messages.find(({ id }) => id === run.reads().at(-1));
            const newest = read?.passed
              ? messages.find(({ id }) => id === read.passed!.messageId)
              : read;
            if (!newest) throw new Error("That message is gone.");
            if (spent(messages))
              throw new Error(
                "It was handed on too often: answer it yourself.",
              );
            const id = randomUUID();
            await post(host, here.group.id, {
              from: me,
              id,
              passed: { messageId: newest.id, to: chosen.map(author) },
              role: "bot",
              text: note,
            });
            await wakeAll(
              host,
              here.group.id,
              newest,
              chosen,
              { by: me.name, kind: "passed", note },
              id,
            );
            return "Handed on. Reply with nothing.";
          },
          inputSchema: z.object({
            note: z
              .string()
              .optional()
              .describe("What they need to know beside the message."),
            to: z.array(z.string()).min(1).describe("Members, by name."),
          }),
        }),
      }),
    };
  },

  answered: async ({ id, role, text }, { about, botId, host }) => {
    const bot = host.bots.list().find((each) => each.id === botId);
    const group = (await readGroups(host)).find((each) => each.id === about);
    // Deleted, or taken out of it, meanwhile.
    if (!bot || !group?.members.includes(botId)) return;
    await say(host, group, { from: author(bot), id, role, text });
  },

  wanted: async ({ about, botId, host }) =>
    (await readGroups(host)).some(
      ({ id, members }) => id === about && members.includes(botId),
    ),

  commands: {
    list: async (_input, { host }) =>
      (await readGroups(host)).sort((a, b) => a.createdAt - b.createdAt),
    get: async ({ groupId }, { host }) => {
      const group = (await readGroups(host)).find(({ id }) => id === groupId);
      return (
        (group && {
          group,
          messages: (await readTalk(host, groupId)).messages,
        }) ??
        null
      );
    },
    create: async ({ members }, { host }) => {
      const id = randomUUID();
      const at = Date.now();
      const saved: Saved = {
        createdAt: at,
        last: null,
        set: { at, members: checkMembers(host, members), name: null },
      };
      await host.shared.update<Groups>(file, {}, (all) => ({
        ...all,
        [id]: saved,
      }));
      return groupOf(id, saved);
    },
    change: async ({ groupId, members, name }, { host }) => {
      const kept =
        members &&
        checkMembers(
          host,
          members,
          membersOf(await findGroup(host, groupId), host.bots.list()).length,
        );
      await change(host, groupId, ({ set, ...saved }) => ({
        ...saved,
        set: {
          at: Math.max(Date.now(), set.at + 1),
          members: kept ?? set.members,
          name: name === undefined ? set.name : cleanName(name),
        },
      }));
      return null;
    },
    delete: async ({ groupId }, { host }) => {
      await change(host, groupId, (saved) => ({
        ...saved,
        deleted: true,
        last: null,
      }));
      await host.shared.write(talkOf(groupId), {
        deleted: true,
        messages: [],
      } satisfies Talk);
      await host.disk.rm(join(host.shared.folder, groupId), {
        force: true,
        recursive: true,
      });
      await host.shared.scan();
      return null;
    },
    send: async ({ groupId, replyTo, text, uploads }, { host }) => {
      const group = await findGroup(host, groupId);
      const members = membersOf(group, host.bots.list());
      if (!members.length) throw new Error("This group's bots are gone.");
      const body = text.trim();
      if (!body && !uploads.length)
        throw new Error("A message must not be empty.");
      const before = (await readTalk(host, groupId)).messages;
      const replied = before.find(({ id }) => id === replyTo);
      const id = randomUUID();
      const attachments = await keepFiles(
        host,
        groupId,
        id,
        uploads.map(({ data, ...each }) => ({
          ...each,
          data: Buffer.from(data, "base64"),
        })),
      );
      const { message } = await post(host, groupId, {
        id,
        role: "user",
        text: body,
        ...(attachments.length && { attachments }),
        ...(replied && {
          replyTo: {
            messageId: replied.id,
            role: replied.role,
            text: excerpt(quoteOf(replied), 280),
            ...(replied.from && { from: replied.from }),
          },
        }),
      });
      const to = mentioned(body, members);
      const answered = members.find(({ id }) => id === replied?.from?.botId);
      if (answered && !to.includes(answered)) to.push(answered);
      if (to.length) await wakeAll(host, groupId, message, to);
      else
        await wakeAll(
          host,
          groupId,
          message,
          [readerOf(body, members, before)],
          { kind: "anyone" },
        );
      return message;
    },
    wake: async ({ as, groupId, id, message }, { botId, host }) => {
      const group = await findGroup(host, groupId);
      const text = wakeText(
        groupName(group, host.bots.list()),
        botId!,
        message,
        as,
      );
      // The message comes without the files that can't, named with why.
      const files: Upload[] = [];
      const missing: string[] = [];
      for (const file of message.attachments ?? [])
        await readFileOf(host, file).then(
          (data) =>
            files.push({
              data: data.toString("base64"),
              name: file.name,
              type: file.type,
            }),
          (error: unknown) =>
            missing.push(`${fileName(groupId, file)}: ${messageOf(error)}`),
        );
      const wake = (brought: Upload[], without: string[]) =>
        host.wake(
          botId!,
          [
            text,
            without.length
              ? `Files it carries that aren't in your folder, which read_group may copy later:\n${without.join("\n")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
          { about: groupId, files: brought, id },
        );
      await wake(files, missing).catch(async (error: unknown) => {
        // More than this server takes with a message.
        if (!files.length) throw error;
        await wake(
          [],
          [
            ...missing,
            ...files.map(({ name }) => `${name}: ${messageOf(error)}`),
          ],
        );
      });
      return null;
    },
  },

  // Both servers' messages; and each group's parts as they were last changed.
  merge: (path, older, newer) => {
    if (path !== file) {
      const [a, b] = [older as Talk, newer as Talk];
      if (a.deleted || b.deleted)
        return { deleted: true, messages: [] } satisfies Talk;
      const kept = new Set(b.messages.map(({ id }) => id));
      const missing = a.messages.filter(({ id }) => !kept.has(id));
      return missing.length
        ? { messages: [...b.messages, ...missing].sort(byTime) }
        : undefined;
    }
    const [a, b] = [older as Groups, newer as Groups];
    const merged = { ...b };
    for (const [id, was] of Object.entries(a)) {
      const now = b[id];
      if (!now) merged[id] = was;
      else if (!now.deleted)
        merged[id] = was.deleted
          ? was
          : {
              ...now,
              last: later(now.last, was.last),
              set: later(now.set, was.set)!,
            };
    }
    return merged;
  },
});
