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
// Resend takes a few emails a second from all of us: how long a letter waits
// for its turn, within what its computer waits for the relay.
const patienceMs = 60_000;
// Resend knows a key for a day.
const keyMs = 23 * 60 * 60_000;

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
  // `why` says what kept it from those it failed for.
  | { sent: string[]; skipped: string[]; failed: string[]; why: string }
  // `maybe`: it can't be told whether it left.
  | { error: string; maybe: boolean };

// The messages a letter leaves as: one for everyone the address knows, and
// one for each person it writes to first, with their way out.
type Part = {
  to: string[];
  cc: string[];
  bcc: string[];
  stranger: string | null;
  // `refused` by Resend, or `held` back as it was busy.
  state: "due" | "sent" | "refused" | "held";
  // When it was first handed to Resend, while it can't be told what came of
  // it.
  tried?: number;
};
const recipientsOf = ({ bcc, cc, to }: Part) => [...to, ...cc, ...bcc];
// What of a letter counts towards the day's limits: one that was refused does,
// or an address could try without end.
const counted = (parts: Part[]) => {
  const counts = parts.filter(({ state }) => state !== "held");
  return {
    recipients: counts.flatMap(recipientsOf).length,
    strangers: counts.filter(({ stranger }) => stranger).length,
  };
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
      CREATE TABLE seen (message TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE people (address TEXT PRIMARY KEY, token TEXT UNIQUE, known INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0);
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
      return this.ring();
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
    const { authentication, from, message_id, raw } = (await answer.json()) as {
      from: string;
      authentication?: { dmarc?: string | null } | null;
      message_id?: string | null;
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
    // A sender may bring one mail several times, as once for each address in
    // its To.
    if (message_id) {
      const message = await sha256(
        JSON.stringify([message_id, sender, authenticated, to]),
      );
      if (
        !sql.exec(
          "INSERT OR IGNORE INTO seen (message, at) VALUES (?, ?)",
          message,
          at,
        ).rowsWritten
      ) {
        sql.exec("DELETE FROM pieces WHERE id = ?", id);
        return;
      }
    }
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
    if (authenticated) this.know(sender);
    await this.wakeLater();
    this.ring();
  }

  // Tells its computer that mail waits.
  private ring() {
    for (const socket of this.ctx.getWebSockets())
      try {
        socket.send("mail");
      } catch {
        // One that is closing: whoever took over from it is told too.
      }
  }

  // Someone who wrote to it, or whom it wrote to.
  private know(address: string) {
    this.ctx.storage.sql.exec(
      "INSERT INTO people (address, known) VALUES (?, 1) ON CONFLICT (address) DO UPDATE SET known = 1",
      address,
    );
  }

  // Its computer's: one that waits, whole, or word of each that comes, over a
  // WebSocket.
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
    if (sql.exec("SELECT 1 FROM mail LIMIT 1").toArray().length)
      server.send("mail");
    return new Response(null, { status: 101, webSocket: client });
  }

  waiting(): Waiting[] {
    this.expire();
    return this.ctx.storage.sql
      .exec<{
        id: string;
        at: number;
        size: number;
        sender: string;
        recipients: string;
        authenticated: number;
      }>("SELECT * FROM mail ORDER BY at, id")
      .toArray()
      .map(({ authenticated, recipients, sender, ...mail }) => ({
        ...mail,
        authenticated: authenticated === 1,
        from: sender,
        to: JSON.parse(recipients) as string[],
      }));
  }

  // One its computers keep goes from here.
  drop(id: string) {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM pieces WHERE id = ?", id);
      sql.exec("DELETE FROM mail WHERE id = ?", id);
    });
  }

  private expire() {
    const { sql } = this.ctx.storage;
    const since = Date.now() - holdMs;
    for (const { id } of sql
      .exec<{ id: string }>("SELECT id FROM mail WHERE at < ?", since)
      .toArray())
      this.drop(id);
    sql.exec("DELETE FROM letters WHERE at < ?", since);
    sql.exec("DELETE FROM seen WHERE at < ?", since);
  }

  private async wakeLater() {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + dayMs);
  }

  override async alarm() {
    this.expire();
    const { left } = this.ctx.storage.sql
      .exec<{ left: number }>(
        "SELECT (SELECT count(*) FROM mail) + (SELECT count(*) FROM letters) + (SELECT count(*) FROM seen) AS left",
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
      : this.plan(letter);
    if ("error" in planned) return planned;
    const { parts, skipped } = planned;
    const some = () => parts.some(({ state }) => state === "sent");
    const save = () => {
      const { recipients, strangers } = counted(parts);
      sql.exec(
        "INSERT INTO letters (key, at, parts, skipped, recipients, strangers) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at, parts = excluded.parts, recipients = excluded.recipients, strangers = excluded.strangers",
        letter.key,
        Date.now(),
        JSON.stringify(parts),
        JSON.stringify(skipped),
        recipients,
        strangers,
      );
    };
    // Those that go now, or that didn't the last time.
    const anew = saved
      ? parts.filter(({ state }) => state === "refused" || state === "held")
      : parts;
    for (const part of anew) part.state = "due";
    if (anew.length) {
      const full = await this.full(letter.key, parts, anew);
      if (full) return { error: full, maybe: some() };
      save();
      await this.wakeLater();
    }
    const until = Date.now() + patienceMs;
    let why = "";
    for (const [index, part] of parts.entries()) {
      if (part.state !== "due") continue;
      if (part.tried && Date.now() - part.tried > keyMs)
        return {
          error: `It can't be told whether it reached ${recipientsOf(part).join(", ")}. Write them a new one if it didn't.`,
          maybe: true,
        };
      part.tried ??= Date.now();
      save();
      let answer: Awaited<ReturnType<Mailbox["hand"]>>;
      try {
        for (;;) {
          answer = await this.hand(
            letter,
            part,
            `${this.ctx.id.name}/${letter.key}/${index}`,
            from,
            page,
          );
          if (answer.wait === null || Date.now() + answer.wait > until) break;
          await scheduler.wait(answer.wait);
        }
      } catch (error) {
        console.error("Resend could not be reached.", String(error));
        return { error: "It can't be told whether it was sent.", maybe: true };
      }
      const { refused, status } = answer;
      // At fault itself, or at it still for another time it was asked: it may
      // have taken it all the same.
      if (status >= 500 || status === 409)
        return { error: `The mail service answered ${status}.`, maybe: true };
      delete part.tried;
      if (status < 300) {
        part.state = "sent";
        if (part.stranger) this.know(part.stranger);
      } else {
        why ||= refused;
        part.state = status === 429 ? "held" : "refused";
        // No other gets through either.
        if (status === 429)
          for (const other of parts)
            if (other.state === "due") other.state = "held";
      }
      save();
    }
    const everyone = (...states: Part["state"][]) =>
      parts.filter(({ state }) => states.includes(state)).flatMap(recipientsOf);
    const failed = everyone("refused", "held");
    if (failed.length)
      await this.env.ALLOWANCE.getByName("mail").give("sent", failed.length);
    return some()
      ? { failed, sent: everyone("sent"), skipped, why }
      : { error: why, maybe: false };
  }

  // Who a letter goes to, and how.
  private plan(
    letter: Letter,
  ): { parts: Part[]; skipped: string[] } | { error: string; maybe: false } {
    const people = new Map(
      this.ctx.storage.sql
        .exec<{ address: string; blocked: number; known: number }>(
          "SELECT address, blocked, known FROM people",
        )
        .toArray()
        .map(({ address, ...person }) => [address, person]),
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
        const person = people.get(address);
        if (person?.blocked) skipped.push(address);
        else if (person?.known) known[field].push(address);
        else strangers.push(address);
      }
    if (told.size > mostRecipients)
      return {
        error: `An email goes to at most ${mostRecipients} people.`,
        maybe: false,
      };
    if (told.size === skipped.length)
      return {
        error: `${skipped.join(", ")} can't be emailed from here: their mail bounced, or they asked for no more.`,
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
    return {
      parts: [
        ...(known.to.length
          ? [{ ...known, state: "due" as const, stranger: null }]
          : known.bcc.map(alone(false))),
        ...strangers.map(alone(true)),
      ],
      skipped,
    };
  }

  // Why a letter doesn't fit in the day, the address's own and everyone's,
  // which then holds those of its parts that are to go.
  private async full(key: string, parts: Part[], anew: Part[]) {
    const { recipients, strangers } = counted(parts);
    const today = this.ctx.storage.sql
      .exec<{ recipients: number; strangers: number }>(
        "SELECT coalesce(sum(recipients), 0) AS recipients, coalesce(sum(strangers), 0) AS strangers FROM letters WHERE at > ? AND key != ?",
        Date.now() - dayMs,
        key,
      )
      .one();
    if (today.recipients + recipients > dailyRecipients)
      return `This address emails at most ${dailyRecipients} people a day. Try again tomorrow.`;
    if (today.strangers + strangers > dailyStrangers)
      return `This address writes to at most ${dailyStrangers} new people a day. Try again tomorrow.`;
    return (await this.env.ALLOWANCE.getByName("mail").take(
      "sent",
      anew.flatMap(recipientsOf).length,
      Number(this.env.MAIL_DAILY),
    ))
      ? null
      : "Too many emails left Multibots today. Try again tomorrow.";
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
          // Told by its name otherwise.
          ...(type === "application/octet-stream"
            ? {}
            : { content_type: type }),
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
    const { status } = answer;
    if (answer.ok) {
      await answer.body?.cancel();
      return { refused: "", status, wait: null };
    }
    const { message, name } = (await answer.json().catch(() => ({}))) as {
      message?: unknown;
      name?: unknown;
    };
    if (status === 429)
      return {
        refused: "The mail service is busy. Try again later.",
        status,
        // For its turn, when it isn't the day's or the month's that are used.
        wait: String(name).includes("quota")
          ? null
          : Math.max(1, Number(answer.headers.get("retry-after")) || 1) * 1000,
      };
    console.error("Resend refused an email.", status);
    return {
      refused:
        typeof message === "string"
          ? message
          : `The mail service refused it (${status}).`,
      status,
      wait: null,
    };
  }
}

// What there is only so much of: what is counted by the day for every address
// together, in one object, and each user's one address, in one of their own,
// named for their cloud, which outlives it.
export class Allowance extends DurableObject<Env> {
  // Claims a name for this user, who has one for good. Settles with the one
  // they have then, or null when this one is another's.
  claim(name: string, secret: string) {
    const { kv } = this.ctx.storage;
    return this.ctx.blockConcurrencyWhile(async () => {
      const had = kv.get<string>("name");
      // One that was being claimed when this stopped may not be had.
      if (
        had &&
        had !== name &&
        (await this.env.MAILBOXES.getByName(had).owner()) !== null
      )
        return had;
      kv.put("name", name);
      if (await this.env.MAILBOXES.getByName(name).claim(secret)) return name;
      kv.delete("name");
      return null;
    });
  }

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

  // What was held for some that didn't come to be.
  give(kind: string, amount: number) {
    this.ctx.storage.sql.exec(
      "UPDATE counts SET count = max(0, count - ?) WHERE kind = ?",
      amount,
      kind,
    );
  }
}
