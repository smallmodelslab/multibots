import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";

import { bot, folder, rested, server, started } from "../../rig";
import { approvals } from "../approvals";
import { email } from "../email";

// The bots' email at a domain of the user's own that Resend has, from linking
// it to answering what came, with a stand-in for Resend's API.

const key = "re_test";
const sent: { [field: string]: unknown }[] = [];
const came: { id: string; created_at: string; raw: string }[] = [];
const answer = async (request: Request) => {
  const url = new URL(request.url);
  if (url.host === "files.resend.test")
    return new Response(came.find(({ id }) => url.pathname === `/${id}`)!.raw);
  assert.equal(url.host, "api.resend.com");
  if (request.headers.get("authorization") !== `Bearer ${key}`)
    return Response.json({ message: "API key is invalid" }, { status: 401 });
  if (url.pathname === "/domains")
    return Response.json({
      data: [
        {
          capabilities: { receiving: "enabled", sending: "enabled" },
          name: "rose.example",
          status: "verified",
        },
      ],
      has_more: false,
    });
  if (url.pathname === "/emails" && request.method === "POST") {
    sent.push((await request.json()) as { [field: string]: unknown });
    return Response.json({ id: "sent-1" });
  }
  if (url.pathname === "/emails/receiving")
    return Response.json({
      data: came.map(({ created_at, id }) => ({
        cc: [],
        created_at,
        from: "Bob <bob@example.com>",
        id,
        to: [
          id === "other" || id === "hidden"
            ? "support@rose.example"
            : "bots@rose.example",
        ],
      })),
      has_more: false,
    });
  const id = url.pathname.split("/").at(-1)!;
  return Response.json({
    authentication: { dmarc: "pass" },
    id,
    // Bcc'd, as the Received headers say.
    received_for: [
      id === "hidden"
        ? "Rose Bots <bots@rose.example>"
        : "support@rose.example",
    ],
    raw: { download_url: `https://files.resend.test/${id}` },
  });
};
const { fetch } = globalThis;
globalThis.fetch = ((to: string, init?: RequestInit) =>
  answer(new Request(to, init))) as typeof fetch;
after(() => {
  globalThis.fetch = fetch;
});

const arrives = (id: string, subject: string) =>
  came.push({
    created_at: new Date().toISOString(),
    id,
    raw: [
      "From: Bob <bob@example.com>",
      "To: bots@rose.example",
      `Subject: ${subject}`,
      `Message-ID: <${id}@example.com>`,
      "",
      `About ${subject}?`,
    ].join("\r\n"),
  });

test("the bots take mail at a Resend address, keep it open, and answer through Resend", async () => {
  const says: Parameters<typeof server>[0]["says"] = [];
  const asked: string[] = [];
  const at = await started(
    server({ asked, dir: await folder(), features: [email, approvals], says }),
  );
  const { id: botId } = await at.bots.handle(bot("Rose"));
  const link = (input: { address: string; key: string }) =>
    at.bots.handle({
      feature: "email",
      input,
      name: "linkResend",
      type: "feature",
    });

  await assert.rejects(
    link({ address: "bots@elsewhere.example", key }),
    /isn't a domain of that Resend account/,
  );
  await link({ address: "bots@rose.example", key });

  arrives("lunch", "Lunch");
  // Mail to another address at the domain isn't the bots', but what they
  // were Bcc'd on is.
  arrives("other", "Support");
  arrives("hidden", "Secret");
  at.bots.tick();
  await new Promise((done) => setTimeout(done, 200));

  await at.bots.handle({
    botId,
    text: "Any mail?",
    type: "bot.send",
    uploads: [],
  });
  await rested(at, botId, 1);
  const prompt = asked.at(-1)!;
  assert.equal(prompt.includes("Mail waits at your address"), true);
  assert.equal(prompt.includes("Lunch"), true);
  assert.equal(prompt.includes("Support"), false);
  assert.equal(prompt.includes("Secret"), true);

  const lunch = came.find(({ id }) => id === "lunch")!;
  const id = `${lunch.created_at.slice(0, 10)}-${createHash("sha256").update("resend lunch").digest("hex").slice(0, 10)}`;
  assert.equal(prompt.includes(id), true);
  says.push(
    { input: { body: "Yes.", reply_to: id }, tool: "send_email" },
    JSON.stringify({ verdict: "allow" }),
    "Sent.",
  );
  await at.bots.handle({
    botId,
    text: "Tell Bob yes.",
    type: "bot.send",
    uploads: [],
  });
  await rested(at, botId, 2);
  assert.deepEqual(
    sent.map(({ from, headers, subject, text, to }) => ({
      from,
      headers,
      subject,
      text,
      to,
    })),
    [
      {
        from: "bots@rose.example",
        headers: {
          "In-Reply-To": "<lunch@example.com>",
          References: "<lunch@example.com>",
        },
        subject: "Re: Lunch",
        text: "Yes.",
        to: ["bob@example.com"],
      },
    ],
  );
  await at.bots.close();
});
