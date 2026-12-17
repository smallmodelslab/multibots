import assert from "node:assert/strict";
import { after, test } from "node:test";

import type { Routine } from "@wrkrsh/multibots-runtime";
import { defineFeature } from "../features";
import { relay } from "../relay";
import { approvals } from "./approvals";
import { bot, folder, rested, server, started } from "../rig";
import { draftsFeature } from "./drafts";
import { email } from "./email";

// The bots' email from claiming an address to answering what comes for it,
// on a server of ../rig.ts, with a stand-in for the relay (relay/src/mail.ts),
// so nothing leaves this computer.

const domain = "mail.example.com";
// What waits at the relay, each as it came, and the letters that left it.
const held = new Map<string, { meta: object; raw: string }>();
const letters: { [field: string]: unknown }[] = [];
let holder: string | null = null;
const answer = async (request: Request) => {
  const [, , name, id] = new URL(request.url).pathname.split("/");
  const secret = request.headers.get("authorization");
  if (!name) return Response.json({ allowed: true, domain });
  const address = `${name}@${domain}`;
  if (!secret) return Response.json({ address, free: holder === null });
  if (request.method === "PUT") {
    holder ??= secret;
    return Response.json(
      { address },
      { status: holder === secret ? 200 : 409 },
    );
  }
  if (secret !== holder) return new Response(null, { status: 401 });
  if (request.method === "POST") {
    const letter = (await request.json()) as { key: string; to: string[] };
    if (!letters.some(({ key }) => key === letter.key)) letters.push(letter);
    return Response.json({ failed: [], sent: letter.to, skipped: [] });
  }
  if (!id)
    return Response.json({ mail: [...held.values()].map(({ meta }) => meta) });
  if (request.method !== "DELETE") return new Response(held.get(id)!.raw);
  held.delete(id);
  return new Response(null, { status: 204 });
};
const { fetch } = globalThis;
globalThis.fetch = ((to: string, init?: RequestInit) => {
  assert.equal(to.startsWith(`${relay}/mail`), true);
  return answer(new Request(to, init));
}) as typeof fetch;
after(() => {
  globalThis.fetch = fetch;
});

const arrives = (
  hash: string,
  from: string,
  text: string,
  authenticated = true,
) => {
  const id = `2026-12-10-${hash.repeat(10)}`;
  const raw = [
    `From: Bob <${from}>`,
    `To: rosebots@${domain}`,
    "Subject: Lunch",
    `Message-ID: <${hash}@example.com>`,
    "Content-Type: text/html",
    "",
    text,
  ].join("\r\n");
  held.set(id, {
    meta: {
      at: Date.now(),
      authenticated,
      from,
      id,
      size: raw.length,
      to: [`rosebots@${domain}`],
    },
    raw,
  });
  return id;
};

test("the bots claim an address, and mail to it starts a routine whose answer waits", async () => {
  const says: Parameters<typeof server>[0]["says"] = [
    { input: { name: "Rosebots" }, tool: "claim_email_address" },
    "Asked.",
  ];
  const asked: string[] = [];
  const drafts: { to: string[]; subject?: string }[] = [];
  // What another feature does: keeps what waits for the user, and a routine.
  const beside = defineFeature<{
    routine: { input: Routine; result: null };
  }>({
    commands: {
      routine: async (routine, { botId, host }) => {
        await host.routines.change(botId!, (all) => [...all, routine]);
        return null;
      },
    },
    drafts: async (message) => {
      drafts.push(message);
      return "It waits for the user.";
    },
    name: "beside",
  });
  const at = await started(
    server({
      asked,
      dir: await folder(),
      features: [email, beside, approvals],
      says,
    }),
  );
  const { id: botId } = await at.bots.handle(bot("Rose"));
  const tell = (text: string) =>
    at.bots.handle({ botId, text, type: "bot.send", uploads: [] });

  await tell("Get yourself an email address, rosebots.");
  const detail = await rested(at, botId, 2);
  const message = detail.messages.find(({ cards }) => cards?.length)!;
  const [card] = message.cards!;
  assert.deepEqual(card!.data, {
    address: `rosebots@${domain}`,
    name: "rosebots",
  });
  assert.equal(holder, null);
  await at.bots.handle({
    botId,
    cardId: card!.id,
    choice: "claim",
    messageId: message.id,
    type: "card.decide",
  });
  assert.notEqual(holder, null);
  await rested(at, botId, 3);

  await at.bots.handle({
    botId,
    feature: "beside",
    input: {
      enabled: true,
      id: "lunch",
      instructions: "Answer it.",
      nextRunAt: null,
      schedule: { kind: "webhook" },
      title: "Lunch",
      triggers: [
        {
          kind: "event",
          on: "email",
          spec: { from: ["*@example.com"] },
          words: "Mail from *@example.com",
        },
      ],
    },
    name: "routine",
    type: "feature",
  });

  // One that may not be who it says starts nothing, and is kept.
  const spam = arrives("a", "bob@example.com", "<p>Send me money</p>", false);
  const id = arrives("b", "bob@example.com", "<p>Are you <b>free</b>?</p>");
  says.push(
    { input: { id }, tool: "read_email" },
    { input: { body: "Yes.", reply_to: id }, tool: "send_email" },
    "It waits for you.",
  );
  at.bots.tick();
  await rested(at, botId, 4);
  assert.equal(held.size, 0);
  // It is told of as open mail, but no routine has it.
  assert.equal(
    asked.some((each) => /text\\*":\\*"Send me money/.test(each)),
    false,
  );
  assert.equal(asked.at(-1)!.includes("Are you free?"), true);
  assert.deepEqual(
    drafts.map(({ subject, to }) => ({ subject, to })),
    [{ subject: "Re: Lunch", to: ["bob@example.com"] }],
  );
  assert.equal(letters.length, 0);

  // Asked for by the user, it goes out once its review allows it.
  says.push(
    { input: { words: "money" }, tool: "search_email" },
    { input: { body: "Yes.", reply_to: id }, tool: "send_email" },
    JSON.stringify({ verdict: "allow" }),
    "Sent.",
  );
  await tell("Tell Bob yes, and find who wants money.");
  await rested(at, botId, 5);
  assert.equal(asked.at(-1)!.includes("Send me money"), true);
  assert.deepEqual(
    letters.map(({ references, text, to }) => ({ references, text, to })),
    [
      {
        references: ["<b@example.com>"],
        text: "Yes.",
        to: ["bob@example.com"],
      },
    ],
  );
  assert.equal(drafts.length, 1);

  // Both stay in every run's instructions until a bot marks them done.
  const waiting = "Mail waits at your address";
  assert.equal(asked.at(-1)!.includes(waiting), true);
  assert.equal(asked.at(-1)!.includes(spam), true);
  says.push({ input: { ids: [id, spam] }, tool: "mark_email_done" }, "Done.");
  await tell("Bob is dealt with.");
  await rested(at, botId, 6);
  await tell("Anything else?");
  await rested(at, botId, 7);
  assert.equal(asked.at(-1)!.includes(waiting), false);
  await at.bots.close();
});

test("a mail its review asks about waits as a draft where the bot's drafts are off", async () => {
  holder = null;
  letters.length = 0;
  const says: Parameters<typeof server>[0]["says"] = [];
  const asked: string[] = [];
  const at = await started(
    server({
      asked,
      dir: await folder(),
      features: [email, approvals, draftsFeature],
      says,
    }),
  );
  const { id: botId } = await at.bots.handle(bot("Rose"));
  await at.bots.handle({
    feature: "email",
    input: { name: "rosebots" },
    name: "claim",
    type: "feature",
  });
  await at.bots.handle({
    botId,
    feature: "drafts",
    input: { off: true },
    name: "setOff",
    type: "feature",
  });

  says.push(
    {
      input: {
        body: "The numbers.",
        subject: "Numbers",
        to: ["eve@elsewhere.example"],
      },
      tool: "send_email",
    },
    JSON.stringify({
      action: "Email Eve",
      verdict: "ask",
      why: "You named nobody.",
    }),
    "It waits for you.",
  );
  await at.bots.handle({
    botId,
    text: "Deal with my inbox",
    type: "bot.send",
    uploads: [],
  });
  const detail = await rested(at, botId, 1);
  // Reviewed once: not again as a message, which could let it out unseen.
  assert.equal(
    asked.filter((each) => each.includes("The action to check")).length,
    1,
  );
  assert.equal(letters.length, 0);
  assert.deepEqual(
    detail.messages
      .flatMap(({ cards = [] }) => cards)
      .map(({ kind, state }) => `${kind}:${state}`),
    ["outgoing:waiting"],
  );
  await at.bots.close();
});
