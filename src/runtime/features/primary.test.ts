import { jsonSchema, tool } from "ai";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import type { Message, Plugin } from "@wrkrsh/multibots-runtime";
import type {
  PrimaryCommands,
  SuggestedRoutine,
} from "../../shared/features/primary";
import {
  bot,
  folder,
  idle,
  noPlugins,
  rested,
  server,
  started,
  type Said,
} from "../rig";

// The user's primary bot, on a server of ../rig.ts.

const hour = 3_600_000;
// A Thursday's morning in the rig's time zone.
const morning = Date.UTC(2026, 11, 10, 9, 30);

test("the primary bot hands work on, and checks in only to offer", async (t) => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const gmail: Plugin = {
    logo: null,
    name: "Gmail",
    slug: "gmail",
    status: "connected",
  };
  const runner = "COMPOSIO_MULTI_EXECUTE_TOOL";
  // What went out to an app.
  const sent: string[] = [];
  const no = () => Promise.reject(new Error("Not through a draft."));
  const plugins = {
    ...noPlugins,
    apps: async () => [gmail],
    forBots: async () => ({
      about: "",
      tools: {
        [runner]: tool({
          execute: async (): Promise<unknown> => no(),
          inputSchema: jsonSchema({ type: "object" }),
        }),
      },
    }),
    ready: () => true,
    run: async (name: string) => {
      sent.push(name);
      return {};
    },
  };
  const email: Said = {
    input: {
      tools: [
        {
          arguments: {
            body: "See you at 3.",
            recipient_email: "ada@example.com",
            subject: "Today",
          },
          tool_slug: "GMAIL_SEND_EMAIL",
        },
      ],
    },
    tool: runner,
  };
  const one = await started(server({ asked, dir, plugins, says }));
  const { bots } = one;
  let now = morning;
  t.mock.method(Date, "now", () => now);
  const command = <K extends keyof PrimaryCommands>(name: K, botId?: string) =>
    bots.handle({ botId, feature: "primary", name, type: "feature" });
  const detail = async (botId: string) =>
    (await bots.handle({ botId, type: "bot.get" }))!;
  const send = (botId: string, text: string) =>
    bots.handle({ botId, text, type: "bot.send", uploads: [] });
  const decide = (botId: string, message: Message, choice: string) =>
    bots.handle({
      botId,
      cardId: message.cards![0]!.id,
      choice,
      messageId: message.id,
      type: "card.decide",
    });
  // Looks at what is due `hours` later, and settles once the model answered
  // `times` and the bot rests.
  const later = async (botId: string, hours: number, times: number) => {
    now += hours * hour;
    const before = asked.length;
    bots.tick();
    await idle(one);
    assert.equal(asked.length, before + times);
    return detail(botId);
  };
  // The tools the model was given the last time, by name.
  const given = () =>
    (JSON.parse(asked.at(-1)!) as [unknown, { name: string }[] | undefined])[1]
      ?.map(({ name }) => name)
      .toSorted() ?? [];
  try {
    const ada = await bots.handle(bot("Ada"));
    const bob = await bots.handle({
      ...bot("Bob"),
      instructions: "Books travel.",
    });
    assert.equal(await command("get"), null);

    // Picked with nothing said yet, it greets the user.
    says.push("Hi, I'm Ada.");
    await command("pick", ada.id);
    await rested(one, ada.id, 1);
    assert.equal(await command("get"), ada.id);
    // Multibots Cloud wakes for its first check-in.
    await idle(one);
    assert.equal(await bots.next(now), morning + 4 * hour);

    // It knows how Bob is doing, and may hand them work. Bob can't suggest.
    says.push(
      {
        input: { text: "Book a train to Ottawa.", to: "Bob" },
        tool: "message_bot",
      },
      "Bob has it.",
      "Booked.",
    );
    await send(ada.id, "Get me to Ottawa");
    await rested(one, ada.id, 2);
    assert.ok(asked.some((each) => each.includes("How they are doing")));
    const [passed] = (await rested(one, bob.id, 1)).messages;
    assert.deepEqual(
      [passed!.text, passed!.from],
      ["Book a train to Ottawa.", { botId: ada.id, name: "Ada" }],
    );
    says.push(
      {
        input: { memories: [{ kind: "about_user", text: "Lives in Ottawa." }] },
        tool: "remember",
      },
      "Noted.",
    );
    await send(bob.id, "I live in Ottawa now");
    await rested(one, bob.id, 2);
    assert.ok(!given().includes("suggest_routine"));
    assert.ok(given().includes("shell"));

    // A check-in that finds nothing says nothing, has only tools that change
    // nothing, and leaves nothing in what the model reads next, which then
    // says again what was new in it.
    const news = "The user told another of their bots about themselves";
    const quiet = await detail(ada.id);
    says.push("");
    const after = await later(ada.id, 4, 1);
    assert.deepEqual(after.messages, quiet.messages);
    assert.deepEqual(given(), [runner, "search_memory", "suggest_routine"]);
    assert.ok(asked.at(-1)!.includes("Check in:"));
    assert.ok(asked.at(-1)!.includes(news));
    says.push("Fine.");
    await send(ada.id, "How are you?");
    await rested(one, ada.id, 3);
    assert.ok(!asked.at(-1)!.includes("Check in:"));
    assert.ok(asked.at(-1)!.includes(news));

    // Nor does one the user stops.
    now += 4 * hour;
    const stopped = new Promise<void>((done) =>
      says.push((signal) => {
        done();
        return new Promise((_, fail) =>
          signal.addEventListener("abort", () => fail(signal.reason)),
        );
      }),
    );
    bots.tick();
    await stopped;
    assert.ok(asked.at(-1)!.includes("Check in:"));
    await bots.handle({ botId: ada.id, type: "bot.stop" });
    says.push("Still fine.");
    await send(ada.id, "And now?");
    await rested(one, ada.id, 4);
    assert.ok(!asked.at(-1)!.includes("Check in:"));

    // Not before its next, nor at night.
    await later(ada.id, 1, 0);

    // What it thinks of is a card, and a routine only once the user adds it.
    says.push({
      input: {
        instructions: "Say what is on today.",
        title: "Morning brief",
        triggers: [
          { days: ["monday", "thursday"], kind: "weekly", time: "08:00" },
          { kind: "webhook" },
        ],
      },
      tool: "suggest_routine",
    });
    says.push("");
    const suggested = await later(ada.id, 16, 2);
    const card = suggested.messages.at(-1)!;
    assert.equal(
      (card.cards![0]!.data as SuggestedRoutine).title,
      "Morning brief",
    );
    assert.deepEqual(suggested.routines, []);
    assert.equal(suggested.bot.waiting, 1);
    says.push("");
    await decide(ada.id, card, "add");
    await idle(one);
    const added = await detail(ada.id);
    assert.deepEqual(
      added.routines.map(({ enabled, title, triggers }) => [
        enabled,
        title,
        triggers?.map(({ kind }) => kind),
      ]),
      [[true, "Morning brief", ["schedule", "webhook"]]],
    );
    assert.ok(asked.at(-1)!.includes("how to have its webhook called"));
    await bots.handle({
      botId: ada.id,
      enabled: false,
      routineId: added.routines[0]!.id,
      type: "routine.enable",
    });
    assert.equal(added.bot.waiting, undefined);

    // With drafts off, what the user asks for goes out at once once its
    // review allows it; what a check-in writes still waits for them.
    await bots.handle({
      botId: ada.id,
      feature: "drafts",
      input: { off: true },
      name: "setOff",
      type: "feature",
    });
    says.push(email, JSON.stringify({ verdict: "allow" }), "Sent.");
    await send(ada.id, "Email Ada");
    await rested(one, ada.id, 6);
    assert.deepEqual(sent, ["GMAIL_SEND_EMAIL"]);
    says.push(email, "");
    const drafted = await later(ada.id, 4, 2);
    assert.equal(sent.length, 1);
    assert.equal(drafted.messages.at(-1)!.cards![0]!.kind, "outgoing");
    await decide(ada.id, drafted.messages.at(-1)!, "discard");

    // An app that signed the user out is told once, and settled once back.
    gmail.status = "needsReconnecting";
    says.push("", "");
    // Past the night, which no check-in is in.
    await later(ada.id, 13, 0);
    const told = await later(ada.id, 12, 1);
    assert.match(told.messages.at(-1)!.text, /^Gmail signed you out\./);
    const again = await later(ada.id, 4, 1);
    assert.equal(again.messages.length, told.messages.length);
    await decide(ada.id, told.messages.at(-1)!, "reconnect");
    assert.equal((await detail(ada.id)).bot.waiting, 1);
    gmail.status = "connected";
    await decide(ada.id, told.messages.at(-1)!, "reconnect");
    assert.equal(
      (await detail(ada.id)).messages.at(-1)!.text,
      "Gmail is connected again.",
    );

    // Replaced, it checks in no more, and what it told of an app is Bob's to.
    gmail.status = "needsReconnecting";
    says.push("");
    assert.equal((await later(ada.id, 14, 1)).bot.waiting, 1);
    await command("pick", bob.id);
    assert.equal(await command("get"), bob.id);
    says.push("");
    assert.equal((await later(bob.id, 4, 1)).bot.waiting, 1);
    assert.ok(asked.at(-1)!.includes("You are Bob"));
    assert.equal((await detail(ada.id)).bot.waiting, undefined);
    await bots.handle({ botId: bob.id, type: "bot.delete" });
    assert.equal(await command("get"), null);
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
