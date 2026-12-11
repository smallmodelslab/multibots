import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import type { Roster } from "../../shared/features/roster";
import { folder, server, started, type Server } from "../rig";
import { roster } from "./roster";

test("bots organised on two servers apart are as each was last left", async () => {
  const dirs = [await folder(), await folder()];
  let linked = true;
  const all = new Map<string, Server>();
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[at]!,
        features: [roster],
        hostId,
        others: () =>
          new Map(linked ? [...all].filter(([id]) => id !== hostId) : []),
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const get = ({ bots }: Server) =>
    bots.handle({
      feature: "roster",
      input: null,
      name: "get",
      type: "feature",
    }) as Promise<Roster>;
  const change = ({ bots }: Server, input: Partial<Roster>) =>
    bots.handle({ feature: "roster", input, name: "change", type: "feature" });
  const work = { at: 1, createdAt: 1, name: "Work" };
  try {
    await started(one);
    await started(two);
    await change(one, {
      moved: { ada: { at: 1, section: "work" } },
      sections: { work },
    });
    assert.deepEqual((await get(two)).sections, { work });

    // Apart, one renames the section and hides a bot, and the other, later,
    // removes it and moves the bot elsewhere.
    linked = false;
    await change(one, {
      hidden: { ada: { at: 2, hidden: true } },
      sections: { work: { ...work, at: 2, name: "Office" } },
    });
    await change(two, {
      moved: { ada: { at: 3, section: null } },
      sections: { work: { ...work, at: 3, gone: true } },
    });
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    const both: Roster = {
      hidden: { ada: { at: 2, hidden: true } },
      moved: { ada: { at: 3, section: null } },
      sections: { work: { ...work, at: 3, gone: true } },
    };
    for (let tries = 0; tries < 400; tries += 1) {
      if ((await get(one)).moved.ada?.at === 3 && (await get(two)).hidden.ada)
        break;
      await new Promise((wait) => setTimeout(wait, 5));
    }
    assert.deepEqual(await get(one), both);
    assert.deepEqual(await get(two), both);
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});
