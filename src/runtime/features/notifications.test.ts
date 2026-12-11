import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import type { Bot } from "@wrkrsh/multibots-runtime";
import {
  seenOf,
  type NotificationsCommands,
} from "../../shared/features/notifications";
import { bot, folder, rested, server, started, type Server } from "../rig";

// Apart, one server has the bot turn its notifications off while the other
// is told how far the user has seen it: together, both keep both.
test("a bot turns its notifications off, and servers keep it with what was seen", async () => {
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
        hostId,
        others: others(hostId),
        says: [
          { input: { on: false }, tool: "set_notifications" },
          // Its review (./approvals.ts).
          JSON.stringify({ verdict: "allow" }),
          "Off.",
        ],
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const ask = <K extends keyof NotificationsCommands>(
    at: Server,
    name: K,
    input: NotificationsCommands[K]["input"],
  ) =>
    at.bots.handle({
      feature: "notifications",
      input,
      name,
      type: "feature",
    }) as Promise<NotificationsCommands[K]["result"]>;
  try {
    await started(one);
    await started(two);
    const { id } = (await one.bots.handle(bot("Ada"))) as Bot;
    linked = false;
    await one.bots.handle({
      botId: id,
      text: "Stop notifying me",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, id, 1);
    const seen = { [id]: { at: 1, id: "a message" } };
    await ask(two, "see", seen);
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    const both = async () =>
      Promise.all([ask(one, "get", null), ask(two, "get", null)]);
    for (let tries = 0; tries < 400; tries += 1) {
      const kept = await both();
      if (kept.every((each) => each[id]?.seen && each[id].on === false)) break;
      await new Promise((wait) => setTimeout(wait, 5));
    }
    for (const kept of await both()) {
      assert.equal(kept[id]?.on, false);
      assert.deepEqual(seenOf(kept), seen);
    }
  } finally {
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});
