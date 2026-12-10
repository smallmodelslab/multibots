import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  Draft,
  DraftOutcome,
  ImessageState,
} from "@wrkrsh/multibots-runtime";
import { installFolder } from "@wrkrsh/multibots-runtime/install";
import { logError } from "./log";

// The user's Messages on this Mac, which its bots search and read, and from
// which the texts they approve are sent. Both go through a small app of its
// own, Multibots Messages (src/messages-app), which alone has what macOS asks
// the user for: Full Disk Access to read Messages' database, and leave to
// send from Messages. The runtime has neither, as its bots' shells would
// have them too. Nothing here runs until the user allows it in Settings.
//
// A text is sent once: the Mac that sends it keeps each by its message's id,
// claimed before Messages has it, so asked again, as when its answer was
// lost, it answers what came of it, and one it stopped in the middle of is
// looked for in Messages and never sent again.

const bundle = "Multibots Messages.app";
// MULTIBOTS_MESSAGES names another program that answers as it does, for
// development.
const override = process.env.MULTIBOTS_MESSAGES;

// The app beside the runtime's release.
const released = (folder: string) => join(folder, bundle);
const programOf = (app: string) =>
  join(app, "Contents", "MacOS", "Multibots Messages");

const allowFirst =
  "Multibots isn't allowed to send from Messages. Allow it in Settings on that Mac.";
// How long after the user pressed Send a Mac that was away still sends it.
const approvalMs = 10 * 60_000;
// A text asked about again is no older than this.
const keepMs = 30 * 24 * 3_600_000;

// AppleScript's errors: no such conversation or person, and not allowed by
// the user.
const noSuchObject = -1728;
const notAllowed = -1743;
// What AppleScript fails with before Messages has the text: not allowed, no
// such conversation or person, not handled, or Messages not open.
const unsentCodes = new Set([
  notAllowed,
  noSuchObject,
  -1744,
  -1719,
  -1708,
  -600,
  -10814,
]);

// Apple counts from 2001, Messages in nanoseconds.
const epoch = 978_307_200;
const toApple = (ms: number) => (ms / 1000 - epoch) * 1e9;
const toMs = (seconds: number) => (seconds + epoch) * 1000;
const seconds = (column: string) => `${column} / 1000000000.0`;

type Access = {
  reads: boolean;
  sends: "allowed" | "denied" | "unasked" | "unknown";
};

type Saved = {
  // The user let bots read and send.
  on: boolean;
  // Messages last let the app send, which macOS says only while it is open.
  sends: boolean;
  // The texts sent or being sent, by their messages' ids, each as approved
  // when.
  texts: {
    [id: string]: Omit<DraftOutcome, "state"> & {
      state: DraftOutcome["state"] | "sending";
      approvedAt: number;
    };
  };
};

type Contact = { name: string; address: string };

export type Conversation = {
  // Its id in Messages.
  id: string;
  name: string;
  // Everyone in it but the user.
  people: { name: string; address: string }[];
  group: boolean;
  last: Text | null;
};
export type Text = {
  at: number;
  // The user, or who sent it by name.
  from: string;
  text: string;
  attachments: string[];
  // Messages couldn't deliver it.
  undelivered: boolean;
};
// Who a text goes to.
export type Recipient = Pick<Draft, "address" | "chat" | "to">;

const digits = (address: string) => address.replace(/\D/g, "");
const isPhone = (address: string) => /^\+?[\d\s().-]{3,}$/.test(address.trim());
const isEmail = (address: string) => /^\S+@\S+\.\S+$/.test(address.trim());
// A number written with its country's code and one without are the same.
const samePhone = (a: string, b: string) => {
  const [short, long] = [digits(a), digits(b)]
    .map((number) => number.replace(/^0+/, ""))
    .sort((x, y) => x.length - y.length) as [string, string];
  return short === long || (short.length >= 8 && long.endsWith(short));
};
const sameAddress = (a: string, b: string) =>
  isPhone(a) && isPhone(b)
    ? samePhone(a, b)
    : a.trim().toLowerCase() === b.trim().toLowerCase();
const listed = (names: string[]) => new Intl.ListFormat("en").format(names);
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const contactsSql = `
  SELECT ZFIRSTNAME AS first, ZLASTNAME AS last, ZORGANIZATION AS company, ZFULLNUMBER AS address
  FROM ZABCDPHONENUMBER JOIN ZABCDRECORD ON ZABCDRECORD.Z_PK = ZABCDPHONENUMBER.ZOWNER
  UNION ALL
  SELECT ZFIRSTNAME, ZLASTNAME, ZORGANIZATION, ZADDRESS
  FROM ZABCDEMAILADDRESS JOIN ZABCDRECORD ON ZABCDRECORD.Z_PK = ZABCDEMAILADDRESS.ZOWNER`;

// Messages as people wrote them: no reactions, nor what a group says of
// itself, such as who left.
const written =
  "message.item_type = 0 AND ifnull(message.associated_message_type, 0) NOT BETWEEN 2000 AND 3999";
const textColumns = `
  said(message.text, message.attributedBody) AS text,
  message.is_from_me AS mine,
  message.error AS error,
  ${seconds("message.date")} AS at,
  handle.id AS sender,
  (SELECT group_concat(ifnull(attachment.transfer_name, 'a file'), char(10))
    FROM attachment JOIN message_attachment_join ON attachment.ROWID = attachment_id
    WHERE message_id = message.ROWID) AS attachments`;
type TextRow = {
  text: string;
  mine: number;
  error: number;
  at: number;
  sender: string | null;
  attachments: string | null;
};

// Someone's texts over SMS and iMessage are two conversations of one
// identifier, read as one; its id is the newest's.
const conversationsSql = `
  WITH newest AS (
    SELECT chat.guid AS id, chat.chat_identifier AS identifier,
      chat.display_name AS name, chat.style AS style,
      chat_message_join.message_id AS message,
      MAX(chat_message_join.message_date) AS latest
    FROM chat JOIN chat_message_join ON chat_message_join.chat_id = chat.ROWID
    GROUP BY chat.chat_identifier
  )
  SELECT newest.id, newest.identifier, newest.name, newest.style,
    (SELECT group_concat(DISTINCT people.id) FROM chat
      JOIN chat_handle_join ON chat_handle_join.chat_id = chat.ROWID
      JOIN handle AS people ON people.ROWID = chat_handle_join.handle_id
      WHERE chat.chat_identifier = newest.identifier) AS people,
    ${textColumns}
  FROM newest JOIN message ON message.ROWID = newest.message
    LEFT JOIN handle ON handle.ROWID = message.handle_id
  ORDER BY newest.latest DESC`;
type ConversationRow = TextRow & {
  id: string;
  identifier: string;
  name: string | null;
  style: number;
  people: string | null;
};
const groupStyle = 43;

// The messages of a conversation (its id, or null for every one) before a
// time that hold a text (null for any), the newest first.
const textsSql = `
  SELECT DISTINCT message.ROWID AS row, chat.chat_identifier AS identifier, ${textColumns}
  FROM message
    JOIN chat_message_join ON chat_message_join.message_id = message.ROWID
    JOIN chat ON chat.ROWID = chat_message_join.chat_id
    LEFT JOIN handle ON handle.ROWID = message.handle_id
  WHERE (?1 IS NULL OR chat.chat_identifier =
      (SELECT chat_identifier FROM chat WHERE guid = ?1))
    AND message.date < ?2
    AND ${written}
    AND (?3 IS NULL OR holds(said(message.text, message.attributedBody), ?3))
  ORDER BY message.date DESC LIMIT ?4`;

// A text the user's own Messages has since a time, to who it was sent to.
const sentSql = `
  SELECT message.error AS error, message.is_delivered AS delivered
  FROM message
    JOIN chat_message_join ON chat_message_join.message_id = message.ROWID
    JOIN chat ON chat.ROWID = chat_message_join.chat_id
  WHERE message.is_from_me = 1 AND message.date >= ?1
    AND said(message.text, message.attributedBody) = ?2
    AND (chat.guid = ?3 OR chat.chat_identifier = ?4)
  ORDER BY message.date DESC LIMIT 1`;

export class Imessage {
  private saved: Saved = { on: false, sends: false, texts: {} };
  private readonly file: string;
  private saving: Promise<void> = Promise.resolve();
  private current: ImessageState = "none";
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  // Whether it may send is known once it has begun.
  private began: Promise<void> | null = null;
  // The app as it runs, once it is where its permissions stay.
  private program: string | null = null;
  // The app didn't answer when last asked, logged once.
  private failing = false;
  // macOS is asking the user whether it may send.
  private asking: Promise<void> | null = null;
  private readonly sending = new Map<string, Promise<DraftOutcome>>();
  private people: { at: number; contacts: Promise<Contact[]> } | null = null;

  constructor(
    home: string,
    // The folder of the runtime's release, with the app in it.
    private readonly folder: string,
    private readonly onChange: () => void,
  ) {
    this.file = join(home, "imessage.json");
  }

  state() {
    return this.current;
  }

  start() {
    return (this.began = this.begin());
  }

  private async begin() {
    if (
      process.platform !== "darwin" ||
      !(override ?? existsSync(released(this.folder)))
    )
      return;
    this.saved = await readFile(this.file, "utf8").then(
      (text) => JSON.parse(text) as Saved,
      () => this.saved,
    );
    await this.poll();
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  // One at a time, each what is saved by then.
  private save() {
    return (this.saving = this.saving.catch(() => {}).then(() => this.write()));
  }

  private async write() {
    const old = Date.now() - keepMs;
    for (const [id, text] of Object.entries(this.saved.texts))
      if (text.at < old) delete this.saved.texts[id];
    await writeFile(`${this.file}.new`, JSON.stringify(this.saved), {
      mode: 0o600,
    });
    await rename(`${this.file}.new`, this.file);
  }

  // The app runs from a place of its own among what is installed, which its
  // entry in System Settings names, and where each release renews it.
  private async install() {
    if (override) return override;
    const app = released(installFolder());
    const program = programOf(app);
    const [has, newest] = await Promise.all([
      readFile(program).catch(() => null),
      readFile(programOf(released(this.folder))),
    ]);
    if (!has?.equals(newest)) {
      const fresh = `${app}.new`;
      await rm(fresh, { force: true, recursive: true });
      await mkdir(dirname(app), { recursive: true });
      await cp(released(this.folder), fresh, { recursive: true });
      await rm(app, { force: true, recursive: true });
      await rename(fresh, app);
    }
    return program;
  }

  private async ask<T>(request: object, timeout = 30_000) {
    const program = (this.program ??= await this.install());
    const line = await new Promise<string>((done, fail) => {
      const child = execFile(
        program,
        { maxBuffer: 64 * 1024 * 1024, timeout },
        (error, stdout) => (error ? fail(error) : done(stdout)),
      );
      child.stdin!.on("error", () => {});
      child.stdin!.end(JSON.stringify(request));
    });
    const answer = JSON.parse(line) as T & {
      error?: string;
      code?: number | null;
    };
    if (answer.error !== undefined)
      throw Object.assign(new Error(answer.error), {
        answered: true,
        code: answer.code ?? null,
      });
    return answer;
  }

  private query<T>(
    database: "messages" | "contacts",
    sql: string,
    params: (string | number | null)[] = [],
  ) {
    return this.ask<{ rows: T[] }>(
      { database, params, sql, type: "query" },
      60_000,
    ).then(({ rows }) => rows);
  }

  // What macOS lets the app do, asked often until it is all it needs.
  private async poll() {
    if (this.closed) return;
    const state = this.saved.on
      ? await this.check().catch((error: unknown): ImessageState => {
          if (!this.failing)
            logError("imessage", "Multibots Messages didn't answer.", {
              error,
            });
          this.failing = true;
          return "needsDisk";
        })
      : "off";
    if (this.closed) return;
    if (state !== this.current) {
      this.current = state;
      this.onChange();
    }
    if (this.timer) clearTimeout(this.timer);
    if (state !== "off")
      this.timer = setTimeout(
        () => void this.poll(),
        state === "ready" ? 60_000 : 5_000,
      );
  }

  private async check(): Promise<ImessageState> {
    const { reads, sends } = await this.ask<Access>({ type: "access" });
    this.failing = false;
    if (sends !== "unknown" && (sends === "allowed") !== this.saved.sends) {
      this.saved.sends = sends === "allowed";
      await this.save();
    }
    if (!reads) return "needsDisk";
    if (this.saved.sends) return "ready";
    // It could not read until now: macOS asks the user about sending next.
    if (this.current === "needsDisk") this.askToSend();
    return "needsMessages";
  }

  // Has macOS ask the user whether the app may send from Messages, which
  // says no at once after a no before.
  private askToSend() {
    return (this.asking ??= this.ask<Pick<Access, "sends">>(
      { type: "ask" },
      10 * 60_000,
    )
      .then(async ({ sends }) => {
        this.saved.sends = sends === "allowed";
        await this.save();
        if (sends === "denied") openSettings("Privacy_Automation");
      })
      .catch(() => {})
      .finally(() => {
        this.asking = null;
        void this.poll();
      }));
  }

  // The user lets bots read and send, and is shown what macOS needs told.
  async allow() {
    if (this.current === "none" || this.current === "ready") return;
    if (!this.saved.on) {
      this.saved.on = true;
      await this.save();
      await this.poll();
    }
    if (this.current === "needsDisk") {
      // Having tried to read puts the app in the list; shown in the Finder
      // too, to drag there if it isn't.
      if (!override) run("open", ["-R", released(installFolder())]);
      openSettings("Privacy_AllFiles");
    } else if (this.current === "needsMessages") void this.askToSend();
  }

  // Whether bots read Messages now, and whether they write texts to send.
  reads() {
    return this.current === "needsMessages" || this.current === "ready";
  }

  private contacts() {
    if (!this.people || Date.now() - this.people.at > 5 * 60_000)
      this.people = {
        at: Date.now(),
        // Without them, people go by their numbers and addresses.
        contacts: this.query<{
          first: string | null;
          last: string | null;
          company: string | null;
          address: string | null;
        }>("contacts", contactsSql).then(
          (rows) =>
            rows.flatMap(({ address, company, first, last }) => {
              const name =
                [first, last].filter(Boolean).join(" ").trim() || company;
              return name && address ? [{ address, name }] : [];
            }),
          () => [],
        ),
      };
    return this.people.contacts;
  }

  // Who an address is in Contacts: no one when it may be two people's.
  private async names() {
    const contacts = await this.contacts();
    return (address: string) => {
      const found = new Set(
        contacts
          .filter((contact) => sameAddress(contact.address, address))
          .map(({ name }) => name),
      );
      return found.size === 1 ? [...found][0]! : address;
    };
  }

  private textOf(row: TextRow, name: (address: string) => string): Text {
    return {
      at: toMs(row.at),
      attachments: row.attachments?.split("\n") ?? [],
      from: row.mine ? "The user" : row.sender ? name(row.sender) : "Someone",
      text: row.text,
      undelivered: row.mine === 1 && row.error !== 0,
    };
  }

  private async all() {
    const [rows, name] = await Promise.all([
      this.query<ConversationRow>("messages", conversationsSql),
      this.names(),
    ]);
    return rows.map((row) => {
      const group = row.style === groupStyle;
      const addresses =
        row.people?.split(",") ?? (group ? [] : [row.identifier]);
      const people = addresses.map((address) => ({
        address,
        name: name(address),
      }));
      return {
        group,
        id: row.id,
        identifier: row.identifier,
        last: this.textOf(row, name),
        // A group goes by its name, which anyone in it may change, with who
        // is in it, so the user always reads who a text goes to.
        name:
          [group && row.name, listed(people.map((each) => each.name))]
            .filter(Boolean)
            .join(", with ") || row.identifier,
        people,
      };
    });
  }

  // The newest conversations, or those with someone, by name or address; and
  // who in Contacts goes by that.
  async conversations(
    person: string | null,
    limit: number,
  ): Promise<{ conversations: Conversation[]; contacts: Contact[] }> {
    const all = await this.all();
    if (person === null)
      return { contacts: [], conversations: all.slice(0, limit) };
    const is = ({ address, name }: Contact) =>
      plain(name).includes(plain(person)) || sameAddress(address, person);
    return {
      contacts: (await this.contacts()).filter(is).slice(0, limit),
      conversations: all
        .filter(
          ({ name, people }) =>
            plain(name).includes(plain(person)) || people.some(is),
        )
        .slice(0, limit),
    };
  }

  // A conversation's texts before a time, or those of any that hold a text,
  // the oldest first, each with its conversation.
  async texts({
    before,
    conversation,
    limit,
    search,
  }: {
    conversation: string | null;
    before: number;
    search: string | null;
    limit: number;
  }) {
    const all = await this.all();
    if (conversation !== null && !all.some(({ id }) => id === conversation))
      throw new Error(`No conversation has the id ${conversation}.`);
    const [rows, name] = await Promise.all([
      this.query<TextRow & { identifier: string }>("messages", textsSql, [
        conversation,
        toApple(before),
        search,
        limit,
      ]),
      this.names(),
    ]);
    return rows.reverse().map((row) => ({
      ...this.textOf(row, name),
      conversation: all.find(({ identifier }) => identifier === row.identifier),
    }));
  }

  // Who a conversation's id, a number or an email address is, as the user is
  // told it: the conversation they have with them, when there is one.
  async recipient(to: string): Promise<Recipient> {
    const all = await this.all();
    const found =
      all.find(({ id }) => id === to) ??
      all.find(
        ({ group, people }) =>
          !group && people.some(({ address }) => sameAddress(address, to)),
      );
    if (found)
      return {
        address: found.group ? null : (found.people[0]?.address ?? null),
        chat: found.id,
        to: found.name,
      };
    if (!isPhone(to) && !isEmail(to))
      throw new Error(
        `${to} is neither a conversation's id, a phone number nor an email address. Find theirs with read_imessages.`,
      );
    const address = isPhone(to) ? to.replace(/[^\d+]/g, "") : to.trim();
    return { address, chat: null, to: (await this.names())(address) };
  }

  // Sends a draft the user approved, once: asked again for the same approval,
  // or after it was sent, it answers what came of it.
  send(id: string, draft: Draft) {
    let sent = this.sending.get(id);
    if (!sent) {
      sent = this.sendOnce(id, draft).finally(() => this.sending.delete(id));
      this.sending.set(id, sent);
    }
    return sent;
  }

  private async sendOnce(id: string, draft: Draft): Promise<DraftOutcome> {
    const approvedAt = draft.at;
    const end = async (state: DraftOutcome["state"], error?: string) => {
      const outcome = { at: Date.now(), ...(error && { error }), state };
      this.saved.texts[id] = { ...outcome, approvedAt };
      await this.save();
      return outcome;
    };
    const known = this.saved.texts[id];
    // It stopped in the middle of sending it: Messages has it, or may.
    if (known?.state === "sending")
      return (await this.find(draft, known.at)) ? end("sent") : end("unsure");
    if (known && (known.state !== "failed" || known.approvedAt === approvedAt))
      return {
        at: known.at,
        ...(known.error && { error: known.error }),
        state: known.state,
      };
    if (Date.now() - approvedAt > approvalMs)
      return end(
        "failed",
        "The Mac that sends it was away when you pressed Send.",
      );
    await this.began;
    if (this.current !== "ready") return end("failed", allowFirst);
    const since = Date.now();
    this.saved.texts[id] = { approvedAt, at: since, state: "sending" };
    await this.save();
    const failure = await this.hand(draft);
    if (failure?.code === notAllowed) {
      void this.poll();
      return end("failed", allowFirst);
    }
    if (failure?.unsent) return end("failed", failure.message);
    // Messages says a text went before it knows, and may have one it failed
    // to say so of: looked for a moment.
    for (let tries = 0; tries < 8; tries += 1) {
      const row = await this.find(draft, since);
      if (row?.error)
        return end("failed", `Messages couldn't deliver it (${row.error}).`);
      if (row && (failure || row.delivered)) return end("sent");
      await new Promise((wait) => setTimeout(wait, 500));
    }
    return end(failure ? "unsure" : "sent");
  }

  // Hands a text to Messages. What it fails with says whether it surely
  // didn't go.
  private async hand(draft: Draft) {
    const { address, chat, text } = draft;
    const give = (to: { chat: string } | { address: string }) =>
      this.ask({ ...to, text, type: "send" }, 60_000).then(
        () => null,
        (error: Error & { answered?: true; code?: number | null }) => ({
          code: error.code,
          message: error.message,
          unsent:
            error.answered === true &&
            (error.code === null || unsentCodes.has(error.code!)),
        }),
      );
    const failure = await give(chat ? { chat } : { address: address! });
    // A conversation Messages no longer opens by its id still has someone.
    return failure?.code === noSuchObject && chat && address
      ? give({ address })
      : failure;
  }

  private async find({ address, chat, text }: Draft, since: number) {
    const [row] = await this.query<{
      error: number;
      delivered: number;
    }>("messages", sentSql, [
      toApple(since - 2_000),
      text,
      chat,
      address,
    ]).catch(() => []);
    return row ?? null;
  }
}

const run = (file: string, args: string[]) =>
  spawn(file, args, { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();

const openSettings = (pane: string) =>
  run("open", [
    `x-apple.systempreferences:com.apple.preference.security?${pane}`,
  ]);
