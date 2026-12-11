import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { Attachment, Message } from "@wrkrsh/multibots-runtime";
import { partSize } from "../../shared/features/library";
import { library } from "./library";
import { bot, folder, rested, server, started, type Said } from "../rig";

test("a file sent in parts reaches the bot, and one it made the user, on every server", async () => {
  const dirs = [await folder(), await folder()];
  const asked: string[] = [];
  const says: Said[] = [];
  const two = server({ dir: dirs[1]!, features: [library], hostId: "two" });
  const one = server({
    asked,
    dir: dirs[0]!,
    features: [library],
    others: () => new Map([["two", two]]),
    says,
  });
  const ask = (botId: string, name: string, input: unknown) =>
    one.bots.handle({
      botId,
      feature: "library",
      input,
      name,
      type: "feature",
    });
  try {
    await started(two);
    await started(one);
    const { id } = await one.bots.handle(bot("Ada"));
    const sent = Buffer.alloc(partSize + 1000, "take these figures ");
    const upload = async (from: number) =>
      (await ask(id, "upload", {
        at: from,
        data: sent.subarray(from, from + partSize).toString("base64"),
        id: "a",
        name: "../figures.txt",
        size: sent.length,
        type: "",
      })) as Attachment | null;
    assert.equal(await upload(0), null);
    const file = (await upload(partSize))!;
    assert.deepEqual(file, {
      name: "figures.txt",
      path: "attachments/figures.txt",
      size: sent.length,
      type: "text/plain",
    });

    const root = join(dirs[0]!, id, "files");
    await mkdir(join(root, "reports"), { recursive: true });
    await writeFile(join(root, "reports", "march.csv"), "month,total\nMarch,3");
    says.push(
      { input: { paths: ["../bot.json"] }, tool: "send_files" },
      { input: { paths: ["reports/march.csv"] }, tool: "send_files" },
    );
    const message = (await ask(id, "send", {
      files: [file],
      text: "Add these up",
    })) as Message;
    assert.deepEqual(message.attachments, [file]);
    const { messages } = await rested(one, id, 2);
    assert.ok(asked[0]!.includes("attachments/figures.txt"));
    assert.ok(asked[1]!.includes("outside the bot's folder"));
    assert.deepEqual(
      messages.flatMap(({ files = [] }) => files),
      [
        {
          name: "march.csv",
          path: "reports/march.csv",
          size: 19,
          type: "text/csv",
        },
      ],
    );
    const there = join(dirs[1]!, id, "files");
    assert.ok((await readFile(join(there, file.path))).equals(sent));
    assert.equal(
      String(await readFile(join(there, "reports/march.csv"))),
      "month,total\nMarch,3",
    );
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});
