import { createHash, randomBytes } from "node:crypto";
import { extname, join } from "node:path";

import { nameFault } from "../../../shared/features/email";
import type { FeatureHost } from "../../features";
import { MaybeSent } from "../../plugins";
import { relay } from "../../relay";
import { collectResend, sendResend } from "./resend";
import { wordsOf } from "./words";

// The bots' email address, at the relay (relay/src/mail.ts), and their mail,
// kept in the folder the bots share: each as it came, and what is read and
// searched of it as JSON.

// A mail, as it is kept in email/<id>.json, its id its day and a hash, so
// they go by the day.
export type Mail = {
  id: string;
  at: number;
  // Sent from here, rather than come.
  sent: boolean;
  from: { address: string; name: string };
  to: string[];
  cc: string[];
  // Of one sent from here, whom nobody else may know of.
  bcc: string[];
  // Which of the address's own names it came to, and whom its sender has a
  // reply go to, when not themselves.
  named: string[];
  replyTo: string[];
  subject: string;
  text: string;
  // The sender's domain vouches for it (DMARC).
  authenticated: boolean;
  // Its Message-ID, and those it answers.
  messageId: string | null;
  references: string[];
  files: { name: string; size: number; type: string }[];
};

// Who the bots are, and the secret that says so, which every server of the
// user's has, sealed: the relay's, or the user's own Resend API key for an
// address of theirs that Resend receives at (`resend`, with when it was
// linked: mail that came before is not theirs to take).
const addressFile = "email/address.json";
const secretFile = "email.sealed";
// The Resend key, apart, so it never stands for the relay's secret.
const resendFile = "email.resend.sealed";
type Address = { address: string; name: string; resend?: { since: number } };

const isMail = (file: string) =>
  /^email\/\d{4}-\d\d-\d\d-[\da-f]{10}\.json$/.test(file);
export const fileOf = (id: string) => `email/${id}.json`;
const wholeOf = (host: FeatureHost, id: string) =>
  join(host.shared.folder, `${id}.eml`);

// The mail that came, by id, oldest first, and when bots marked it done:
// every bot is told of the rest until one does. Each only grows, so servers
// that change them at once merge them (`mergeOpen`), in one order whichever
// merged; mail is forgotten a while after it was marked done, as no older
// write brings it back by then.
export const openFile = "email/open.json";
type Open = { ids: string[]; done: Record<string, number> };
const none: Open = { done: {}, ids: [] };
const forgetMs = 90 * 24 * 60 * 60_000;
const tidy = ({ done, ids }: Open): Open => {
  const since = Date.now() - forgetMs;
  return {
    done: Object.fromEntries(
      Object.entries(done)
        .filter(([, at]) => at >= since)
        .sort(([one], [other]) => (one < other ? -1 : 1)),
    ),
    ids: [...new Set(ids)].filter((id) => !(id in done)).sort(),
  };
};
export const mergeOpen = (older: Open, newer: Open): Open => {
  const done = { ...older.done };
  for (const [id, at] of Object.entries(newer.done))
    done[id] = Math.min(done[id] ?? at, at);
  return tidy({ done, ids: [...older.ids, ...newer.ids] });
};
export const openOf = async (host: FeatureHost) =>
  tidy(await host.shared.read<Open>(openFile, none)).ids;
// Marks mail done, and settles with which of it was open.
export const markDone = async (host: FeatureHost, ids: string[]) => {
  let marked: string[] = [];
  await host.shared.update<Open>(openFile, none, (open) => {
    marked = ids.filter((id) => open.ids.includes(id) && !(id in open.done));
    const now = Date.now();
    return tidy({
      done: {
        ...open.done,
        ...Object.fromEntries(marked.map((id) => [id, now])),
      },
      ids: open.ids,
    });
  });
  return marked;
};

// Whether there is an address, known at once.
export const claimed = (host: FeatureHost) =>
  host.shared.list().includes(addressFile);
export const addressOf = async (host: FeatureHost) =>
  claimed(host) ? host.shared.read<Address | null>(addressFile, null) : null;

// The mail kept, by id, the newest first.
export const idsOf = (host: FeatureHost) =>
  host.shared
    .list()
    .filter(isMail)
    .map((file) => file.slice("email/".length, -".json".length))
    .sort()
    .reverse();
export const mailOf = (host: FeatureHost, id: string) =>
  host.shared.read<Mail | null>(fileOf(id), null);

const unreached = "Multibots' mail service can't be reached. Try again.";
const ask = (
  host: FeatureHost,
  path: string,
  {
    asUser = false,
    method = "GET",
    secret,
    ...init
  }: RequestInit & { asUser?: boolean; secret?: string } = {},
) =>
  fetch(`${relay}/mail${path}`, {
    ...init,
    headers: {
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      // Multibots Cloud has no address of its own to be told from others by.
      ...(host.sleeps ? { "x-cloud": host.id } : {}),
      ...(asUser ? host.asUser({ method, path: `/mail${path}` }) : {}),
    },
    method,
    signal: AbortSignal.timeout(120_000),
  });
// The fields of an answer, none for one that isn't a JSON object.
const fieldsOf = async (got: Response): Promise<Record<string, unknown>> => {
  const body: unknown = await got.json().catch(() => null);
  return body && typeof body === "object"
    ? (body as Record<string, unknown>)
    : {};
};
// Why the relay turned something down.
const refusal = (body: Record<string, unknown>, status: number) =>
  typeof body.error === "string"
    ? body.error
    : `Multibots' mail service answered ${status}.`;
// What the relay says, or why not.
const said = async <T>(answer: Promise<Response>) => {
  const got = await answer.catch(() => {
    throw new Error(unreached);
  });
  const body = await fieldsOf(got);
  if (!got.ok) throw new Error(refusal(body, got.status));
  return body as T;
};

// Where a new address would be, null until there is such a place, and why the
// user can't claim one, or null: it is on for some of the users of Multibots
// Cloud, which is what the relay knows a user by.
export const opening = async (host: FeatureHost) => {
  const { allowed, domain } = await said<{
    allowed: boolean;
    domain: string | null;
  }>(ask(host, "", { asUser: true }));
  return {
    closed: !domain
      ? "Email addresses aren't open yet"
      : allowed
        ? null
        : host.asUser({ method: "GET", path: "/mail" })
          ? "Email addresses are in private testing, and aren't on for you yet"
          : "Email addresses are in private testing with Multibots Cloud: turn it on first",
    domain,
  };
};
const mustBeOpen = async (host: FeatureHost) => {
  const { closed } = await opening(host);
  if (closed) throw new Error(`${closed}.`);
};

// What an address of this name would be, once it is sure it can be had.
export const free = async (host: FeatureHost, name: string) => {
  const fault = nameFault(name);
  if (fault) throw new Error(fault);
  await mustBeOpen(host);
  const { address, free } = await said<{ address: string; free: boolean }>(
    ask(host, `/${name}`),
  );
  if (!free) throw new Error(`${address} is taken.`);
  return address;
};

// Makes an address the bots', unless they have one: settles with theirs.
const settle = async (host: FeatureHost, address: Address) => {
  const had = await host.shared.update<Address | null>(
    addressFile,
    null,
    (held) => held ?? address,
  );
  if (had?.address !== address.address)
    throw new Error(`Your bots have an address already: ${had?.address}.`);
  return had;
};

// Claims the user's one address. Its secret is kept before it is asked for,
// and stays the same until one is had, so one that was claimed with no word
// of it coming back is had by asking again.
export const claim = async (host: FeatureHost, name: string) => {
  const held = await addressOf(host);
  if (held) {
    if (held.name === name) return held;
    throw new Error(`Your bots have an address already: ${held.address}.`);
  }
  const fault = nameFault(name);
  if (fault) throw new Error(fault);
  await mustBeOpen(host);
  // An address linked meanwhile is the bots' instead.
  const linked = await addressOf(host);
  if (linked)
    throw new Error(`Your bots have an address already: ${linked.address}.`);
  const { secret } = await host.shared.update<{ secret: string }>(
    secretFile,
    { secret: "" },
    (kept) =>
      kept.secret ? kept : { secret: randomBytes(32).toString("base64url") },
  );
  const { address } = await said<{ address: string }>(
    ask(host, `/${name}`, { asUser: true, method: "PUT", secret }),
  );
  return settle(host, { address, name });
};

const holding = async (host: FeatureHost) => {
  const held = await addressOf(host);
  if (!held) return null;
  const { secret } = await host.shared.read(
    held.resend ? resendFile : secretFile,
    { secret: "" },
  );
  return { ...held, secret };
};
export type Held = NonNullable<Awaited<ReturnType<typeof holding>>>;

// Makes an address at Resend the bots', with the key that has its mail, or
// gives the one they have a new key.
export const link = async (
  host: FeatureHost,
  secret: string,
  address: Address,
) => {
  const held = await addressOf(host);
  if (held && !(held.resend && held.address === address.address))
    throw new Error(`Your bots have an address already: ${held.address}.`);
  // Its key, once it is surely the bots' address.
  const linked = held ?? (await settle(host, address));
  await host.shared.write(resendFile, { secret });
  return linked;
};

// The words kept of one mail: more is in the mail as it came.
const mostWords = 200_000;
const clip = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}\n[cut short]` : text;

const read = async (whole: Uint8Array) => {
  const { default: PostalMime } = await import("postal-mime");
  return PostalMime.parse(whole);
};
type Parsed = Awaited<ReturnType<typeof read>>;
// A mail as it came, read; of one sent from here, only its words are kept.
export const parsed = async (host: FeatureHost, { id, sent }: Mail) => {
  if (sent)
    throw new Error(
      "The files of mail sent from here aren't kept with it. Attach them from your folder.",
    );
  const whole = await host.disk.readFile(wholeOf(host, id)).catch(() => null);
  if (!whole) throw new Error(`${host.name} doesn't have that email's files.`);
  return read(whole);
};

// One to pass on, as it came, or null for one sent from here that is its words
// alone.
export const passedOn = async (host: FeatureHost, mail: Mail) =>
  mail.sent && !mail.files.length ? null : parsed(host, mail);

// A file's name that any computer takes, in the folder it is put in.
const nameOf = (said: string | null, index: number) => {
  const clean = (said ?? "")
    .slice(-1000)
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\0-\x1f]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  const type = extname(clean).slice(0, 20);
  let stem = clean.slice(0, clean.length - extname(clean).length).slice(0, 200);
  while (Buffer.byteLength(stem) > 200) stem = stem.slice(0, -1);
  return stem ? `${stem}${type}` : `file ${index + 1}${type}`;
};

const addresses = (list: Parsed["to"] = []) =>
  list
    .flatMap((each) => each.group ?? [each])
    .map(({ address }) => address.toLowerCase())
    .filter(Boolean);
export const messageIds = (text = "") =>
  (text.match(/<[^\s<>]+>/g) ?? []).slice(-20);
export const attached = ({ attachments }: Parsed) =>
  attachments.map(({ content, contentId, filename, mimeType }, index) => ({
    cid: contentId?.replace(/^<|>$/g, "") ?? null,
    data:
      typeof content === "string"
        ? Buffer.from(content)
        : Buffer.from(content as Uint8Array),
    name: nameOf(filename, index),
    type: mimeType || "application/octet-stream",
  }));

// What the relay says of a mail that waits there (`Waiting`,
// relay/src/mailbox.ts).
type Waiting = {
  id: string;
  at: number;
  size: number;
  from: string;
  to: string[];
  authenticated: boolean;
};

const keep = async (
  host: FeatureHost,
  waiting: Waiting,
  secret: string,
  name: string,
): Promise<Mail> => {
  const answer = await ask(host, `/${name}/${waiting.id}`, { secret });
  if (!answer.ok)
    throw new Error(`The relay answered ${answer.status} for a mail.`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (bytes.byteLength !== waiting.size)
    throw new Error("An email was cut short on its way from the relay.");
  return kept(host, waiting, bytes);
};

// A mail as it came, kept in the folder the bots share, and what is read of
// it.
export const kept = async (
  host: FeatureHost,
  waiting: Omit<Waiting, "size">,
  bytes: Uint8Array,
): Promise<Mail> => {
  const { at, id } = waiting;
  await host.disk.mkdir(host.shared.folder, { recursive: true });
  await host.disk.writeFile(wholeOf(host, id), bytes);
  await host.shared.scan();
  const mail: Mail = {
    at,
    authenticated: false,
    bcc: [],
    cc: [],
    files: [],
    from: { address: waiting.from, name: "" },
    id,
    messageId: null,
    named: waiting.to,
    references: [],
    replyTo: [],
    sent: false,
    subject: "",
    text: "[This email can't be read.]",
    to: waiting.to,
  };
  let whole: Parsed;
  try {
    whole = await read(bytes);
  } catch {
    return mail;
  }
  const { addressParser } = await import("postal-mime");
  const senders = whole.headers
    .filter(({ key }) => key === "from")
    .flatMap(({ value }) => addressParser(value, { flatten: true }));
  const from = whole.from?.address?.toLowerCase();
  return {
    ...mail,
    // Vouched for as whom it says it is from here, and no one beside.
    authenticated:
      waiting.authenticated && from === waiting.from && senders.length === 1,
    cc: addresses(whole.cc),
    files: attached(whole).map(({ data, name, type }) => ({
      name,
      size: data.byteLength,
      type,
    })),
    from: {
      address: from ?? waiting.from,
      name: whole.from?.name ?? "",
    },
    messageId: messageIds(whole.messageId)[0] ?? null,
    references: messageIds(whole.references ?? whole.inReplyTo),
    replyTo: addresses(whole.replyTo),
    subject: clip(whole.subject ?? "", 1000),
    text: clip(
      whole.text?.trim() ? whole.text : wordsOf(whole.html ?? "", mostWords),
      mostWords,
    ),
    to: addresses(whole.to),
  };
};

// Takes the mail that waits at the relay, each gone from there once every
// server online keeps it and the routines that wait for it have it: again
// from the start otherwise, next time.
const collect = async (host: FeatureHost) => {
  const held = await holding(host);
  if (!held) return;
  if (held.resend) return collectResend(host, held);
  const { name, secret } = held;
  const { mail } = await said<{ mail: Waiting[] }>(
    ask(host, `/${name}`, { secret }),
  );
  let failure: unknown = null;
  for (const waiting of mail) {
    // One larger than this server takes waits there for one that takes it.
    if (!isMail(fileOf(waiting.id)) || waiting.size > host.largest) continue;
    try {
      await arrived(host, waiting.id, () => keep(host, waiting, secret, name));
      await ask(host, `/${name}/${waiting.id}`, { method: "DELETE", secret });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
};

// Keeps a mail that came, unless it is kept already, and starts the routines
// that wait for it: again, harmlessly, for one taken before that failed on
// the way.
export const arrived = async (
  host: FeatureHost,
  id: string,
  take: () => Promise<Mail>,
) => {
  const before = await mailOf(host, id);
  const came = before ?? (await take());
  // Open before it is kept, so mail kept is never left out of it.
  if (!before)
    await host.shared.update<Open>(openFile, none, (open) =>
      open.ids.includes(came.id) || came.id in open.done
        ? open
        : { ...open, ids: [...open.ids, came.id] },
    );
  if (!(await host.shared.write(fileOf(came.id), came)))
    throw new Error("A server didn't get an email; it is taken again.");
  await host.fire({
    at: came.at,
    id: came.id,
    items: [
      {
        authenticated: came.authenticated,
        cc: came.cc,
        files: came.files.map(({ name }) => name),
        from: came.from.address,
        id: came.id,
        name: came.from.name,
        named: came.named,
        subject: came.subject,
        text: clip(came.text, 20_000),
        to: came.to,
      },
    ],
    on: "email",
  });
};

// Silence this long means the connection died, as it does when the computer
// sleeps, though nothing closed it.
const silentMs = 75_000;
// How often a server that keeps no connection looks, and one whose mail
// Resend has, which says nothing when mail comes.
const lookMs = 5 * 60_000;
const resendMs = 60_000;

// Takes the mail as it comes, on the one server that does: by a connection
// the relay says so on, or by looking now and then.
export class Inbox {
  private socket: { heard: number; socket: WebSocket } | null = null;
  // It is to be looked whether mail waits, and it is being.
  private due = false;
  private taking: Promise<void> | null = null;
  // Why it failed, said once.
  private failed = "";
  // When it last looked, on a server that keeps no connection.
  private looked = 0;
  // Its mail is at Resend.
  private resend = false;
  // How often it looks: a server that sleeps looks as seldom with Resend.
  private get every() {
    return this.resend && !this.host.sleeps ? resendMs : lookMs;
  }

  constructor(private readonly host: FeatureHost) {}

  // When such a server looks next, however often it wakes before.
  next(now: number) {
    return this.host.leads() && claimed(this.host)
      ? Math.max(now, this.looked + this.every)
      : null;
  }

  // Every 15 seconds.
  async look() {
    const held = this.host.leads() ? await holding(this.host) : null;
    if (!held) return this.close();
    this.resend = Boolean(held.resend);
    if (this.host.sleeps || this.resend) {
      if (this.resend) this.close();
      const now = Date.now();
      if (now < this.looked + this.every) return;
      this.looked = now;
      this.due = true;
    } else if (this.socket && Date.now() - this.socket.heard < silentMs) {
      if (this.socket.socket.readyState === WebSocket.OPEN)
        this.socket.socket.send("ping");
    } else this.open(held.name, held.secret);
    if (this.due) await this.take();
  }

  private open(name: string, secret: string) {
    this.close();
    // Node's WebSocket takes headers, which the DOM's type knows nothing of.
    const socket = new WebSocket(
      `${relay.replace(/^http/, "ws")}/mail/${name}`,
      {
        headers: { authorization: `Bearer ${secret}` },
      } as unknown as string[],
    );
    const mine = { heard: Date.now(), socket };
    this.socket = mine;
    socket.onmessage = ({ data }) => {
      mine.heard = Date.now();
      if (data !== "mail") return;
      this.due = true;
      // What fails is tried again, and said, at the next look.
      void this.take().catch(() => {});
    };
    // Opened again at the next look.
    socket.onclose = () => {
      if (this.socket === mine) this.socket = null;
    };
    socket.onerror = () => {};
  }

  // Takes what waits, and again if more came meanwhile.
  private take() {
    this.taking ??= (async () => {
      try {
        while (this.due) {
          this.due = false;
          await collect(this.host);
        }
        this.failed = "";
      } catch (error) {
        this.due = true;
        const why = String(error);
        if (why === this.failed) return;
        this.failed = why;
        throw error;
      } finally {
        this.taking = null;
      }
    })();
    return this.taking;
  }

  close() {
    const { socket } = this;
    this.socket = null;
    socket?.socket.close();
  }
}

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A letter, as a tool writes it or a draft was left.
export type Letter = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  files: { data: Buffer; name: string; type: string }[];
  with: Along;
};
// What it needs beside its words: the alias it is from, the mail it answers
// and the one it passes on, by their ids.
export type Along = {
  alias: string | null;
  reply: string | null;
  forward: string | null;
};

// Has the relay send a letter, and says whom it went to.
const relayed = async (
  host: FeatureHost,
  held: Held,
  whole: object,
  key: string,
) => {
  let answer: Response;
  try {
    answer = await ask(host, `/${held.name}`, {
      body: JSON.stringify({ ...whole, key }),
      method: "POST",
      secret: held.secret,
    });
  } catch {
    throw new MaybeSent(unreached);
  }
  const body = await fieldsOf(answer);
  const result = body as {
    failed?: string[];
    sent?: string[];
    skipped?: string[];
    why?: string;
  };
  if (!answer.ok || !Array.isArray(result.sent)) {
    const said = refusal(body, answer.status);
    // One taken whose answer can't be read may have gone too.
    throw answer.ok || answer.status >= 500
      ? new MaybeSent(said)
      : new Error(said);
  }
  return result as typeof result & { sent: string[] };
};

// Sends a letter from the address. `asked` is the same for the same letter,
// and one sent twice goes once. Settles with what the bot is told.
export const deliver = async (
  host: FeatureHost,
  asked: string,
  letter: Letter,
) => {
  const held = await holding(host);
  if (!held) throw new Error("Your bots have no email address.");
  const { alias, forward, reply } = letter.with;
  const answered = reply ? await mailOf(host, reply) : null;
  if (reply && !answered) throw new Error("The email it answers is gone.");
  let text = letter.body;
  let html: string | null = null;
  const files: {
    cid: string | null;
    data: Buffer;
    name: string;
    type: string;
  }[] = letter.files.map((file) => ({ ...file, cid: null }));
  if (forward) {
    const mail = await mailOf(host, forward);
    if (!mail) throw new Error("The email it forwards is gone.");
    const whole = await passedOn(host, mail);
    const head = [
      "---------- Forwarded message ----------",
      `From: ${mail.from.name ? `${mail.from.name} ` : ""}<${mail.from.address}>`,
      `Date: ${new Date(mail.at).toUTCString()}`,
      `Subject: ${mail.subject}`,
      `To: ${mail.to.join(", ")}`,
    ];
    const lines = (all: string[]) =>
      all.map((line) => escaped(line)).join("<br>");
    if (whole?.html)
      html = `${text ? `<p>${lines(text.split("\n"))}</p>` : ""}<p>${lines(head)}</p>${whole.html}`;
    text = `${text ? `${text}\n\n` : ""}${head.join("\n")}\n\n${whole?.text ?? mail.text}`;
    if (whole) files.push(...attached(whole));
  }
  const whole = {
    alias,
    bcc: letter.bcc,
    cc: letter.cc,
    files: files.map(({ data, ...file }) => ({
      ...file,
      data: data.toString("base64"),
    })),
    html,
    references: answered
      ? [
          ...answered.references,
          ...(answered.messageId ? [answered.messageId] : []),
        ]
      : [],
    subject: letter.subject,
    text,
    to: letter.to,
  };
  const key = createHash("sha256")
    .update(JSON.stringify([asked, whole]))
    .digest("hex");
  const from = alias ? held.address.replace("@", `+${alias}@`) : held.address;
  const { failed, sent, skipped, why } = held.resend
    ? { sent: await sendResend(held.secret, from, whole, key) }
    : await relayed(host, held, whole, key);
  const now = Date.now();
  const went = (to: string[]) =>
    to.filter((each) => sent.includes(each.toLowerCase()));
  const id = `${new Date(now).toISOString().slice(0, 10)}-${key.slice(0, 10)}`;
  await host.shared.write(fileOf(id), {
    at: now,
    authenticated: true,
    bcc: went(letter.bcc),
    cc: went(letter.cc),
    files: files.map(({ data, name, type }) => ({
      name,
      size: data.byteLength,
      type,
    })),
    from: { address: from, name: "" },
    id,
    messageId: null,
    named: [],
    references: whole.references,
    replyTo: [],
    sent: true,
    subject: letter.subject,
    text: clip(text, mostWords),
    to: went(letter.to),
  } satisfies Mail);
  return [
    `Sent from ${from} to ${sent.join(", ")}.`,
    skipped?.length
      ? `Skipped ${skipped.join(", ")}: their mail bounced, or they asked for no more. Tell the user.`
      : "",
    failed?.length
      ? `Not sent to ${failed.join(", ")}: ${why} Tell the user.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
};
