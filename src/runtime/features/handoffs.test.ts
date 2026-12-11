import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { Message } from "@wrkrsh/multibots-runtime";
import {
  bot,
  folder,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "../rig";
import { handoffs } from "./handoffs";

// Bots handing work to each other, on servers of ../rig.ts.

const tell = (at: Server, botId: string, text: string) =>
  at.bots.handle({ botId, text, type: "bot.send", uploads: [] });

// What each message says, and between whom.
const lines = (messages: Message[]) =>
  messages.map(({ from, role, text, to }) =>
    from
      ? `from ${from.name}: ${text}`
      : to
        ? `to ${to.name}: ${text}`
        : `${role}: ${text}`,
  );

test("a bot hands another work with a file, and is woken by its answer", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const one = await started(server({ asked, dir, features: [handoffs], says }));
  const { bots } = one;
  try {
    // Alone, a bot has no one to message, and is told of no one.
    const ada = await bots.handle({
      ...bot("Ada"),
      instructions: "Researches.",
    });
    await tell(one, ada.id, "Hello");
    await rested(one, ada.id, 1);
    assert.ok(!asked.some((each) => each.includes("message_bot")));

    const bob = await bots.handle({ ...bot("Bob"), instructions: "Writes." });
    const notes = join(dir, ada.id, "files", "work");
    await mkdir(notes, { recursive: true });
    await writeFile(join(notes, "notes.md"), "Sources");
    says.push({
      input: { files: ["work/notes.md"], text: "Draft it.", to: "@bob" },
      tool: "message_bot",
    });
    await tell(one, ada.id, "Have @Bob draft the launch post");
    const handed = await rested(one, ada.id, 3);
    const worked = await rested(one, bob.id, 1);

    // Both conversations show it, each with the file in that bot's folder.
    assert.deepEqual(lines(handed.messages).slice(2), [
      "user: Have @Bob draft the launch post",
      "to Bob: Draft it.",
      "bot: Done.",
    ]);
    assert.deepEqual(lines(worked.messages), [
      "from Ada: Draft it.",
      "bot: Done.",
    ]);
    const fileOf = (messages: Message[]) =>
      messages.find(({ attachments }) => attachments)!.attachments![0]!.path;
    assert.equal(fileOf(handed.messages), "work/notes.md");
    const sent = join(dir, bob.id, "files", fileOf(worked.messages));
    assert.equal((await readFile(sent)).toString(), "Sources");

    // Each is told what the other is for.
    assert.ok(asked.some((each) => each.includes("Writes.")));

    // Bob's answer wakes Ada, whose reply is to the user.
    says.push({
      input: { text: "Drafted.", to: ada.id },
      tool: "message_bot",
    });
    await tell(one, bob.id, "Go on");
    const answered = await rested(one, ada.id, 4);
    assert.deepEqual(lines(answered.messages).slice(-2), [
      "from Bob: Drafted.",
      "bot: Done.",
    ]);

    // A reply of the user's to it quotes Bob, not the user.
    await bots.handle({
      botId: ada.id,
      replyTo: answered.messages.find(({ from }) => from)!.id,
      text: "Shorter",
      type: "bot.send",
      uploads: [],
    });
    const replied = await rested(one, ada.id, 5);
    assert.equal(replied.messages.at(-2)!.replyTo!.from, "Bob");
    assert.ok(asked.at(-1)!.includes("(Replying to Bob's message:"));
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a bot that names no one bot, or no file of its own, sends nothing", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const one = await started(server({ asked, dir, features: [handoffs], says }));
  const { bots } = one;
  try {
    const ada = await bots.handle(bot("Ada"));
    const twins = [
      await bots.handle(bot("Bob")),
      await bots.handle(bot("Bob")),
    ];
    const message = (to: string, files?: string[]): Said => ({
      input: { files, text: "Hi", to },
      tool: "message_bot",
    });
    says.push(
      message("Bob"),
      message("Eve"),
      message(twins[0]!.id, ["../bot.json"]),
    );
    await tell(one, ada.id, "Tell them");
    const { messages } = await rested(one, ada.id, 1);
    assert.deepEqual(lines(messages), ["user: Tell them", "bot: Done."]);
    const last = asked.at(-1)!;
    assert.ok(last.includes(`2 bots are named Bob.`));
    assert.ok(last.includes(twins[1]!.id));
    assert.ok(last.includes("No bot is named Eve."));
    assert.ok(last.includes("../bot.json is no file of yours."));
    for (const { id } of twins)
      assert.deepEqual(
        (await bots.handle({ botId: id, type: "bot.get" }))!.messages,
        [],
      );
  } finally {
    await bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
