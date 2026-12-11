import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import { bot, folder, rested, server, started, type Server } from "../rig";
import { memory } from "./memory";

type Call = { input: unknown; tool: string };

// Servers that reach each other while `linked`, and a way to talk to their
// bots: `talk` has a bot's model call a tool when one is given, and settles
// with what the bot's instructions said when it was asked.
const servers = async (names: string[]) => {
  const link = { on: true };
  const all = new Map<string, Server>();
  const models = new Map<string, { asked: string[]; says: Call[] }>();
  const dirs: string[] = [];
  for (const hostId of names) {
    const dir = await folder();
    dirs.push(dir);
    const model = { asked: [], says: [] };
    models.set(hostId, model);
    all.set(
      hostId,
      server({
        ...model,
        dir,
        features: [memory],
        hostId,
        others: () =>
          new Map(link.on ? [...all].filter(([id]) => id !== hostId) : []),
      }),
    );
  }
  for (const each of all.values()) await started(each);
  const talk = async (at: string, botId: string, tool?: string, input = {}) => {
    const { bots } = all.get(at)!;
    const { asked, says } = models.get(at)!;
    const before = await bots.handle({ botId, type: "bot.get" });
    const from = asked.length;
    if (tool) says.push({ input, tool });
    await bots.handle({ botId, text: "Hi", type: "bot.send", uploads: [] });
    await rested(
      all.get(at)!,
      botId,
      before!.messages.filter(({ role }) => role === "bot").length + 1,
    );
    const [prompt] = JSON.parse(asked[from]!) as [{ content: string }[]];
    const last = JSON.parse(asked.at(-1)!) as [unknown[]];
    return {
      read: JSON.stringify(prompt.at(-1)),
      result: JSON.stringify(last[0].at(-1)),
      system: prompt[0]!.content,
    };
  };
  return {
    all,
    link,
    stop: async () => {
      for (const each of all.values()) await each.bots.close();
      for (const dir of dirs) await rm(dir, { force: true, recursive: true });
    },
    talk,
  };
};

const idOf = (system: string, text: string) =>
  new RegExp(`"id":"([^"]+)","text":"${text}`).exec(system)![1]!;

test("a bot's memory is its own, but for who the user is", async () => {
  const { all, stop, talk } = await servers(["one"]);
  const { bots } = all.get("one")!;
  try {
    const ada = (await bots.handle(bot("Ada"))).id;
    const bob = (await bots.handle(bot("Bob"))).id;
    await talk("one", ada, "remember", {
      memories: [
        { kind: "about_user", text: "Their name is Max." },
        { kind: "rule", text: "Ask before any email." },
        {
          day: "2025-11-03",
          id: null,
          kind: "log",
          text: "Bought the 2-day pass.",
        },
      ],
    });
    const { system } = await talk("one", ada);
    assert.match(system, /"2025-11-03".*Bought the 2-day pass\./);
    assert.match(system, /Ask before any email\./);
    const { system: other } = await talk("one", bob);
    assert.match(other, /Their name is Max\./);
    assert.doesNotMatch(other, /Ask before any email|2-day pass/);

    const found = await talk("one", ada, "search_memory", {
      words: "2025-11 pass",
    });
    assert.match(found.result, /Bought the 2-day pass\./);
    assert.doesNotMatch(found.result, /email/);

    // Another bot puts right what they share, and it is then that bot's.
    await talk("one", bob, "remember", {
      memories: [
        {
          kind: "about_user",
          replaces: idOf(other, "Their name is Max"),
          text: "Their name is Maxine.",
        },
      ],
    });
    const next = await talk("one", ada, "forget", {
      ids: [idOf(system, "Ask before any email")],
    });
    // Told once in the conversation too, which said otherwise.
    assert.match(next.read, /Now: Their name is Maxine\./);
    const { read, system: after } = await talk("one", ada);
    assert.doesNotMatch(read, /Maxine/);
    assert.match(after, /Their name is Maxine\./);
    assert.doesNotMatch(after, /name is Max\.|Ask before any email/);

    await bots.handle({ botId: bob, type: "bot.delete" });
    assert.doesNotMatch((await talk("one", ada)).system, /Maxine/);
  } finally {
    await stop();
  }
});

test("what is remembered on one server and forgotten on another stays so once they meet", async () => {
  const { all, link, stop, talk } = await servers(["one", "two"]);
  const [one, two] = [all.get("one")!, all.get("two")!];
  const about = (text: string) => ({
    memories: [{ kind: "about_user", text }],
  });
  try {
    link.on = false;
    const ada = (await one.bots.handle(bot("Ada"))).id;
    const bob = (await two.bots.handle(bot("Bob"))).id;
    await talk("one", ada, "remember", about("They live in Montreal."));
    link.on = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    const { system } = await talk("two", bob);
    link.on = false;
    await talk("one", ada, "remember", about("They are out on Fridays."));
    await talk("two", bob, "forget", {
      ids: [idOf(system, "They live in Montreal")],
    });
    link.on = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    await new Promise((wait) => setTimeout(wait, 100));
    for (const [at, botId] of [
      ["one", ada],
      ["two", bob],
    ] as const) {
      const { read, system: now } = await talk(at, botId);
      // Told in its conversation what another bot saved, however late it came.
      assert.equal(/Now: They are out on Fridays/.test(read), botId === bob);
      assert.match(now, /out on Fridays/);
      assert.doesNotMatch(now, /Montreal/);
    }

    // What a bot saves goes with it, though the server deleting it has yet
    // to hear of it.
    link.on = false;
    await talk("one", ada, "remember", about("They are vegetarian."));
    await two.bots.handle({ botId: ada, type: "bot.delete" });
    link.on = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    await new Promise((wait) => setTimeout(wait, 100));
    const { read, system: left } = await talk("two", bob);
    assert.doesNotMatch(read + left, /Fridays|vegetarian/);
  } finally {
    await stop();
  }
});

test("a bot brought from Grok Bot remembers what it did there", async () => {
  const { all, stop, talk } = await servers(["one"]);
  const { bots } = all.get("one")!;
  try {
    const { id } = await bots.handle({
      hue: 1,
      recipe: {
        memory: [
          { content: "Use the work card.", kind: "rule" },
          {
            content: "Booked the trip.",
            createdAt: "2026-04-05",
            kind: "log",
          },
          {
            content: "Filed the receipts.",
            createdAt: "2026-03-02T12:00:00Z",
            kind: "log",
          },
        ],
        plugins: [],
        profile: { description: "Handles expenses.", name: "Expenses" },
        routines: [],
        skills: [],
      },
      type: "bot.import",
    });
    const { system } = await talk("one", id);
    assert.match(system, /rules the user gave you[^\n]*Use the work card\./);
    assert.match(system, /"2026-03-02"[^}]*Filed the receipts\./);
    assert.match(system, /"2026-04-05"[^}]*Booked the trip\./);
    const detail = await bots.handle({ botId: id, type: "bot.get" });
    assert.equal(detail!.bot.instructions, "Handles expenses.");
    assert.deepEqual(detail!.files, []);
  } finally {
    await stop();
  }
});
