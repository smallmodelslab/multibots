import { tool } from "ai";
import assert from "node:assert/strict";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import {
  featuresName,
  sharedId,
  type Card,
  type Command,
} from "@wrkrsh/multibots-runtime";
import type { HostInfo } from "../shared/peer";
import type { Bots } from "./bots";
import { defineCard, defineFeature } from "./features";
import type { Replica } from "./replica";
import {
  bot,
  folder,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "./rig";
import { router } from "./route";

// A feature as one is written (README, "Adding a feature"), on servers of
// ./rig.ts.

type Notes = { notes: string[] };
// The notes a bot's user kept, by the card that asked.
type Kept = { [cardId: string]: string };
type NotesCommands = {
  list: { input: null; result: string[] };
  secret: { input: null; result: string | null };
  remember: { input: { note: string; secret?: string }; result: null };
  nudge: { input: { text: string }; result: null };
  suggest: { input: { note: string }; result: Card<{ note: string }> };
  tellSelf: { input: { from: string }; result: null };
};

const none: Notes = { notes: [] };
const notes = defineFeature<NotesCommands>({
  cards: {
    keep: defineCard<{ note: string }>({
      decide: async (card, { choice }, { botId, host }) => {
        if (choice !== "keep") return;
        await host.bot(botId).update<Kept>("notes/kept.json", {}, (kept) => ({
          ...kept,
          [card.id]: card.data.note,
        }));
        return { wake: `The user kept the note “${card.data.note}”.` };
      },
      text: ({ choice, data, state }) =>
        state === "waiting"
          ? `Keep the note “${data.note}”?`
          : choice === "keep"
            ? `Kept the note “${data.note}”.`
            : `Dropped the note “${data.note}”.`,
    }),
  },
  commands: {
    list: async (_input, { botId, host }) =>
      botId
        ? Object.values(await host.bot(botId).read<Kept>("notes/kept.json", {}))
        : (await host.shared.read("notes.json", none)).notes,
    suggest: ({ note }, { botId, host }) =>
      host.cards.show(botId!, "keep", { note }),
    nudge: async ({ text }, { botId, host }) => {
      await host.wake(botId!, text);
      return null;
    },
    remember: async ({ note, secret }, { host }) => {
      await host.shared.update("notes.json", none, (kept) => ({
        notes: [...kept.notes, note],
      }));
      if (secret) await host.shared.write("notes.sealed", secret);
      return null;
    },
    secret: (_input, { host }) =>
      host.shared.read<string | null>("notes.sealed", null),
    tellSelf: async ({ from }, { botId, host }) => {
      await host.bots.send(from, botId!, "Hello");
      return null;
    },
  },
  // The newer's notes, then those only the older has.
  merge: (_file, older, newer) => {
    const { notes } = newer as Notes;
    return {
      notes: [
        ...notes,
        ...(older as Notes).notes.filter((note) => !notes.includes(note)),
      ],
    };
  },
  name: "notes",
  prompt: () => "You suggest notes with suggestNote.",
  tools: (run) => ({
    suggestNote: tool({
      description: "Asks the user whether to keep a note.",
      execute: async ({ note }) => {
        await run.card("keep", { note });
        return "Asked.";
      },
      inputSchema: z.object({ note: z.string() }),
    }),
    tell: tool({
      description: "Tells another bot something.",
      execute: async ({ text, to }) => {
        await run.host.bots.send(run.botId, to, text);
        return "Told.";
      },
      inputSchema: z.object({ text: z.string(), to: z.string() }),
    }),
  }),
});

// Whether the model was asked anything that says `words`.
const told = (asked: string[], words: string) =>
  asked.some((each) => each.includes(words));

test("a feature's tool shows a card, and what the user decides wakes the bot", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const one = await started(
    server({
      asked,
      dir,
      features: [notes],
      says: [{ input: { note: "Buy milk" }, tool: "suggestNote" }],
    }),
  );
  const { bots, changes } = one;
  try {
    const { id: botId } = await bots.handle(bot("Ada"));
    await bots.handle({ botId, text: "Hello", type: "bot.send", uploads: [] });
    const shown = await rested(one, botId, 2);

    // The run had the feature's tool and what it tells the bot.
    assert.ok(told(asked, "You suggest notes with suggestNote."));
    assert.ok(told(asked, "Asks the user whether to keep a note."));

    // Its card waits in a message of its own, which says it in plain words,
    // and the bot is marked.
    const message = shown.messages.find(({ cards }) => cards)!;
    const card = message.cards![0]!;
    assert.deepEqual(
      [card.kind, card.state, card.data],
      ["keep", "waiting", { note: "Buy milk" }],
    );
    assert.equal(message.text, "Keep the note “Buy milk”?");
    assert.equal((await bots.handle({ type: "bots.list" }))[0]!.waiting, 1);

    // Deciding it does what its kind does, keeps the outcome, and wakes the
    // bot, which is told what came of the card.
    const decide = (choice: string) =>
      bots.handle({
        botId,
        cardId: card.id,
        choice,
        messageId: message.id,
        type: "card.decide",
      });
    await decide("keep");
    const after = await rested(one, botId, 3);
    const decided = after.messages.find(({ cards }) => cards)!.cards![0]!;
    assert.deepEqual(
      [decided.state, decided.choice, decided.text],
      ["done", "keep", "Kept the note “Buy milk”."],
    );
    assert.equal(after.bot.waiting, undefined);
    assert.ok(told(asked, "The user kept the note “Buy milk”."));
    assert.ok(told(asked, "Kept the note “Buy milk”."));

    // What it kept is in the bot's folder, and a window is told to ask again.
    assert.deepEqual(
      await bots.handle({
        botId,
        feature: "notes",
        name: "list",
        type: "feature",
      }),
      ["Buy milk"],
    );
    assert.ok(
      changes.some(
        (change) =>
          JSON.stringify(change) ===
          JSON.stringify({ botId, feature: "notes" }),
      ),
    );

    // Decided, it stays decided.
    await decide("keep");
    await assert.rejects(decide("drop"), /That is already decided\./);

    // A command about the bot wakes it, and can't wait on the turn it holds.
    const ask = (name: "nudge" | "tellSelf", input: unknown) =>
      bots.handle({ botId, feature: "notes", input, name, type: "feature" });
    await ask("nudge", { text: "The notes were exported." });
    await rested(one, botId, 4);
    assert.ok(told(asked, "The notes were exported."));
    const other = await bots.handle(bot("Bob"));
    await assert.rejects(
      ask("tellSelf", { from: other.id }),
      /woken in its own turn with wake/,
    );
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a file in a bot's folder whose write was cut short is finished at the next start", async () => {
  const dir = await folder();
  const one = await started(server({ dir, features: [notes] }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await one.bots.handle({
      botId,
      feature: "notes",
      input: { note: "Buy milk" },
      name: "suggest",
      type: "feature",
    });
    const detail = await one.bots.handle({ botId, type: "bot.get" });
    const message = detail!.messages.find(({ cards }) => cards)!;
    await one.bots.handle({
      botId,
      cardId: message.cards![0]!.id,
      choice: "keep",
      messageId: message.id,
      type: "card.decide",
    });
    await rested(one, botId, 2);
    await one.bots.close();
    // As when the runtime dies once the write is recorded, before the file
    // is in its place.
    const file = join(dir, botId, "notes", "kept.json");
    await rename(file, `${file}.tmp`);
    const again = await started(server({ dir, features: [notes] }));
    try {
      assert.deepEqual(
        await again.bots.handle({
          botId,
          feature: "notes",
          name: "list",
          type: "feature",
        }),
        ["Buy milk"],
      );
      assert.ok(await again.replica.copy(botId, "notes/kept.json"));
    } finally {
      await again.bots.close();
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a bot's message to another is in its conversation, from the bot", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const one = await started(server({ asked, dir, features: [notes], says }));
  const { bots } = one;
  try {
    const ada = await bots.handle(bot("Ada"));
    const bob = await bots.handle(bot("Bob"));
    says.push({
      input: { text: "Lunch is at noon.", to: bob.id },
      tool: "tell",
    });
    await bots.handle({
      botId: ada.id,
      text: "Tell Bob about lunch",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, ada.id, 1);
    const [heard] = (await rested(one, bob.id, 1)).messages;
    assert.deepEqual(
      [heard!.role, heard!.text, heard!.from],
      ["user", "Lunch is at noon.", { botId: ada.id, name: "Ada" }],
    );
    assert.ok(told(asked, "Ada, another of the user's bots"));
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("what a feature keeps for all the bots reaches every server", async () => {
  const dirs = [await folder(), await folder()];
  let linked = true;
  const all = new Map<string, Server>();
  const others = (hostId: string) => () =>
    new Map(linked ? [...all].filter(([id]) => id !== hostId) : []);
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[at]!,
        features: [notes],
        hostId,
        others: others(hostId),
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const ask = (at: Server, name: "list" | "secret") =>
    at.bots.handle({ feature: "notes", name, type: "feature" });
  const listed = async (at: Server) =>
    ((await ask(at, "list")) as string[]).toSorted();
  const remember = (at: Server, input: NotesCommands["remember"]["input"]) =>
    at.bots.handle({
      feature: "notes",
      input,
      name: "remember",
      type: "feature",
    });
  try {
    await started(one);
    await started(two);
    await remember(one, { note: "Milk", secret: "a key" });
    assert.deepEqual(await listed(two), ["Milk"]);
    assert.equal(await ask(two, "secret"), "a key");
    assert.ok(
      two.changes.some(
        (change) =>
          JSON.stringify(change) ===
          JSON.stringify({ botId: sharedId, feature: "notes" }),
      ),
    );
    // The folder they share is no bot.
    assert.deepEqual(await two.bots.handle({ type: "bots.list" }), []);

    // Written apart, the two servers' files are what the feature makes of
    // both once they meet.
    linked = false;
    await remember(one, { note: "Eggs" });
    await remember(two, { note: "Tea" });
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    for (let tries = 0; tries < 400; tries += 1) {
      if ((await listed(two)).length === 3) break;
      await new Promise((wait) => setTimeout(wait, 5));
    }
    assert.deepEqual(await listed(one), ["Eggs", "Milk", "Tea"]);
    assert.deepEqual(await listed(two), ["Eggs", "Milk", "Tea"]);
    // And there it rests: neither sends the other what it has.
    const settle = () => new Promise((wait) => setTimeout(wait, 100));
    await settle();
    const before = one.changes.length + two.changes.length;
    await remember(one, { note: "Jam" });
    await remember(one, { note: "Oats" });
    await settle();
    assert.equal(one.changes.length + two.changes.length, before + 4);
    assert.deepEqual(await listed(two), ["Eggs", "Jam", "Milk", "Oats", "Tea"]);

    // A server that has the feature answers only the commands it has.
    await assert.rejects(
      one.bots.handle({ feature: "notes", name: "missing", type: "feature" }),
      /one has no notes missing\./,
    );
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("a server of before a feature is asked nothing of it", async () => {
  const host = (id: string, can?: string[]): HostInfo => ({
    can,
    id,
    model: null,
    name: id,
    os: "macOS",
    running: 0,
    screen: null,
    server: true,
    voice: null,
  });
  const asked: string[] = [];
  const route = (servers: HostInfo[]) =>
    router({
      bots: () => null,
      computer: () => null,
      hostId: "window",
      imessage: () => null,
      peers: {
        call: async (hostId) => {
          asked.push(hostId);
          return "answered";
        },
        handOn: () => Promise.reject(new Error("No bots here.")),
        servers: () => servers,
      },
      replica: {} as Replica,
    });
  const command: Command = { feature: "notes", name: "list", type: "feature" };
  const card: Command = {
    botId: "b",
    cardId: "c",
    choice: "keep",
    messageId: "m",
    type: "card.decide",
  };
  const old = host("old");
  const before = host("before", [featuresName]);
  const knows = host("knows", [featuresName, "notes"]);

  await assert.rejects(route([old])(command), /Update Multibots on old/);
  await assert.rejects(route([old])(card), /Update Multibots on old/);
  await assert.rejects(route([before])(command), /Update Multibots on before/);
  assert.equal(await route([old, before, knows])(command), "answered");
  assert.equal(await route([old, before])(card), "answered");
  assert.deepEqual(asked, ["knows", "before"]);
  // So is a bot of a feature's own elsewhere.
  const own: Command = { botId: "notes-1", type: "bot.get" };
  assert.equal(await route([before, knows])(own), "answered");
  assert.equal(asked.at(-1), "knows");

  // A server that lacks the feature passes its command to one that has it.
  const here = {
    handle: async () => "answered here",
    knows: (feature: string) => feature === "other",
  } as unknown as Bots;
  const from = (servers: HostInfo[]) =>
    router({
      bots: () => here,
      computer: () => null,
      hostId: "here",
      imessage: () => null,
      peers: {
        call: async (hostId) => `answered by ${hostId}`,
        handOn: () => Promise.reject(new Error("No bots here.")),
        servers: () => servers,
      },
      replica: {} as Replica,
    });
  assert.equal(await from([old, knows])(command), "answered by knows");
  assert.equal(await from([old])(command), "answered here");
  assert.equal(
    await from([knows])({ ...command, feature: "other" }),
    "answered here",
  );
});

test("what is asked of a feature's own bot elsewhere goes to the feature", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const far = defineFeature({
    elsewhere: async (command, { host }) => {
      asked.push(command.type);
      host.changed(command.botId);
      return null;
    },
    name: "far",
  });
  const { bots, changes } = await started(server({ dir, features: [far] }));
  try {
    const { id } = await bots.handle(bot("Ada"));
    changes.length = 0;
    await bots.handle({ botId: "far-1", type: "bot.get" });
    assert.deepEqual(asked, ["bot.get"]);
    // As any bot's change is told, not a feature's.
    assert.deepEqual(changes, [{ botId: "far-1" }]);
    assert.equal(
      (await bots.handle({ botId: id, type: "bot.get" }))?.bot.id,
      id,
    );
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
