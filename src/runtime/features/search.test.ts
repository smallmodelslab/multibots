import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { Message } from "@wrkrsh/multibots-runtime";
import type { SearchCommands } from "../../shared/features/search";
import { bot, folder, server, started, type Server } from "../rig";
import { recentMessages, search } from "./search";

const ask = <K extends keyof SearchCommands>(
  { bots }: Server,
  name: K,
  input: SearchCommands[K]["input"],
) =>
  bots.handle({ feature: "search", input, name, type: "feature" }) as Promise<
    SearchCommands[K]["result"]
  >;

const said = (id: string, at: number, text: string): Message => ({
  at,
  id,
  role: "bot",
  text,
});

test("a search finds what any bot's chat has, then the older on request", async () => {
  const dir = await folder();
  const first = await started(server({ dir, features: [search] }));
  const { id: ada } = await first.bots.handle(bot("Ada"));
  const { id: bob } = await first.bots.handle(bot("Bob"));
  await first.bots.close();
  const write = (botId: string, messages: Message[]) =>
    writeFile(
      join(dir, botId, "messages.json"),
      JSON.stringify({ deleted: [], messages, recap: null }),
    );
  await write(ada, [
    said("old", 1, "The spare key is under the blue pot"),
    ...Array.from({ length: recentMessages + 1000 }, (_, at) =>
      said(`filler-${at}`, 10 + at, "Nothing to see"),
    ),
  ]);
  const late = 2000 + recentMessages;
  await write(bob, [
    said("menu", late, "Dinner at the **Café** Résumé tonight"),
    said(
      "link",
      late + 1,
      "See [the menu](https://example.com/cafe?day=fri) first.",
    ),
    said(
      "code",
      late + 2,
      "Set `user_id` in C#, _then_ 안녕하세요 and мой ключ",
    ),
  ]);
  await mkdir(join(dir, bob, "files", "sent"), { recursive: true });
  await writeFile(join(dir, bob, "files", "sent", "Cafe bill.pdf"), "");

  const one = await started(server({ dir, features: [search] }));
  try {
    await one.replica.scan(bob);
    // Whatever the case, accents and order, across bold text, and an address
    // is a link's and not the message's words.
    const found = await ask(one, "find", { query: "resume CAFE" });
    assert.deepEqual(
      found.messages.map(({ botId, messageId, text }) => [
        botId,
        messageId,
        text,
      ]),
      [[bob, "menu", "Dinner at the Café Résumé tonight"]],
    );
    const cafe = await ask(one, "find", { query: "cafe" });
    assert.deepEqual(
      cafe.messages.map(({ messageId }) => messageId),
      ["menu"],
    );
    assert.deepEqual(
      cafe.links.map(({ messageId, title, url }) => [messageId, title, url]),
      [["link", "the menu", "https://example.com/cafe?day=fri"]],
    );
    assert.deepEqual(
      cafe.files.map(({ botId, path }) => [botId, path]),
      [[bob, "sent/Cafe bill.pdf"]],
    );

    for (const query of ["user_id then", "c#", "안녕", "мой"])
      assert.deepEqual(
        (await ask(one, "find", { query })).messages.map(
          ({ messageId }) => messageId,
        ),
        ["code"],
        query,
      );

    // What is further back than the recent messages is found when asked for.
    const recent = await ask(one, "find", { query: "spare key" });
    assert.deepEqual(recent.messages, []);
    assert.ok(recent.reached.messages);
    const older = await ask(one, "older", {
      query: "spare key",
      reached: recent.reached,
    });
    assert.deepEqual(
      older.messages.map(({ botId, messageId }) => [botId, messageId]),
      [[ada, "old"]],
    );
    assert.equal(older.reached.messages, null);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a search ends where one computer's clock was ahead of the others'", async () => {
  const dir = await folder();
  const first = await started(server({ dir, features: [search] }));
  const { id: ada } = await first.bots.handle(bot("Ada"));
  await first.bots.close();
  await writeFile(
    join(dir, ada, "messages.json"),
    JSON.stringify({
      deleted: [],
      messages: [said("ahead", 900, "Tea at four"), said("then", 100, "Tea?")],
      recap: null,
    }),
  );
  const one = await started(server({ dir, features: [search] }));
  try {
    const { messages } = await ask(one, "find", { query: "tea" });
    assert.deepEqual(messages.map(({ messageId }) => messageId).toSorted(), [
      "ahead",
      "then",
    ]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a search finds a routine by any of what starts it, and what one bot sent another once", async () => {
  const dir = await folder();
  const first = await started(server({ dir, features: [search] }));
  const { id: ada } = await first.bots.handle(bot("Ada"));
  const { id: bob } = await first.bots.handle(bot("Bob"));
  await first.bots.close();
  const sent = { at: 1, text: "The invoices are paid" };
  const write = (botId: string, file: string, value: unknown) =>
    writeFile(join(dir, botId, file), JSON.stringify(value));
  const chat = (message: Partial<Message>) => ({
    deleted: [],
    messages: [{ ...sent, ...message }],
    recap: null,
  });
  await write(
    ada,
    "messages.json",
    chat({ id: "sent", role: "bot", to: { botId: bob, name: "Bob" } }),
  );
  await write(
    bob,
    "messages.json",
    chat({ from: { botId: ada, name: "Ada" }, id: "got", role: "user" }),
  );
  await write(ada, "routines.json", [
    {
      enabled: true,
      id: "books",
      instructions: "File it.",
      nextRunAt: null,
      schedule: { kind: "webhook" },
      title: "Keep the books",
      triggers: [
        { kind: "webhook" },
        {
          kind: "event",
          on: "mail",
          only: "someone is late to pay",
          spec: null,
          words: "Mail from the accountant",
        },
      ],
    },
  ]);
  const one = await started(server({ dir, features: [search] }));
  try {
    const { messages } = await ask(one, "find", { query: "invoices" });
    assert.deepEqual(
      messages.map(({ botId, from, messageId }) => [botId, from, messageId]),
      [[bob, "Ada", "got"]],
    );
    for (const query of ["books", "accountant", "late to pay"])
      assert.deepEqual(
        (await ask(one, "find", { query })).routines,
        [{ botId: ada, id: "books", title: "Keep the books" }],
        query,
      );
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
