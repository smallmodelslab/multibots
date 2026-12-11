import { DurableObject } from "cloudflare:workers";

import { mostRecipients } from "../../src/shared/features/email";
import type { Env } from "./env";
import { sha256 } from "./http";

// One of the bots' email addresses (./mail.ts), by its name: who holds it,
// what came for it until their computer takes it, and what leaves it.

// How much waits at most, and for how long.
const heldMails = 500;
const heldBytes = 200 * 1024 * 1024;
const holdMs = 30 * 24 * 60 * 60_000;
// A row holds at most 2 MB.
const pieceBytes = 1_900_000;
const dayMs = 24 * 60 * 60_000;
// What leaves one address a day: messages, by recipient, and people it never
// wrote to before who never wrote to it.
const dailyRecipients = 100;
const dailyStrangers = 20;

// What its computer is told of a mail that waits.
export type Waiting = {
  id: string;
  at: number;
  size: number;
  // Whose it says it is, and which of the address's own names it came to.
  from: string;
  to: string[];
  // Whether its sender's domain vouches for that (DMARC).
  authenticated: boolean;
};

// What a computer sends from the address.
export type Letter = {
  // The same for the same letter, however often it is asked to go.
  key: string;
  alias: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  // The Message-IDs it answers, the last the one it is a reply to.
  references: string[];
  files: { name: string; type: string; data: string; cid: string | null }[];
};
export type Posted =
  | { sent: string[]; skipped: string[]; failed: string[] }
  // `maybe`: it can't be told whether it left.
  | { error: string; maybe: boolean };

// The messages a letter leaves as: one for everyone the address knows, and
// one for each person it writes to first, with their way out.
type Part = {
  to: string[];
  cc: string[];
  bcc: string[];
  stranger: string | null;
  state: "due" | "sent" | "failed";
};

const listed = (addresses: string[]) => [
  ...new Set(addresses.map((address) => address.trim().toLowerCase())),
];
// An address, out of `Name <address>`.
export const addressIn = (text: string) =>
  (/<([^<>]+)>\s*$/.exec(text)?.[1] ?? text).trim().toLowerCase();
const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export class Mailbox extends DurableObject<Env> {
  // What is being fetched now, by its id here.
  private readonly coming = new Map<string, Promise<void>>();
  // Letters leave one at a time.
  private leaving: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  // The hash of its holder's secret; null while nobody has the name.
  owner() {
    return this.ctx.storage.kv.get<string>("owner") ?? null;
  }

  // Whether the name is this holder's: anyone's who asks first, for good.
  claim(secret: string) {
    const owner = this.owner();
    if (owner) return owner === secret;
    this.ctx.storage.sql.exec(`
      CREATE TABLE mail (id TEXT PRIMARY KEY, at INTEGER NOT NULL, size INTEGER NOT NULL, sender TEXT NOT NULL, recipients TEXT NOT NULL, authenticated INTEGER NOT NULL);
      CREATE TABLE pieces (id TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, n)) WITHOUT ROWID;
      CREATE TABLE people (address TEXT PRIMARY KEY, token TEXT UNIQUE, blocked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE letters (key TEXT PRIMARY KEY, at INTEGER NOT NULL, parts TEXT NOT NULL, skipped TEXT NOT NULL, recipients INTEGER NOT NULL, strangers INTEGER NOT NULL);
    `);
    this.ctx.storage.kv.put("owner", secret);
    return true;
  }

  // Keeps a mail that came to it, by Resend's id of it, and tells its
  // computer. Failing, it is brought again (./mail.ts).
  async receive(emailId: string, at: number, to: string[]) {
    if (!this.owner()) return;
    const id = `${new Date(at).toISOString().slice(0, 10)}-${(await sha256(emailId)).slice(0, 10)}`;
    let fetching = this.coming.get(id);
    if (!fetching) {
      fetching = this.take(id, emailId, at, to).finally(() =>
        this.coming.delete(id),
      );
      this.coming.set(id, fetching);
    }
    await fetching;
  }

  private async take(id: string, emailId: string, at: number, to: string[]) {
    const { sql } = this.ctx.storage;
    if (sql.exec("SELECT 1 FROM mail WHERE id = ?", id).toArray().length)
      return;
    this.expire();
    const { bytes, mails } = sql
      .exec<{ bytes: number; mails: number }>(
        "SELECT count(*) AS mails, coalesce(sum(size), 0) AS bytes FROM mail",
      )
      .one();
    if (mails >= heldMails || bytes >= heldBytes)
      throw new Error("The mailbox is full.");
    const answer = await fetch(
      `${this.env.RESEND_URL}/emails/receiving/${encodeURIComponent(emailId)}`,
      { headers: { authorization: `Bearer ${this.env.RESEND_API_KEY}` } },
    );
    if (!answer.ok) throw new Error(`Resend answered ${answer.status}.`);
    const { authentication, from, raw } = (await answer.json()) as {
      from: string;
      authentication?: { dmarc?: string | null } | null;
      raw: { download_url: string };
    };
    const whole = await fetch(raw.download_url);
    if (!whole.ok || !whole.body)
      throw new Error(`Resend's copy answered ${whole.status}.`);
    // Pieces of one that was cut short.
    sql.exec("DELETE FROM pieces WHERE id = ?", id);
    let size = 0;
    let n = 0;
    const piece = new Uint8Array(pieceBytes);
    let filled = 0;
    const keep = () => {
      sql.exec(
        "INSERT INTO pieces (id, n, data) VALUES (?, ?, ?)",
        id,
        n++,
        piece.slice(0, filled).buffer,
      );
      filled = 0;
    };
    for await (const chunk of whole.body as ReadableStream<Uint8Array>) {
      size += chunk.byteLength;
      for (let start = 0; start < chunk.byteLength;) {
        const part = chunk.subarray(start, start + pieceBytes - filled);
        piece.set(part, filled);
        filled += part.byteLength;
        start += part.byteLength;
        if (filled === pieceBytes) keep();
      }
    }
    if (filled) keep();
    const authenticated = authentication?.dmarc === "pass";
    const sender = addressIn(from);
    sql.exec(
      "INSERT INTO mail (id, at, size, sender, recipients, authenticated) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      at,
      size,
      sender,
      JSON.stringify(to),
      authenticated ? 1 : 0,
    );
    // Who surely wrote to it is no stranger.
    if (authenticated)
      sql.exec("INSERT OR IGNORE INTO people (address) VALUES (?)", sender);
    const told = JSON.stringify({
      at,
      authenticated,
      from: sender,
      id,
      size,
      to,
    } satisfies Waiting);
    for (const socket of this.ctx.getWebSockets()) socket.send(told);
    await this.wakeLater();
  }

  // Its computer's: the mail that waits, over a WebSocket, or one, whole.
  override async fetch(request: Request) {
    const { sql } = this.ctx.storage;
    const id = new URL(request.url).pathname.split("/")[3];
    if (id) {
      const mail = sql
        .exec<{ size: number }>("SELECT size FROM mail WHERE id = ?", id)
        .toArray()[0];
      if (!mail) return new Response(null, { status: 404 });
      let n = 0;
      return new Response(
        new ReadableStream({
          pull: (to) => {
            const [next] = sql
              .exec<{ data: ArrayBuffer }>(
                "SELECT data FROM pieces WHERE id = ? AND n = ?",
                id,
                n++,
              )
              .toArray();
            if (next) to.enqueue(new Uint8Array(next.data));
            else to.close();
          },
        }),
        { headers: { "content-type": "message/rfc822" } },
      );
    }
    for (const socket of this.ctx.getWebSockets())
      socket.close(1000, "Another listener took over.");
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    this.expire();
    for (const { authenticated, recipients, sender, ...mail } of sql.exec<{
      id: string;
      at: number;
      size: number;
      sender: string;
      recipients: string;
      authenticated: number;
    }>("SELECT * FROM mail ORDER BY at, id"))
      server.send(
        JSON.stringify({
          ...mail,
          authenticated: authenticated === 1,
          from: sender,
          to: JSON.parse(recipients) as string[],
        } satisfies Waiting),
      );
    return new Response(null, { status: 101, webSocket: client });
  }

  // A mail its computers keep goes from here.
  override webSocketMessage(_socket: WebSocket, message: string | ArrayBuffer) {
    try {
      const { ack } = JSON.parse(String(message)) as { ack?: unknown };
      if (typeof ack === "string") this.drop("id = ?", ack);
    } catch {
      // Not an answer.
    }
  }

  private drop(where: string, value: string | number) {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        `DELETE FROM pieces WHERE id IN (SELECT id FROM mail WHERE ${where})`,
        value,
      );
      sql.exec(`DELETE FROM mail WHERE ${where}`, value);
    });
  }

  private expire() {
    this.drop("at < ?", Date.now() - holdMs);
    this.ctx.storage.sql.exec(
      "DELETE FROM letters WHERE at < ?",
      Date.now() - holdMs,
    );
  }

  private async wakeLater() {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + dayMs);
  }

  override async alarm() {
    this.expire();
    const { left } = this.ctx.storage.sql
      .exec<{ left: number }>(
        "SELECT (SELECT count(*) FROM mail) + (SELECT count(*) FROM letters) AS left",
      )
      .one();
    if (left) await this.ctx.storage.setAlarm(Date.now() + dayMs);
  }

  // Someone it wrote to wants no more, by the link it sent them, or their
  // mail bounced, or they called it spam.
  block(address: string) {
    if (this.owner())
      this.ctx.storage.sql.exec(
        "INSERT INTO people (address, blocked) VALUES (?, 1) ON CONFLICT (address) DO UPDATE SET blocked = 1",
        address.toLowerCase(),
      );
  }
  // Whose link it is, and with `leave`, that they leave.
  unsubscribe(token: string, leave: boolean) {
    if (!this.owner()) return null;
    const [person] = this.ctx.storage.sql
      .exec<{ address: string }>(
        "SELECT address FROM people WHERE token = ?",
        token,
      )
      .toArray();
    if (person && leave) this.block(person.address);
    return person?.address ?? null;
  }

  // Sends a letter, or the rest of one that was cut short.
  send(letter: Letter, from: string, page: string): Promise<Posted> {
    const sent = this.leaving.then(() => this.post(letter, from, page));
    this.leaving = sent.catch(() => {});
    return sent;
  }

  private async post(
    letter: Letter,
    from: string,
    page: string,
  ): Promise<Posted> {
    const { sql } = this.ctx.storage;
    const saved = sql
      .exec<{ parts: string; skipped: string }>(
        "SELECT parts, skipped FROM letters WHERE key = ?",
        letter.key,
      )
      .toArray()[0];
    const planned = saved
      ? {
          parts: JSON.parse(saved.parts) as Part[],
          skipped: JSON.parse(saved.skipped) as string[],
        }
      : await this.plan(letter);
    if ("error" in planned) return planned;
    const { parts, skipped } = planned;
    let refused = "";
    for (const [index, part] of parts.entries()) {
      if (part.state === "sent") continue;
      let status: number;
      try {
        ({ refused, status } = await this.hand(
          letter,
          part,
          `${this.ctx.id.name}/${letter.key}/${index}`,
          from,
          page,
        ));
      } catch (error) {
        console.error("Resend could not be reached.", String(error));
        return { error: "It can't be told whether it was sent.", maybe: true };
      }
      // Busy, or at fault itself: it may have taken it all the same.
      if (status >= 500)
        return { error: `The mail service answered ${status}.`, maybe: true };
      if (status === 429)
        return parts.some(({ state }) => state === "sent")
          ? { error: "The mail service is busy.", maybe: true }
          : { error: "The mail service is busy. Try again.", maybe: false };
      part.state = status < 300 ? "sent" : "failed";
      // Nobody was written to, so they are a stranger still.
      if (part.state === "failed" && part.stranger)
        sql.exec(
          "DELETE FROM people WHERE address = ? AND blocked = 0",
          part.stranger,
        );
      sql.exec(
        "UPDATE letters SET parts = ? WHERE key = ?",
        JSON.stringify(parts),
        letter.key,
      );
    }
    const everyone = (state: Part["state"]) =>
      parts
        .filter((part) => part.state === state)
        .flatMap(({ bcc, cc, to }) => [...to, ...cc, ...bcc]);
    const sent = everyone("sent");
    if (!sent.length) {
      // Nothing left, so it may be tried anew.
      sql.exec("DELETE FROM letters WHERE key = ?", letter.key);
      return {
        error: refused || "Everyone it was for asked for no more email.",
        maybe: false,
      };
    }
    return { failed: everyone("failed"), sent, skipped };
  }

  // Who a letter goes to, and how, within the day's limits.
  private async plan(
    letter: Letter,
  ): Promise<
    { parts: Part[]; skipped: string[] } | { error: string; maybe: false }
  > {
    const { sql } = this.ctx.storage;
    const people = new Map(
      sql
        .exec<{ address: string; blocked: number }>(
          "SELECT address, blocked FROM people",
        )
        .toArray()
        .map(({ address, blocked }) => [address, blocked === 1]),
    );
    const told = new Set<string>();
    const known = { bcc: [], cc: [], to: [] } as Record<
      "bcc" | "cc" | "to",
      string[]
    >;
    const skipped: string[] = [];
    const strangers: string[] = [];
    for (const field of ["to", "cc", "bcc"] as const)
      for (const address of listed(letter[field])) {
        if (told.has(address)) continue;
        told.add(address);
        const blocked = people.get(address);
        if (blocked) skipped.push(address);
        else if (blocked === undefined) strangers.push(address);
        else known[field].push(address);
      }
    if (told.size > mostRecipients)
      return {
        error: `An email goes to at most ${mostRecipients} people.`,
        maybe: false,
      };
    const recipients = told.size - skipped.length;
    if (!recipients)
      return {
        error: `${skipped.join(", ")} can't be emailed from here: their mail bounced, or they asked for no more.`,
        maybe: false,
      };
    const today = sql
      .exec<{ recipients: number; strangers: number }>(
        "SELECT coalesce(sum(recipients), 0) AS recipients, coalesce(sum(strangers), 0) AS strangers FROM letters WHERE at > ?",
        Date.now() - dayMs,
      )
      .one();
    if (today.recipients + recipients > dailyRecipients)
      return {
        error: `This address emails at most ${dailyRecipients} people a day. Try again tomorrow.`,
        maybe: false,
      };
    if (today.strangers + strangers.length > dailyStrangers)
      return {
        error: `This address writes to at most ${dailyStrangers} new people a day. Try again tomorrow.`,
        maybe: false,
      };
    const daily = Number(this.env.MAIL_DAILY);
    if (
      !(await this.env.ALLOWANCE.getByName("mail").take(
        "sent",
        recipients,
        daily,
      ))
    )
      return {
        error: "Too many emails left Multibots today. Try again tomorrow.",
        maybe: false,
      };
    const alone = (stranger: boolean) => (address: string) =>
      ({
        bcc: [],
        cc: [],
        state: "due",
        stranger: stranger ? address : null,
        to: [address],
      }) satisfies Part;
    // A message needs a To: without one, whoever a copy is for is it, and
    // those nobody else may see have one each.
    if (!known.to.length) known.to = known.cc.splice(0);
    const parts: Part[] = [
      ...(known.to.length
        ? [{ ...known, state: "due" as const, stranger: null }]
        : known.bcc.map(alone(false))),
      ...strangers.map(alone(true)),
    ];
    sql.exec(
      "INSERT INTO letters (key, at, parts, skipped, recipients, strangers) VALUES (?, ?, ?, ?, ?, ?)",
      letter.key,
      Date.now(),
      JSON.stringify(parts),
      JSON.stringify(skipped),
      recipients,
      strangers.length,
    );
    await this.wakeLater();
    return { parts, skipped };
  }

  // One message, to Resend, which sends one of a key once.
  private async hand(
    letter: Letter,
    part: Part,
    key: string,
    from: string,
    page: string,
  ) {
    const headers: Record<string, string> = {};
    const answers = letter.references.at(-1);
    if (answers) {
      headers["In-Reply-To"] = answers;
      headers.References = letter.references.join(" ");
    }
    let { html, text } = letter;
    if (part.stranger) {
      const { sql } = this.ctx.storage;
      sql.exec(
        "INSERT INTO people (address, token) VALUES (?, ?) ON CONFLICT (address) DO UPDATE SET token = coalesce(token, excluded.token)",
        part.stranger,
        crypto.randomUUID().replaceAll("-", ""),
      );
      const { token } = sql
        .exec<{ token: string }>(
          "SELECT token FROM people WHERE address = ?",
          part.stranger,
        )
        .one();
      const link = `${page}/unsubscribe/${token}`;
      headers["List-Unsubscribe"] = `<${link}>`;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
      text += `\n\n--\nNo more email from this address: ${link}\n`;
      if (html !== null)
        html += `<p style="color:#777;font-size:12px"><a href="${escaped(link)}" style="color:#777">No more email from this address</a></p>`;
    }
    const answer = await fetch(`${this.env.RESEND_URL}/emails`, {
      body: JSON.stringify({
        attachments: letter.files.map(({ cid, data, name, type }) => ({
          content: data,
          content_type: type,
          filename: name,
          ...(cid === null ? {} : { content_id: cid }),
        })),
        bcc: part.bcc,
        cc: part.cc,
        from,
        headers,
        html: html ?? undefined,
        subject: letter.subject,
        // What says later whose mail bounced, when it was one person's.
        tags: [
          {
            name: "only",
            value:
              part.to.length + part.cc.length + part.bcc.length === 1
                ? "yes"
                : "no",
          },
        ],
        text,
        to: part.to,
      }),
      headers: {
        authorization: `Bearer ${this.env.RESEND_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      method: "POST",
    });
    if (answer.ok) {
      await answer.body?.cancel();
      return { refused: "", status: answer.status };
    }
    const said = await answer.text();
    console.error("Resend refused an email.", answer.status);
    let refused = `The mail service refused it (${answer.status}).`;
    try {
      const { message } = JSON.parse(said) as { message?: unknown };
      if (typeof message === "string") refused = message;
    } catch {
      // No reason given.
    }
    return { refused, status: answer.status };
  }
}

// What is counted by the day for every address together: one object.
export class Allowance extends DurableObject<Env> {
  // Whether `amount` more of a kind fit in the day's `most`, which then hold
  // them.
  take(kind: string, amount: number, most: number) {
    const { sql } = this.ctx.storage;
    const day = new Date().toISOString().slice(0, 10);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, kind)) WITHOUT ROWID",
    );
    sql.exec("DELETE FROM counts WHERE day < ?", day);
    const [held] = sql
      .exec<{ count: number }>("SELECT count FROM counts WHERE kind = ?", kind)
      .toArray();
    // No number of them is no room.
    if (!((held?.count ?? 0) + amount <= most)) return false;
    sql.exec(
      "INSERT INTO counts (day, kind, count) VALUES (?, ?, ?) ON CONFLICT (day, kind) DO UPDATE SET count = count + excluded.count",
      day,
      kind,
      amount,
    );
    return true;
  }
}
