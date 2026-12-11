import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import type { Repls, ReplResult } from "../computer";
import { bot, folder, rested, server, started, type Said } from "../rig";
import { Turns } from "../turns";
import { takeover } from "./takeover";

// A server with a screen whose code says what it was asked to run, and goes
// on until it is stopped when that is "long".
const screen = () => {
  const turns = new Turns();
  const ran: string[] = [];
  let began = () => {};
  const beginning = new Promise<void>((done) => (began = done));
  const run = (code: string, signal: AbortSignal) =>
    new Promise<ReplResult>((done, fail) => {
      ran.push(code);
      if (code !== "long")
        return done({
          content: [{ text: `ran ${code}`, type: "text" }],
          isError: false,
        });
      signal.addEventListener("abort", () => fail(new Error("ended")));
      began();
    });
  return {
    beginning,
    computer: {
      edits: () => false,
      others: () => [],
      reads: () => false,
      regions: () => false,
      repls: (onWait?: (waiting: boolean) => void) => {
        const turn = turns.forRun(onWait);
        return {
          close: () => {},
          run: (
            _computer: null,
            code: string,
            _ms: number,
            signal?: AbortSignal,
          ) =>
            turn(
              (mine) => run(code, mine),
              (text): ReplResult => ({
                content: [{ text, type: "text" }],
                isError: false,
              }),
              { signal },
            ),
        } as unknown as Repls;
      },
      screen: () => "ready" as const,
      take: (session: string) => turns.take(session),
      turn: turns.forRun.bind(turns),
    },
    ran,
    turns,
  };
};

const code = (text: string): Said => ({
  input: { code: text },
  tool: "computer",
});

test("a bot stops while the user has the screen, and looks again once they are done", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const { beginning, computer, ran, turns } = screen();
  const one = await started(
    server({
      asked,
      computer,
      dir,
      features: [takeover],
      says: [code("look"), code("long"), code("look again"), "All done."],
    }),
  );
  const { id: botId } = await one.bots.handle(bot("Ada"));
  await one.bots.handle({ botId, text: "Go", type: "bot.send", uploads: [] });
  await beginning;
  // The window's command, to this server by its id.
  await one.bots.handle({
    feature: "takeover",
    hostId: "one",
    input: { session: "view" },
    name: "take",
    type: "feature",
  });
  while (
    !(await one.bots.handle({ type: "bots.list" }))[0]!.working?.startsWith(
      "Waiting",
    )
  )
    await new Promise((done) => setTimeout(done, 5));
  assert.equal(asked.length, 2);
  turns.give("view");
  await rested(one, botId, 1);
  assert.deepEqual(ran, ["look", "long", "look again"]);
  assert.match(asked[2]!, /stopped partway/);
  await one.bots.close();
  await rm(dir, { force: true, recursive: true });
});

test("code written before the user took the screen isn't run after", async () => {
  const { ran, computer, turns } = screen();
  const repls = computer.repls();
  await repls.run(null, "look", 1000);
  turns.take("view");
  // Two a model asked for at once.
  const clicking = Promise.all([
    repls.run(null, "click", 1000),
    repls.run(null, "type", 1000),
  ]);
  // Lost and come back to, in another view.
  turns.lose("view");
  turns.take("again");
  turns.give("again");
  for (const result of await clicking)
    assert.match(JSON.stringify(result), /was not run/);
  await repls.run(null, "look again", 1000);
  assert.deepEqual(ran, ["look", "look again"]);
});

test("a bot asks for a step, and goes on once the user did it", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const { computer } = screen();
  const one = await started(
    server({
      asked,
      computer,
      dir,
      features: [takeover],
      says: [
        { input: { step: "Sign in to Figma" }, tool: "ask_takeover" },
        "Please sign in.",
        "Thanks, signed in.",
      ],
    }),
  );
  const { id: botId } = await one.bots.handle(bot("Ada"));
  await one.bots.handle({ botId, text: "Go", type: "bot.send", uploads: [] });
  const { messages } = await rested(one, botId, 2);
  const { cards, id: messageId } = messages.find(({ cards }) => cards)!;
  assert.deepEqual(cards![0]!.data, {
    computer: "one",
    hostId: "one",
    step: "Sign in to Figma",
  });
  await one.bots.handle({
    botId,
    cardId: cards![0]!.id,
    choice: "done",
    messageId,
    type: "card.decide",
  });
  const after = await rested(one, botId, 3);
  assert.equal(after.messages.at(-1)!.text, "Thanks, signed in.");
  assert.match(asked.at(-1)!, /The user did what you asked on one/);
  await one.bots.close();
  await rm(dir, { force: true, recursive: true });
});
