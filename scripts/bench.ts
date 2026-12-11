// Times what every bot pays for, on a server of src/runtime/rig.ts whose
// model answers at once: a run, the list of bots, a bot's conversation and a
// server's start. Run it before and after a change that touches them:
//   bun scripts/bench.ts
import { rm } from "node:fs/promises";

import { bot, folder, rested, server, started } from "../src/runtime/rig";

const stats = (times: number[]) => {
  const sorted = times.toSorted((a, b) => a - b);
  const at = (part: number) => sorted[Math.floor((sorted.length - 1) * part)]!;
  return `median ${at(0.5).toFixed(3)} ms, p95 ${at(0.95).toFixed(3)} ms`;
};
const timed = async (times: number, each: (n: number) => Promise<unknown>) => {
  const took: number[] = [];
  for (let n = 0; n < times; n += 1) {
    const began = performance.now();
    await each(n);
    took.push(performance.now() - began);
  }
  return stats(took);
};

const dir = await folder();
try {
  const one = await started(server({ dir }));
  const { bots } = one;
  // Fifty bots, the first with a long conversation.
  const ids: string[] = [];
  for (let n = 0; n < 50; n += 1)
    ids.push((await bots.handle(bot(`Bot ${n}`))).id);
  const run = async (botId: string, n: number) => {
    await bots.handle({
      botId,
      text: `Message ${n}`,
      type: "bot.send",
      uploads: [],
    });
    await rested(one, botId, n + 1);
  };
  for (let n = 0; n < 20; n += 1) await run(ids[0]!, n);
  console.log(
    `a run, send to reply: ${await timed(300, (n) => run(ids[0]!, n + 20))}`,
  );
  for (const id of ids.slice(1))
    for (let n = 0; n < 3; n += 1) await run(id, n);
  console.log(
    `bots.list, 50 bots: ${await timed(2000, () => bots.handle({ type: "bots.list" }))}`,
  );
  console.log(
    `bot.get, 640 messages: ${await timed(500, () => bots.handle({ botId: ids[0]!, type: "bot.get" }))}`,
  );
  await bots.close();
  console.log(
    `a server's start, 50 bots: ${await timed(30, async () => {
      const again = await started(server({ dir }));
      await again.bots.close();
    })}`,
  );
} finally {
  await rm(dir, { force: true, recursive: true });
}
