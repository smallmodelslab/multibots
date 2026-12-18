import { jsonSchema, tool } from "ai";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import type { Card } from "@wrkrsh/multibots-runtime";
import type { DraftCard, DraftEdit } from "../shared/features/drafts";
import { draftsFeature } from "./features/drafts";
import { MaybeSent } from "./plugins";
import {
  bot,
  folder,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "./rig";

// The messages bots write (./features/drafts.ts), on servers of ./rig.ts
// with apps that keep what they are asked.

type Args = Record<string, unknown>;
type Call = { tool_slug: string; arguments: Args };

const apps = (answers: { [tool: string]: () => unknown } = {}) => {
  // What went to an app past the drafts, what they sent, and its files.
  const raw: Call[] = [];
  const ran: [tool: string, args: Args][] = [];
  const held: string[] = [];
  return {
    held,
    plugins: {
      forBots: async () => ({
        about: "",
        tools: {
          COMPOSIO_MULTI_EXECUTE_TOOL: tool({
            description: "Runs tools.",
            execute: async (input) => {
              const { tools } = input as { tools: Call[] };
              if (tools.some(({ tool_slug }) => tool_slug === "BREAKS"))
                throw new Error("Timed out.");
              raw.push(...tools);
              return {
                data: {
                  results: tools.map(({ tool_slug }, index) => ({
                    index,
                    response: { data: `${tool_slug} ran`, successful: true },
                    tool_slug,
                  })),
                },
                successful: true,
              };
            },
            inputSchema: jsonSchema({ type: "object" }),
          }),
        },
      }),
      ready: () => true,
      run: async (name: string, args: Args) => {
        ran.push([name, args]);
        return (answers[name]?.() ?? {}) as Args;
      },
      upload: async ({ data, name }: { data: Buffer; name: string }) => {
        held.push(`${name}: ${data.toString()}`);
        return { mimetype: "text/plain", name, s3key: `key-${name}` };
      },
    },
    ran,
    raw,
  };
};

const calls = (...tools: Call[]): Said => ({
  input: { tools },
  tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
});
const email = (args: Args = {}): Call => ({
  arguments: {
    attachment: "report.txt",
    body: "The report is attached.",
    recipient_email: "ada@example.com",
    subject: "Report",
    ...args,
  },
  tool_slug: "GMAIL_SEND_EMAIL",
});

const begin = async (
  made: ReturnType<typeof apps>,
  says: Said[],
  asked: string[] = [],
) => {
  const dir = await folder();
  const one = await started(
    server({
      asked,
      dir,
      features: [draftsFeature],
      plugins: made.plugins as never,
      says,
    }),
  );
  const { id: botId } = await one.bots.handle(bot("Ada"));
  const put = async (path: string, text: string) => {
    const at = join(dir, botId, "files", path);
    await mkdir(dirname(at), { recursive: true });
    await writeFile(at, text);
  };
  await put("report.txt", "One");
  return {
    botId,
    cards: () => cardsOf(one, botId),
    decide: async (
      card: Card<DraftCard>,
      choice: string,
      edit?: Partial<DraftEdit>,
    ) => {
      const { messages } = (await one.bots.handle({ botId, type: "bot.get" }))!;
      await one.bots.handle({
        botId,
        cardId: card.id,
        choice,
        input: edit,
        messageId: messages.find(({ cards }) =>
          cards?.some(({ id }) => id === card.id),
        )!.id,
        type: "card.decide",
      });
      return (await cardsOf(one, botId)).find(({ id }) => id === card.id)!;
    },
    dir,
    end: async () => {
      await one.bots.close();
      await rm(dir, { force: true, recursive: true });
    },
    one,
    put,
    says,
    // Has the bot run, asked by the user or by another bot, until it rests
    // with that many messages of its own.
    run: async (replies: number, from?: string) => {
      await one.bots.handle({
        botId,
        text: "Go",
        type: "bot.send",
        uploads: [],
        ...(from ? { from } : {}),
      });
      return rested(one, botId, replies);
    },
  };
};
const cardsOf = async ({ bots }: Server, botId: string) =>
  (await bots.handle({ botId, type: "bot.get" }))!.messages.flatMap(
    ({ cards }) => (cards ?? []) as Card<DraftCard>[],
  );

test("what a bot sends waits as a draft, and goes out as the user leaves it", async () => {
  const made = apps({
    SLACK_RETRIEVE_CONVERSATION_INFORMATION: () => ({
      channel: { name: "general" },
    }),
  });
  const asked: string[] = [];
  const at = await begin(
    made,
    [
      calls(
        email(),
        { arguments: { query: "x" }, tool_slug: "GMAIL_FETCH_EMAILS" },
        {
          arguments: { channel: "C0123456789", markdown_text: "Hello" },
          tool_slug: "SLACK_SEND_MESSAGE",
        },
        {
          arguments: { body: "<b>Hi</b>", is_html: true, to: "a@example.com" },
          tool_slug: "GMAIL_SEND_EMAIL",
        },
      ),
    ],
    asked,
  );
  try {
    await at.run(3);
    // Only what sends nothing ran, and the bot hears of each in its place.
    assert.deepEqual(
      made.raw.map(({ tool_slug }) => tool_slug),
      ["GMAIL_FETCH_EMAILS"],
    );
    const heard = asked.at(-1)!;
    assert.match(heard, /GMAIL_SEND_EMAIL.*Not sent.*GMAIL_FETCH_EMAILS ran/s);
    assert.match(heard, /write it as plain text, not HTML/);

    const [mail, chat] = await at.cards();
    assert.deepEqual(
      [mail!.data.app, mail!.data.to, mail!.data.files[0]!.path, mail!.state],
      ["Gmail", ["ada@example.com"], "report.txt", "waiting"],
    );
    assert.deepEqual([chat!.data.app, chat!.data.to], ["Slack", ["#general"]]);

    const sent = await at.decide(mail!, "send", {
      added: [
        {
          data: Buffer.from("Two").toString("base64"),
          name: "b.txt",
          type: "",
        },
      ],
      bcc: [],
      body: "Here it is.",
      cc: ["bo@example.com"],
      files: ["report.txt"],
      subject: "Report",
      to: ["ada@example.com", "cy@example.com"],
    });
    assert.deepEqual([sent.state, sent.data.outcome], ["done", "sent"]);
    assert.match(sent.text, /sent as you changed it, with report.txt, b.txt/);
    assert.deepEqual(made.held, ["report.txt: One", "b.txt: Two"]);
    assert.deepEqual(made.ran.at(-1), [
      "GMAIL_SEND_EMAIL",
      {
        attachment: [
          {
            mimetype: "text/plain",
            name: "report.txt",
            s3key: "key-report.txt",
          },
          { mimetype: "text/plain", name: "b.txt", s3key: "key-b.txt" },
        ],
        body: "Here it is.",
        cc: ["bo@example.com"],
        extra_recipients: ["cy@example.com"],
        recipient_email: "ada@example.com",
        subject: "Report",
      },
    ]);

    // The channel shown by its name goes out by its id; and a draft
    // discarded sends nothing.
    await at.decide(chat!, "send");
    assert.deepEqual(made.ran.at(-1), [
      "SLACK_SEND_MESSAGE",
      { channel: "C0123456789", markdown_text: "Hello" },
    ]);
  } finally {
    await at.end();
  }
});

test("a file changed since stops the send, and what fails keeps the draft", async () => {
  let fail: Error | null = null;
  const made = apps({
    GMAIL_SEND_EMAIL: () => {
      if (fail) throw fail;
      return {};
    },
  });
  const at = await begin(made, [calls(email())]);
  try {
    await at.run(2);
    const [card] = await at.cards();
    await at.put("report.txt", "Two");
    const stopped = await at.decide(card!, "send", { body: "Mine" });
    assert.deepEqual(
      [stopped.state, stopped.data.files[0]!.changed, stopped.data.body],
      ["waiting", "changed", "Mine"],
    );
    assert.deepEqual(made.ran, []);

    fail = new Error("Over quota.");
    const failed = await at.decide(card!, "send");
    assert.deepEqual(
      [failed.state, failed.data.error, failed.data.body],
      ["waiting", "Not sent: Over quota.", "Mine"],
    );
    fail = new MaybeSent("Connection error.");
    const unsure = await at.decide(card!, "send");
    assert.match(unsure.data.error!, /^It may have been sent/);

    // A server that stopped as it sent one doesn't know whether it went.
    fail = null;
    const tried = made.ran.length;
    await at.one.replica.write(at.botId, "drafts.json", () => ({
      data: { sends: { [card!.id]: "sending" } },
    }));
    const stoppedThen = await at.decide(card!, "send");
    assert.match(stoppedThen.data.error!, /^It may have been sent/);
    assert.equal(made.ran.length, tried);

    const sent = await at.decide(card!, "send");
    assert.deepEqual([sent.state, sent.data.error], ["done", undefined]);
    assert.equal(made.held.at(-1), "report.txt: Two");
  } finally {
    await at.end();
  }
});

test("no message is written twice, whatever else fails", async () => {
  const made = apps();
  const asked: string[] = [];
  const at = await begin(
    made,
    [
      calls(email(), { arguments: {}, tool_slug: "BREAKS" }),
      "It broke.",
      calls(email()),
      "Wrote it.",
    ],
    asked,
  );
  try {
    // The call failed whole, so the bot starts it over: no draft was left.
    await at.run(1);
    assert.deepEqual(await at.cards(), []);

    await at.run(3);
    const [card] = await at.cards();
    await at.decide(card!, "send");
    at.says.push(calls(email({ replaces_draft: card!.id })), "It went.");
    await at.run(4);
    assert.match(asked.at(-1)!, /was already sent/);
    assert.equal((await at.cards()).length, 1);

    // Nor does one replaced go out.
    at.says.push(calls(email()), "Wrote another.");
    await at.run(6);
    const second = (await at.cards())[1]!;
    at.says.push(calls(email({ replaces_draft: second.id })), "Again.");
    await at.run(8);
    const cards = await at.cards();
    assert.deepEqual(
      cards.map(({ data, state }) => [state, data.outcome]),
      [
        ["done", "sent"],
        ["done", "replaced"],
        ["waiting", undefined],
      ],
    );
    assert.equal(made.ran.length, 1);
  } finally {
    await at.end();
  }
});

test("with drafts off, what the user asks for goes out at once, and the rest waits", async () => {
  const made = apps();
  const asked: string[] = [];
  const at = await begin(
    made,
    [
      calls(email()),
      "Sent it.",
      calls(email({ attachment: undefined })),
      "Wrote it.",
      { input: {}, tool: "review_messages" },
      "They are on.",
      calls(email()),
    ],
    asked,
  );
  try {
    await at.one.bots.handle({
      botId: at.botId,
      feature: "drafts",
      input: { off: true },
      name: "setOff",
      type: "feature",
    });
    await at.run(1);
    assert.deepEqual(await at.cards(), []);
    assert.equal(made.ran[0]![0], "GMAIL_SEND_EMAIL");

    // Another bot asks, not the user.
    const { id: other } = await at.one.bots.handle(bot("Bo"));
    await at.run(3, other);
    assert.equal((await at.cards()).length, 1);
    assert.equal(made.ran.length, 1);

    // The bot turns them on again when the user says so.
    await at.run(4);
    await at.run(6);
    assert.equal((await at.cards()).length, 2);
    assert.equal(made.ran.length, 1);
  } finally {
    await at.end();
  }
});

test("a draft another server wrote goes out through that server's apps", async () => {
  const made = apps();
  const at = await begin(made, [calls(email())]);
  const { botId, dir } = at;
  const away = await folder();
  try {
    await at.run(2);
    await at.one.bots.close();
    // The bot moves to another server, whose apps are others.
    const here = apps();
    const others = new Map<string, Server>();
    const two = await started(
      server({
        dir,
        features: [draftsFeature],
        hostId: "two",
        others: () => others,
        plugins: here.plugins as never,
      }),
    );
    others.set(
      "one",
      await started(
        server({
          dir: away,
          features: [draftsFeature],
          plugins: made.plugins as never,
        }),
      ),
    );
    const { messages } = (await two.bots.handle({ botId, type: "bot.get" }))!;
    const message = messages.find(({ cards }) => cards)!;
    await two.bots.handle({
      botId,
      cardId: message.cards![0]!.id,
      choice: "send",
      messageId: message.id,
      type: "card.decide",
    });
    const [card] = await cardsOf(two, botId);
    assert.equal(card!.data.outcome, "sent");
    assert.deepEqual([made.ran.length, here.ran.length], [1, 0]);
    assert.deepEqual(made.held, ["report.txt: One"]);
    await others.get("one")!.bots.close();
    await two.bots.close();
  } finally {
    await at.end();
    await rm(away, { force: true, recursive: true });
  }
});

test("a copyable message never goes out even with drafts off", async () => {
  const made = apps();
  const input = {
    title: "Reply",
    destination: "Sam, WeChat",
    body: "您好！\n\nThanks.",
  };
  const at = await begin(made, [{ tool: "draft_message", input }, "Ready."]);
  try {
    await at.one.bots.handle({
      botId: at.botId,
      feature: "drafts",
      input: { off: true },
      name: "setOff",
      type: "feature",
    });
    await at.run(2);
    const [card] = await at.cards();
    assert.equal(card?.kind, "copyDraft");
    assert.equal(card.state, "done");
    assert.equal(card.text, "Reply\n\nFor: Sam, WeChat\n\n您好！\n\nThanks.");
    assert.deepEqual(card.data, input);
    assert.deepEqual(made.ran, []);
    assert.deepEqual(made.raw, []);
  } finally {
    await at.end();
  }
});
