import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import { bot, folder, idle, server, started } from "./rig";

test("a request from Multiwork the user stops is answered that it stopped", async () => {
  const dir = await folder();
  const answered: string[] = [];
  let reading = () => {};
  const read = new Promise<void>((done) => (reading = done));
  const one = await started(
    server({
      dir,
      multiwork: {
        answer: async (_botId, _wakeId, _account, text) => {
          answered.push(text);
          return "mail-1";
        },
        answers: () => true,
      },
      // It reads until it is stopped.
      says: [
        (signal) => {
          reading();
          return new Promise((_, fail) =>
            signal.addEventListener("abort", () => fail(signal.reason)),
          );
        },
      ],
    }),
  );
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await one.bots.wakeFromMultiwork(botId, "w1", "ada@example.com", "Hi");
    await read;
    await one.bots.handle({ botId, type: "bot.stop" });
    await idle(one);
    for (let tries = 0; !answered.length && tries < 200; tries += 1)
      await new Promise((wait) => setTimeout(wait, 10));
    assert.deepEqual(answered, ["You stopped me before I answered this."]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
