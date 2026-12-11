import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  Draft,
  DraftOutcome,
  ImessageState,
} from "@wrkrsh/multibots-runtime";
import {
  installFolder,
  messagesApp,
  verifyMessagesApp,
} from "@wrkrsh/multibots-runtime/install";
import { logError } from "./log";
import { RELEASE } from "./release";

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

// MULTIBOTS_MESSAGES names another program that answers as it does, for
// development: the app itself answers only a signed release.
const override = process.env.MULTIBOTS_MESSAGES;

// The app beside the runtime's release.
const released = (folder: string) => join(folder, messagesApp);
const programOf = (app: string) =>
  join(app, "Contents", "MacOS", "Multibots Messages");

const notImessage =
  "That group isn't on iMessage, and Multibots sends only over iMessage.";
const groupChanged =
  "That group's name or who is in it changed since this was written. Have it written again.";
const allowFirst =
  "Multibots isn't allowed to send from Messages. Allow it in Settings on that Mac.";
// How long after the user pressed Send a Mac that was away still sends it.
const approvalMs = 10 * 60_000;
// How long after a text was claimed Messages may still take it.
const attemptMs = 3 * 60_000;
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
    [id: string]: (DraftOutcome | Claim) & { approvedAt: number };
  };
};
// A text being handed to Messages since `at`, whose newest message then was
// `after`, for a conversation or an address.
type Claim = { state: "sending"; at: number; after: number; route: Route };
type Route = { chat: string } | { address: string };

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

const isPhone = (address: string) => /^\+?[\d\s().-]{3,}$/.test(address.trim());
const isEmail = (address: string) => /^\S+@\S+\.\S+$/.test(address.trim());
// Written with its country's code.
const hasCountry = (phone: string) => /^\s*(\+|00)/.test(phone);
// An address however it is written: a number's digits, without the zeros it
// is dialled with.
const bare = (address: string) =>
  isPhone(address)
    ? address.replace(/\D/g, "").replace(/^0+/, "")
    : address.trim().toLowerCase();
const same = (a: string, b: string) => bare(a) === bare(b);
// Whether a number may be another one written without its country's code.
// Numbers of two countries may end alike, so only may.
const mayBe = (long: string, short: string) =>
  isPhone(long) &&
  isPhone(short) &&
  !hasCountry(short) &&
  bare(short).length >= 8 &&
  bare(long).length > bare(short).length &&
  bare(long).endsWith(bare(short));
const alike = (a: string, b: string) =>
  same(a, b) || mayBe(a, b) || mayBe(b, a);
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

// What the newest message of a conversation, by any of its ids, went over:
// iMessage, SMS or RCS; and the id that has it.
const newestSql = `
  SELECT chat.guid AS id, message.service AS service
  FROM chat
    JOIN chat_message_join ON chat_message_join.chat_id = chat.ROWID
    JOIN message ON message.ROWID = chat_message_join.message_id
  WHERE chat.chat_identifier = (SELECT chat_identifier FROM chat WHERE guid = ?1)
  ORDER BY chat_message_join.message_date DESC LIMIT 1`;

// The user's own messages that came after one, between two times, and say
// what was sent, each with where it went; and the conversation of an id.
const sentSql = `
  SELECT DISTINCT message.ROWID AS row, message.error AS error,
    message.is_sent AS sent, message.is_delivered AS delivered,
    message.service AS service, chat.chat_identifier AS identifier,
    chat.style AS style,
    (SELECT chat_identifier FROM chat WHERE guid = ?5) AS routed
  FROM message
    JOIN chat_message_join ON chat_message_join.message_id = message.ROWID
    JOIN chat ON chat.ROWID = chat_message_join.chat_id
  WHERE message.is_from_me = 1 AND message.ROWID > ?1
    AND message.date BETWEEN ?2 AND ?3
    AND said(message.text, message.attributedBody) = ?4`;
type SentRow = {
  error: number;
  sent: number;
  delivered: number;
  service: string | null;
  identifier: string;
  style: number;
  routed: string | null;
};

export class Imessage {
  private saved: Saved = { on: false, sends: false, texts: {} };
  private readonly file: string;
  private saving: Promise<void> = Promise.resolve();
  private current: ImessageState = "none";
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  // What it sent before, and whether it may send, are known once it has
  // begun.
  private began: Promise<void> | null = null;
  // The app as it runs, once it is where its permissions stay.
  private program: Promise<string> | null = null;
  // Why the app didn't answer when last asked, logged once.
  private failing: Error | null = null;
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

  // What it sent can't be unknown: without it, it begins nothing and sends
  // nothing.
  private async begin() {
    this.saved = await readFile(this.file, "utf8").then(
      (text) => JSON.parse(text) as Saved,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return this.saved;
        throw error;
      },
    );
    if (
      process.platform === "darwin" &&
      (override ?? (RELEASE && existsSync(released(this.folder))))
    )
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
    const [has, newest, whole] = await Promise.all([
      readFile(program).catch(() => null),
      readFile(programOf(released(this.folder))),
      verifyMessagesApp(app).then(
        () => true,
        () => false,
      ),
    ]);
    if (!whole || !has?.equals(newest)) {
      const fresh = `${app}.new`;
      await rm(fresh, { force: true, recursive: true });
      await mkdir(dirname(app), { recursive: true });
      await cp(released(this.folder), fresh, { recursive: true });
      await verifyMessagesApp(fresh);
      await rm(app, { force: true, recursive: true });
      await rename(fresh, app);
    }
    return program;
  }

  // The app to run now, still the one that was installed.
  private async ready() {
    const program = await (this.program ??= this.install().catch(
      (error: unknown) => {
        this.program = null;
        throw error;
      },
    ));
    if (!override)
      await verifyMessagesApp(released(installFolder())).catch(
        (error: unknown) => {
          // Installed again when next asked.
          this.program = null;
          throw error;
        },
      );
    return program;
  }

  private async ask<T>(request: object, timeout = 30_000) {
    const program = await this.ready().catch((error: unknown) => {
      throw Object.assign(new Error(messageOf(error)), {
        answered: true,
        code: null,
      });
    });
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
      ? await this.check().catch((error: Error): ImessageState => {
          if (!this.failing)
            logError("imessage", "Multibots Messages didn't answer.", {
              error,
            });
          this.failing = error;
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
    this.failing = null;
    if (sends !== "unknown" && (sends === "allowed") !== this.saved.sends) {
      this.saved.sends = sends === "allowed";
      await this.save();
    }
    if (!reads) return "needsDisk";
    if (this.saved.sends) return "ready";
    // It could not read until now: macOS asks the user about sending next.
    if (this.current === "needsDisk")
      this.askToSend().catch((error: unknown) =>
        logError("imessage", "macOS didn't ask whether it may send.", {
          error,
        }),
      );
    return "needsMessages";
  }

  // Has macOS ask the user whether the app may send from Messages, which
  // says no at once after a no before. It settles once they answered.
  private askToSend() {
    return (this.asking ??= this.ask<Pick<Access, "sends">>(
      { type: "ask" },
      10 * 60_000,
    )
      .then(async ({ sends }) => {
        if (sends === "unknown")
          throw new Error(
            "macOS couldn't ask whether Multibots may use Messages. Open Messages, then try again.",
          );
        this.saved.sends = sends === "allowed";
        await this.save();
        if (sends === "denied") openSettings("Privacy_Automation");
      })
      .finally(() => {
        this.asking = null;
        void this.poll();
      }));
  }

  // The user lets bots read and send, and is shown what macOS needs told, or
  // why it can't be.
  async allow() {
    if (this.current === "none" || this.current === "ready") return;
    if (!this.saved.on) {
      this.saved.on = true;
      await this.save();
    }
    await this.poll();
    if (this.failing) throw this.failing;
    if (this.current === "needsDisk") {
      // Having tried to read puts the app in the list; shown in the Finder
      // too, to drag there if it isn't.
      if (!override) run("open", ["-R", released(installFolder())]);
      openSettings("Privacy_AllFiles");
    } else if (this.reads() && !this.saved.sends) await this.askToSend();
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

  // Who an address is in Contacts: whoever has that very one, else who has
  // one it may be, and no one when that is two people.
  private async names() {
    const contacts = await this.contacts();
    return (address: string) => {
      const exact = contacts.filter((each) => same(each.address, address));
      const found = new Set(
        (exact.length
          ? exact
          : contacts.filter((each) => alike(each.address, address))
        ).map(({ name }) => name),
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
      plain(name).includes(plain(person)) || alike(address, person);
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

  // The id a conversation goes by now, when it goes over iMessage, as its
  // newest message did.
  private async overImessage(chat: string) {
    const [newest] = await this.query<{ id: string; service: string | null }>(
      "messages",
      newestSql,
      [chat],
    );
    return newest?.service === "iMessage" ? newest.id : null;
  }

  // Who a conversation's id, a number or an email address is, as the user is
  // told it: the conversation they have with them, when there is one. A group
  // over SMS is no one a text can go to, nor is a number without its
  // country's code that may be two people's.
  async recipient(to: string): Promise<Recipient> {
    const [all, contacts, name] = await Promise.all([
      this.all(),
      this.contacts(),
      this.names(),
    ]);
    const given = all.find(({ id }) => id === to);
    if (given?.group) {
      if (!(await this.overImessage(given.id))) throw new Error(notImessage);
      return { address: null, chat: given.id, to: given.name };
    }
    if (!given && !isPhone(to) && !isEmail(to))
      throw new Error(
        `${to} is neither a conversation's id, a phone number nor an email address. Find theirs with read_imessages.`,
      );
    const people = all.flatMap(({ group, id, people: [person] }) =>
      group || !person ? [] : [{ address: person.address, chat: id }],
    );
    const having = (address: string) =>
      people.find((person) => same(person.address, address));
    const one = given
      ? people.find(({ chat }) => chat === given.id)
      : having(to);
    // The numbers it may be, each once, as first written.
    const whole = new Map<string, string>();
    for (const { address } of [...people, ...contacts])
      if (mayBe(address, to) && !whole.has(bare(address)))
        whole.set(bare(address), address);
    if (!one && whole.size > 1)
      throw new Error(
        `${to} may be ${new Intl.ListFormat("en", { type: "disjunction" }).format(whole.values())}. Give the whole number.`,
      );
    const address =
      one?.address ??
      [...whole.values()][0] ??
      (isPhone(to) ? to.replace(/[^\d+]/g, "") : to.trim());
    const called = name(address);
    return {
      address,
      chat: (one ?? having(address))?.chat ?? null,
      // With the address when Contacts only has one it may be.
      to:
        called === address ||
        contacts.some((each) => same(each.address, address))
          ? called
          : `${called} (${address})`,
    };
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
    await this.began;
    const approvedAt = draft.at;
    const end = async (state: DraftOutcome["state"], error?: string) => {
      const outcome = { at: Date.now(), ...(error && { error }), state };
      this.saved.texts[id] = { ...outcome, approvedAt };
      await this.save();
      return outcome;
    };
    const ended = async (claim: Claim, taken: boolean) => {
      const { error, state } = await this.became(draft.text, claim, taken);
      return end(state, error);
    };
    const known = this.saved.texts[id];
    // It stopped in the middle of sending it: Messages has it, or may.
    // Released versions didn't keep where it went.
    if (known?.state === "sending")
      return known.route ? ended(known, false) : end("unsure");
    if (
      known &&
      (known.state !== "failed" || known.approvedAt === approvedAt)
    ) {
      const { approvedAt: _, ...outcome } = known;
      return outcome;
    }
    if (Date.now() - approvedAt > approvalMs)
      return end(
        "failed",
        "The Mac that sends it was away when you pressed Send.",
      );
    if (this.current !== "ready") return end("failed", allowFirst);
    const found = await Promise.all([
      this.query<{ row: number }>(
        "messages",
        "SELECT ifnull(max(ROWID), 0) AS row FROM message",
      ),
      draft.chat && this.overImessage(draft.chat),
      draft.address ? null : this.all(),
    ]).catch(() => null);
    if (!found) {
      void this.poll();
      return end("failed", allowFirst);
    }
    const [newest, chat, all] = found;
    if (all) {
      if (!chat) return end("failed", notImessage);
      // It goes to who the user was told, or not at all.
      if (all.find(({ id }) => id === chat)?.name !== draft.to)
        return end("failed", groupChanged);
    }
    // Where it goes is kept before it goes there.
    const hand = async (route: Route) => {
      const claim: Claim = {
        after: newest[0]!.row,
        at: Date.now(),
        route,
        state: "sending",
      };
      this.saved.texts[id] = { ...claim, approvedAt };
      await this.save();
      return { claim, failure: await this.hand(route, draft.text) };
    };
    // Someone last texted over SMS is texted at their address, over iMessage.
    let { claim, failure } = await hand(
      chat ? { chat } : { address: draft.address! },
    );
    // A conversation Messages no longer opens by its id still has someone.
    if (failure?.code === noSuchObject && chat && draft.address)
      ({ claim, failure } = await hand({ address: draft.address }));
    if (failure?.code === notAllowed) {
      void this.poll();
      return end("failed", allowFirst);
    }
    if (failure?.unsent) return end("failed", failure.message);
    return ended(claim, !failure);
  }

  // What became of a text handed to Messages, looked for a moment, as
  // Messages says it took one (`taken`) before it knows, and may have one it
  // failed to say so of. It failed only when Messages says so of what went
  // there over iMessage, and has nothing like it that went over SMS or to a
  // number that may be the same. One it may or may not have sent is `unsure`.
  private async became(
    text: string,
    { after, at, route }: Claim,
    taken: boolean,
  ): Promise<Pick<DraftOutcome, "state" | "error">> {
    const address = "address" in route ? route.address : null;
    const chat = "chat" in route ? route.chat : null;
    const to = (row: SentRow, is: typeof same) =>
      address === null
        ? row.identifier === row.routed
        : row.style !== groupStyle && is(row.identifier, address);
    for (let tries = 1; ; tries += 1) {
      const rows = await this.query<SentRow>("messages", sentSql, [
        after,
        toApple(at - 2_000),
        toApple(at + attemptMs),
        text,
        chat,
      ]).catch(() => []);
      const there = rows.filter(
        (row) => row.service === "iMessage" && to(row, same),
      );
      const near = rows.filter((row) => !there.includes(row) && to(row, alike));
      const failed = there.filter(({ error }) => error !== 0);
      if (failed.length)
        return failed.length === there.length && !near.length
          ? {
              error: `Messages couldn't deliver it (${failed[0]!.error}).`,
              state: "failed",
            }
          : { state: "unsure" };
      if (there.length && there.every(({ delivered }) => delivered))
        return { state: "sent" };
      if (tries === 8) {
        const sent = there.length
          ? taken || there.every((row) => row.sent)
          : taken && near.every(({ error }) => error === 0);
        return { state: sent ? "sent" : "unsure" };
      }
      await new Promise((wait) => setTimeout(wait, 500));
    }
  }

  // Hands a text to Messages. What it fails with says whether it surely
  // didn't go.
  private hand(route: Route, text: string) {
    return this.ask({ ...route, text, type: "send" }, 60_000).then(
      () => null,
      (error: Error & { answered?: true; code?: number | null }) => ({
        code: error.code,
        message: error.message,
        unsent:
          error.answered === true &&
          (error.code === null || unsentCodes.has(error.code!)),
      }),
    );
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const run = (file: string, args: string[]) =>
  spawn(file, args, { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();

const openSettings = (pane: string) =>
  run("open", [
    `x-apple.systempreferences:com.apple.preference.security?${pane}`,
  ]);
