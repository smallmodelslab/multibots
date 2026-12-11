import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { Bot, Card } from "@wrkrsh/multibots-runtime";
import type {
  NewbotsCommands,
  SuggestedBot,
} from "../../shared/features/newbots";
import { defineFeature } from "../features";
import {
  bot,
  folder,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "../rig";
import { newbots } from "./newbots";
import { triggers } from "./triggers";

const scout = {
  color: "purple",
  glasses: "round",
  hat: "cap",
  job: "Watch the Mars launch schedule and tell the user when it moves.",
  name: "Scout",
};

test("a bot the user adds from a card starts on its job, and the one that suggested it is told", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [
    { input: scout, tool: "suggest_bot" },
    "Shall I hand that to a bot of its own?",
  ];
  const one = await started(server({ asked, dir, says }));
  const { bots } = one;
  const list = () => bots.handle({ type: "bots.list" });
  try {
    const { id: botId } = await bots.handle(bot("Ada"));
    const ask = (text: string) =>
      bots.handle({ botId, text, type: "bot.send", uploads: [] });
    const decide = (messageId: string, cardId: string, choice: string) =>
      bots.handle({ botId, cardId, choice, messageId, type: "card.decide" });
    await ask("Watch the launch schedule for me");
    const shown = await rested(one, botId, 2);
    const message = shown.messages.find(({ cards }) => cards)!;
    const card = message.cards![0] as Card<SuggestedBot>;
    assert.deepEqual(card.data, {
      accessories: { glasses: "round", hat: "cap" },
      hue: 265,
      job: scout.job,
      name: "Scout",
    });
    // Nothing is made until the user adds it.
    assert.equal((await list()).length, 1);

    await decide(message.id, card.id, "add");
    const made = (await list()).find(({ name }) => name === "Scout")!;
    assert.deepEqual(
      [made.instructions, made.hue, made.accessories],
      [scout.job, 265, { glasses: "round", hat: "cap" }],
    );
    const [hello, answer] = (await rested(one, made.id, 1)).messages;
    assert.deepEqual(
      [hello!.role, hello!.from, answer!.role],
      ["user", { botId, name: "Ada" }, "bot"],
    );
    await rested(one, botId, 3);
    const told = (words: string) => asked.some((each) => each.includes(words));
    assert.ok(told(`The user's instructions for you:\\n${scout.job}`));
    assert.ok(told("The user added Scout, the bot you suggested."));

    // Asked again for a card whose outcome wasn't kept, it makes no other.
    const { decide: again } = newbots.cards!.newBot!;
    await again!(
      card as never,
      { choice: "add", input: undefined },
      {
        botId,
        host: bots["features"].host("newbots"),
      },
    );
    assert.equal((await list()).length, 2);
    assert.equal((await rested(one, made.id, 1)).messages.length, 2);

    // One suggested by the name of a bot there is fails, and one dismissed
    // makes none.
    says.push(
      { input: { job: "Same again.", name: "scout" }, tool: "suggest_bot" },
      { input: { job: "Post about it.", name: "Echo" }, tool: "suggest_bot" },
    );
    await ask("And a bot to post about it");
    const second = (await rested(one, botId, 5)).messages.findLast(
      ({ cards }) => cards,
    )!;
    const echo = second.cards![0] as Card<SuggestedBot>;
    assert.equal(echo.data.name, "Echo");
    assert.ok(told("The user already has a bot named Scout"));
    await decide(second.id, echo.id, "dismiss");
    assert.equal((await list()).length, 2);
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a bot made with a first message starts on it whichever server its id picks, one that takes no such message too", async () => {
  const dirs = [await folder(), await folder()];
  const all = new Map<string, Server>();
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[at]!,
        hostId,
        others: () => new Map([...all].filter(([id]) => id !== hostId)),
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  try {
    await started(one);
    await started(two);
    const { id: from } = await one.bots.handle(bot("Ada"));
    const { handle } = two.bots;
    two.bots.handle = () => Promise.reject(new Error("Update Multibots."));
    const { create } = one.bots["features"].host("newbots").bots;
    const picked = new Set<string>();
    while (picked.size < 2) {
      const { id } = await create({
        ...bot("Scout"),
        hello: { from, text: "Welcome!" },
      });
      const made = await rested(one, id, 1);
      assert.deepEqual(
        made.messages.map(({ role, text }) => [role, text]),
        [
          ["user", "Welcome!"],
          ["bot", "Done."],
        ],
      );
      const there = await handle.call(two.bots, { botId: id, type: "bot.get" });
      assert.deepEqual((there as typeof made).messages, made.messages);
      picked.add(one.bots.writer(id));
    }
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("a copy of a bot has its look, instructions and routines, paused, and not its conversation", async () => {
  const dir = await folder();
  const weekly = { days: ["monday"], kind: "weekly", time: "09:00" };
  const set = (title: string, starts: unknown[], enabled?: boolean): Said => ({
    input: { enabled, instructions: `Do ${title}.`, title, triggers: starts },
    tool: "set_routine",
  });
  // A feature with a bot's settings, and what came of its conversation.
  const tone = defineFeature<{ set: { input: string; result: null } }>({
    commands: {
      set: async (input, { botId, host }) => {
        const kept = host.bot(botId!);
        await kept.write("tone.json", input);
        await kept.write("tone/heard.json", input);
        return null;
      },
    },
    copied: ["tone.json"],
    name: "tone",
  });
  const one = await started(
    server({
      dir,
      features: [newbots, tone, triggers],
      says: [
        set("the report", [weekly]),
        set("the digest", [weekly], false),
        set("the alert", [weekly, { kind: "webhook", only: "an outage" }]),
      ],
    }),
  );
  const { bots } = one;
  const duplicate = (botId: string) =>
    bots.handle({
      botId,
      feature: "newbots",
      name: "duplicate",
      type: "feature",
    }) as Promise<NewbotsCommands["duplicate"]["result"]>;
  const profile = ({ accessories, hue, instructions, voice }: Bot) => ({
    accessories,
    hue,
    instructions,
    voice,
  });
  try {
    const { id: botId } = await bots.handle({
      ...bot("Ada"),
      instructions: "Report on sales.",
    });
    await bots.handle({
      botId,
      text: "Set up",
      type: "bot.send",
      uploads: [{ data: "SGk=", name: "sales.txt", type: "text/plain" }],
    });
    const ada = await rested(one, botId, 1);
    await bots.handle({
      botId,
      feature: "tone",
      input: "dry",
      name: "set",
      type: "feature",
    });
    const { bot: copy, paused } = await duplicate(botId);
    assert.equal(copy.name, "Ada copy");
    assert.deepEqual(profile(copy), profile(ada.bot));
    const made = (await bots.handle({ botId: copy.id, type: "bot.get" }))!;
    assert.deepEqual([made.messages, made.files], [[], []]);
    assert.deepEqual(
      made.routines.map(({ enabled, title }) => [title, enabled]),
      [
        ["the report", false],
        ["the digest", false],
        ["the alert", false],
      ],
    );
    const [report, , alert] = made.routines;
    assert.deepEqual(
      alert!.triggers?.map(({ kind }) => kind),
      ["schedule", "webhook"],
    );
    assert.deepEqual(paused, [report!.id, alert!.id]);
    // Its webhook is its own.
    const url = Object.values(made.webhooks)[0]!.url;
    assert.notEqual(url, Object.values(ada.webhooks)[0]!.url);
    const kept = (path: string) =>
      readFile(join(dir, copy.id, path), "utf8").catch(() => null);
    assert.equal(await kept("tone.json"), '"dry"');
    assert.equal(await kept("tone/heard.json"), null);

    assert.equal((await duplicate(copy.id)).bot.name, "Ada copy 2");

    // All of it is there when the server starts again.
    await bots.close();
    const again = await started(
      server({ dir, features: [newbots, tone, triggers] }),
    );
    try {
      const after = await again.bots.handle({
        botId: copy.id,
        type: "bot.get",
      });
      assert.deepEqual(after!.routines, made.routines);
      assert.equal(after!.webhooks[alert!.id]!.url, url);
    } finally {
      await again.bots.close();
    }
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
