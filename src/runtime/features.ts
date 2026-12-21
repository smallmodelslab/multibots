import type { ModelMessage, ToolSet } from "ai";
import { join } from "node:path";
import type { z } from "zod";

import {
  can,
  sharedId,
  type Attachment,
  type Bot,
  type Card,
  type Command,
  type Commands,
  type FeatureCommands,
  type GrokRecipe,
  type Message,
  type Routine,
  type Upload,
  type Trigger,
  type Screen,
} from "@wrkrsh/multibots-runtime";
import type { Written } from "../shared/features/drafts";
import type { Server } from "./bots";
import type { Browser } from "./browser";
import type { Computer } from "./computer";
import type { VoiceTurn } from "../shared/voice";
import type { Disk } from "./disk";
import type { OwnModel } from "./ownModels";
import type { Plugins } from "./plugins";
import { absent, type Replica } from "./replica";
import { matched } from "./routines";
import { triggersOf } from "../shared/routines";
import type { Ran, Secrets, Shell } from "./tools";
import type { ServerVoice } from "./voice";

// What a feature adds to the runtime, in a file of its own under ./features,
// named in ./features/index.ts: the tools it gives a bot and what it tells
// it, its commands, the cards it shows, and what it keeps (README, "Adding a
// feature"). Each part is left out by a feature without it, and costs a run,
// a list and a start nothing then.

// A feature's own files, as JSON: in a bot's folder, which the server
// writing the bot writes, or in the folder all the bots share, which any
// server writes, the newest write of a file winning but for what the
// feature's `merge` keeps of the older. Every server keeps both. A feature named `memory` keeps
// `memory.json`, files under `memory/`, and `memory.sealed`, sealed by each
// server's own key, or `memory.<key>.sealed` where each of several changes on
// its own.
export type Kept = {
  // What a file holds, or `fallback` when the feature has yet to write it.
  read: <T>(file: string, fallback: T) => Promise<T>;
  // Settles with whether every other server online has it.
  write: (file: string, value: unknown) => Promise<boolean>;
  // Writes what `change` makes of what it holds, one change at a time here.
  update: <T>(file: string, fallback: T, change: (value: T) => T) => Promise<T>;
  // The files it holds under `<name>/`.
  list: () => string[];
};

// A bot a feature makes.
export type NewBot = Commands["bot.create"]["args"] &
  Partial<Pick<Bot, "runsOn" | "voice">> & {
    // Its id, as a card's for the bot the card makes, so that making it again
    // answers the one there is; made anew when left out, or when the bot of
    // that id was deleted.
    id?: string;
    // The files its folder starts with, by path.
    files?: [path: string, content: string][];
    // Its routines, each on or paused: one woken by a webhook gets a webhook
    // of its own.
    routines?: Pick<
      Routine,
      "enabled" | "instructions" | "schedule" | "title" | "triggers"
    >[];
    // What it brings from elsewhere, as a bot of Grok Bot's or one someone
    // shared does, which each feature takes its part of (`onImport`).
    recipe?: GrokRecipe;
    // The bot it is a copy of, whose settings the features keep in its folder
    // (`Feature.copied`) go with it.
    copyOf?: string;
    // Its first message, from another bot, which it has from the first and
    // starts on.
    hello?: { from: string; text: string };
  };
// A message a bot writes to someone for the user, to go out through one of
// their apps, such as an email or a chat message.
export type Outgoing = Written & {
  // What sends it, by its name in a feature's `sends`, and what that needs
  // beside what is here, as JSON, such as the thread it answers.
  by: string;
  with?: unknown;
  // The files that go with it, by their paths in the bot's folder.
  files?: string[];
  // The draft it is written in place of, by its id, dropped if it still waits.
  replaces?: string;
  // It waits for the user as a draft even where the bot's messages go out at
  // once: its feature already had it reviewed, and the user is to see it.
  waits?: true;
};

// One as it is sent: as the user left it, with its files as they reviewed
// them, and an id that stays the same however often this one is sent.
export type Sent = Omit<Outgoing, "files" | "replaces" | "waits"> & {
  id: string;
  files: { data: Buffer; name: string; type: string }[];
};

// Sends one, and settles once it is sent, with what the bot is told of it
// when nobody reviewed it. Failing, it was not sent, for the reason the user
// is shown; unless it fails with `MaybeSent` (./plugins.ts), when it can't
// tell.
export type Sender = (
  message: Sent,
  at: { botId: string; host: FeatureHost },
) => Promise<unknown>;

// What a feature has of the server it is on.
export type FeatureHost = {
  // This server, by its id and name.
  id: string;
  name: string;
  // The user's time zone, which what a bot is told of times is in.
  timeZone: () => string;
  // Where this server keeps files (./disk.ts), for what is no JSON.
  disk: Disk;
  // The feature's files in a bot's folder; and the bot's library, its `files`
  // folder: `folder` is where that is on this server; `add` keeps what the
  // feature makes for the user there, under the path given, numbered when that
  // is taken, and sent to the other servers; `keep` does so with files the
  // user gives it, as with those that come with a message; and `scan` sends on
  // what else was written there.
  bot: (botId: string) => Kept & {
    folder: string;
    add: (path: string, data: Uint8Array) => Promise<Attachment>;
    keep: (uploads: Upload[]) => Promise<Attachment[]>;
    scan: () => Promise<void>;
  };
  // The feature's files in the folder all the bots share, and its folder of
  // any files there, such as a skill's, sent on to the other servers by
  // `scan` and once a minute.
  shared: Kept & { folder: string; scan: () => Promise<void> };
  bots: {
    // Every bot of the user's, as a window lists them.
    list: () => Bot[];
    // What a bot has here, from memory, to read and never to change: its
    // conversation, oldest first, and the files of its library by path, with
    // when each was written. Nothing for one that is gone.
    messages: (botId: string) => readonly Message[];
    files: (botId: string) => [path: string, writtenAt: number][];
    // A message from a bot this server writes to another, in both their
    // conversations, which wakes the other; settles once it is there. The
    // `files` go with it, by their paths in the sender's folder. In a bot's
    // turn (a command about it, or one of its cards decided) it settles once
    // it is on its way, as waiting on another bot's turn there could wait for
    // good, and what fails is logged; to the bot whose turn it is, it fails:
    // use `wake`.
    send: (
      from: string,
      to: string,
      text: string,
      files?: string[],
    ) => Promise<void>;
    // A new bot, whole on every server online once it settles.
    create: (bot: NewBot) => Promise<Bot>;
    // What a copy of a bot for someone else starts with beside its looks and
    // its routines: its name, its instructions, and what the features say goes
    // with it (`onShare`), never anything it knows of the user.
    recipe: (botId: string) => Promise<GrokRecipe>;
  };
  // Asks the relay, Multibots' place on the internet (relay/), at a path of
  // its.
  relay: (path: string, init?: RequestInit) => Promise<Response>;
  // What this server writes down of what the user says, and reads out in a
  // bot's voice, where it has the models that takes.
  voice: Pick<ServerVoice, "hears" | "speaks" | "transcribe"> & {
    say: (
      botId: string,
      text: string,
      signal?: AbortSignal,
    ) => ReturnType<ServerVoice["say"]>;
  };
  cards: {
    // Shows a card of one of the feature's kinds in a bot's conversation,
    // waiting for the user when its kind asks something of them.
    show: <D>(botId: string, kind: string, data: D) => Promise<Card<D>>;
    // Changes one, as when what it asks about changed meanwhile.
    change: <D>(
      botId: string,
      cardId: string,
      change: (card: Card<D>) => Partial<Pick<Card<D>, "data" | "state">>,
    ) => Promise<void>;
  };
  // The apps the user connected in Plugins, on this server: each has a
  // Composio key of its own, or none.
  // `apps` is what they are, those that need a new sign-in too.
  plugins: Pick<Plugins, "apps" | "ready" | "run" | "upload">;
  // The user's servers online that have the feature, this one first.
  servers: () => Pick<Server, "cloud" | "id" | "name">[];
  // This server's Chrome, for a bot's own tabs there, when it is connected.
  browser: Pick<Browser, "send" | "state">;
  // Asks a server, by its id, one of the feature's commands about no bot,
  // for what that server alone has, as its plugins or its Chrome: a bot's
  // card may be decided on another server than its run was on.
  askServer: (
    hostId: string,
    command: string,
    input: unknown,
  ) => Promise<unknown>;
  // Sends a message by its sender, whichever feature has it.
  send: (botId: string, message: Sent) => Promise<unknown>;
  // This computer, as the bots here use it.
  computer: {
    // Whether they can use its screen, and the user's Chrome on it.
    screen: () => Screen;
    chrome: () => boolean;
    // The user's other computers they reach through Multidesktop, by name.
    others: () => string[];
    target: (name: string) => string;
    // REPLs on its screen and on those (./computer.ts), for the caller to
    // close.
    repls: Computer["repls"];
    // The user takes its screen in a view of it, by `screen.view`'s session:
    // the bots here wait to use it, or Chrome, until that view is closed.
    take: (session: string) => void;
  };
  // Check again before a feature uses a screen, including after a card waited.
  checkScreen: (computer: string | null) => Promise<void>;
  // The largest file this server keeps.
  largest: number;
  // What the user sends a bot, from a command about it: a message of theirs,
  // with files already in its folder, which wakes the bot.
  receive: (
    botId: string,
    message: Pick<Message, "attachments" | "comments" | "text"> & {
      replyTo?: string;
    },
  ) => Promise<Message>;
  // Wakes a bot this server writes with what happened, as a routine does:
  // from a command about the bot, one of its cards or its tools.
  wake: (botId: string, text: string, as?: Wake) => Promise<void>;
  // Has a bot this server writes look at something, from its turn: a run of
  // its own that nobody asked for (`Run.looks`), so it has only what changes
  // nothing: the web, the tools of the user's apps that say they only read,
  // and the features' tools in their `looksWith`. One that ends with no reply
  // and no card leaves nothing behind, nor does one that fails or is stopped.
  // `canLook` says whether it can now: not while no server has a model to run
  // it on, or one of a release before this is online.
  look: (botId: string, text: string) => Promise<void>;
  canLook: (botId: string) => boolean;
  // Asks one of the feature's own commands about a bot, on the server writing
  // it, as a window does. In a bot's turn it settles once it is asked, as
  // `bots.send` does. What fails goes to `failed`; with none it fails, or is
  // logged in a bot's turn.
  ask: (
    name: string,
    input: unknown,
    botId: string,
    failed?: (error: unknown) => unknown,
  ) => Promise<void>;
  // Whether this server is the one that does what one alone should for them
  // all, such as keeping a connection: the same one to every server that sees
  // the same servers with the feature, and Multibots Cloud only while no
  // computer is online. It changes as servers come and go.
  leads: () => boolean;
  // Whether this server sleeps between what wakes it, as Multibots Cloud
  // does: it keeps no connection open, and looks when `next` says instead.
  sleeps: boolean;
  // The headers that say to our relay which user asks, whom their Multibots
  // Cloud stands for there, as there are no accounts; null without one.
  asUser: (request: {
    method: string;
    path: string;
  }) => Record<string, string> | null;
  // Whether this server writes a bot now.
  writes: (botId: string) => boolean;
  // Changes what is kept of a bot this server writes in the bot's turn, for
  // what runs in the background; fails once another server writes it.
  turn: <T>(botId: string, act: () => Promise<T>) => Promise<T>;
  // Starts the routines that wait for something that happened, of one of the
  // feature's kinds of trigger, with what there is of it in `items`, on the
  // servers writing their bots. Any one server says it, outside a bot's turn.
  // It settles once every server online has it, and else fails, to be said
  // again: a routine takes what has one `id` once.
  fire: (event: RoutineEvent) => Promise<void>;
  routines: {
    of: (botId: string) => Routine[];
    // Every bot's, by the bot's id.
    all: () => [botId: string, routines: Routine[]][];
    // Keeps a bot's routines as `change` makes them, from its run or turn.
    change: (
      botId: string,
      change: (routines: Routine[]) => Routine[],
    ) => Promise<void>;
    // Starts one now for the user to see what it does, in the bot's turn.
    test: (botId: string, routineId: string) => Promise<void>;
    // Starts one now because the user asked for it elsewhere, such as with a
    // button of the feature's, in the bot's turn: `why` says how, to the bot.
    run: (botId: string, routineId: string, why: string) => Promise<void>;
    // Keeps that one could not start, with why, in the bot's turn.
    failed: (botId: string, routineId: string, why: string) => Promise<void>;
    // The kinds of trigger every feature adds, by name.
    kinds: ReadonlyMap<string, TriggerKind>;
  };
  // What a bot does outside a run, as a routine's check does, with no model:
  // a command in its shell, and the tools its plugins and the other features
  // give it, which close what they start once `signal` aborts.
  shell: (
    botId: string,
    command: string,
    options: Omit<Parameters<Shell["run"]>[1], "folder">,
  ) => ReturnType<Shell["run"]>;
  tools: (botId: string, signal: AbortSignal) => Promise<ToolSet>;
  // What makes images and videos for this server's bots, in the order the
  // user put them in: models they host, or "chatgpt" for their ChatGPT
  // sign-in, which `chatgpt` asks.
  makers: (of: "images" | "videos") => (OwnModel | "chatgpt")[];
  chatgpt: (path: string, init: RequestInit) => Promise<Response>;
  // Whether a window open on this computer can do something, by name.
  window: (name: string) => boolean;
  // Says what the feature answers about a bot, or with none about them all,
  // changed, so the windows that asked ask again. What it keeps says so
  // itself. Of a bot of its own elsewhere, the bot itself changed, or only
  // its whiteboard.
  changed: (botId?: string, only?: { whiteboard: true }) => void;
};

// A wake whose reply isn't for the bot's own conversation.
export type Wake = {
  // What the run answers, by a name of the feature's own, as a group chat's
  // id. The run reads only wakes of that name, all that wait, and what it
  // says goes to the feature's `answered`.
  about: string;
  // The wake's own name: one of that name still waiting stands for it.
  id?: string;
  // Kept in the bot's folder and shown to its model, as those a message
  // brings.
  files?: Upload[];
};

// A bot's run, as the features see it.
export type Run = {
  botId: string;
  // What it answers, for a run one of the feature's own wakes with `about`
  // began.
  about?: string;
  // Which of those wakes it answers, by their own names (`Wake.id`), oldest
  // first: for its tools, as none is read while they are gathered.
  reads: () => string[];
  // The bot as a window lists it when the run begins.
  bot: Bot;
  // Its folder on this server, where its shell starts.
  folder: string;
  // The user's own messages it answers, by their ids, the same for the same
  // run once it goes on after a restart or on another server; null when
  // anything else is among what it reads, as a routine, a webhook, another
  // bot or a wake: then no one asked for it just now. Known once its tools
  // are called.
  asked: () => string | null;
  // What the feature's `prompt` gave as `told` when the bot last began to
  // read, but in a look, undefined if it never has.
  told: unknown;
  // It only looks at what a feature has it look at (`host.look`).
  looks: boolean;
  // Whether what a feature is to do by itself in the run, said as a tool's
  // call, goes ahead as the features review it: false for what they would ask
  // the user about. Once its tools are called.
  allows: (tool: string, input: unknown) => Promise<boolean>;
  // Aborted when the run is stopped.
  signal: AbortSignal;
  host: FeatureHost;
  // The bot's shell on this server, from its folder: `secrets` are in the
  // command's environment by name, and left out of its output.
  shell: {
    name: string;
    run: (
      command: string,
      options: { secrets?: Secrets; timeoutSeconds: number },
    ) => Promise<Ran>;
  };
  // Says what the bot is doing, under its name, until its next step.
  working: (what: string) => void;
  // Whether it sets up what it brought over from Grok Bot, once it reads:
  // the routines it sets then stay paused.
  importing: () => boolean;
  // Closes what the run started, such as a program, once the run is over.
  onEnd: (close: () => void) => void;
  // Shows a card in the bot's conversation, unless the run is over.
  card: <D>(kind: string, data: D) => Promise<Card<D>>;
  // Has the user send a message: it waits in the bot's conversation as a
  // draft they can change, with Send and Discard, or goes out at once when
  // they asked for it and turned drafts off for the bot. Settles with what to
  // tell the bot.
  send: (message: Outgoing) => Promise<unknown>;
  // Shows files of the bot's library in its conversation, unless the run is
  // over. `text` says the same in plain words, for a window that doesn't
  // draw them.
  show: (files: Attachment[], text: string) => Promise<void>;
};

// A call as the user knows it: what it does, in a few words, and what it is
// done with.
export type Shown = {
  action: string;
  inputs: { label: string; value: string }[];
};

// A call of one of a run's tools, before it runs.
export type Action = {
  tool: string;
  input: unknown;
  // What it is in the user's words, from the feature whose tool it is
  // (`Feature.shown`).
  shown?: Shown;
  // The feature whose tool it is says it is harmless (`Feature.harmless`).
  harmless: boolean;
  // What the model read before it, the run's own steps included, newest last.
  messages: ModelMessage[];
  // What the run began with, as the model read it.
  woken: string;
  // The bot's conversation as it is now.
  conversation: () => Message[];
  // Asks the run's model something on the side, which thinks little and
  // answers in words; nothing of it is kept.
  quick: (system: string, prompt: string) => Promise<string>;
};

// What a review makes of a call: nothing, and it runs; why it doesn't, which
// the bot is told; or the card that asks the user first, one of the
// feature's with `goes`, which closes unanswered at `until`. The run ends
// there and goes on once every card of its step is answered.
export type Verdict =
  | { refuse: string }
  | { ask: { kind: string; data: unknown; until?: number } }
  | undefined;

// A kind of card: what it says in plain words, in its state, which the bot's
// next run is told and a window that doesn't know the kind shows; and what
// the user deciding it does, left out by a kind that only shows something,
// whose cards wait for nothing. `decide` settles with what the card then holds,
// `done` unless it says the card still waits, and what to wake the bot with,
// if anything; failing, it leaves the card as it was. It may be asked again
// for a card whose change could not be kept: what it does goes by the card's
// id. A card a review asks with says by `goes`, once done, whether the call
// it is about runs, or why not, as the bot is told; closed unanswered, as at
// its time or when the user sends something else instead, its choice is
// "expired". Such a card wakes no one: the run that waits goes on.
export type CardKind<D = unknown> = {
  text: (card: Pick<Card<D>, "choice" | "data" | "state">) => string;
  // The user knows what it shows, as they did it: it marks no bot as unread.
  known?: boolean;
  decide?: (
    card: Card<D>,
    decision: { choice: string; input: unknown },
    at: { botId: string; host: FeatureHost },
  ) => Promise<{ data?: D; state?: Card["state"]; wake?: string } | void>;
  // Recheck a target after the card waited, on the server executing the call.
  beforeRun?: (data: D, host: FeatureHost) => Promise<void>;
  goes?: (card: Pick<Card<D>, "choice" | "data">) => true | string;
};

// Something that happened, of a feature's kind of trigger (`on`): what there
// is of it, such as the mail that came, each with fields by name, which a
// routine may be narrowed by and the bot reads as data. One found for a single
// routine, as a check it has made for it is, names that.
export type RoutineEvent = {
  on: string;
  routineId?: string;
  id: string;
  at: number;
  items: { [field: string]: unknown }[];
};

// A kind of thing a routine can wait for: what it is, for the bot, with the
// fields its items have; what the bot says of one, which the routine keeps;
// and that in words, as the user reads it under When to run ("Mail from
// *@example.com"). `matches` says whether something that happened is what one
// waits for, all of the kind without it. `check` tries one before the routine
// is kept, failing with why it can't be, and answers what to tell the bot.
// `shared` says one that goes with a bot the user shares with someone else, with
// all they should see before they take it; null, or without it, it stays here.
export type TriggerKind<S = unknown> = {
  about: string;
  input: z.ZodType<S>;
  text: (spec: S) => string;
  shared?: (spec: S) => string | null;
  matches?: (spec: S, event: RoutineEvent) => boolean;
  check?: (
    spec: S,
    at: {
      botId: string;
      routineId: string;
      host: FeatureHost;
      signal: AbortSignal;
    },
  ) => Promise<string | void>;
};
// What a feature tells a bot: what its instructions say of the feature, if
// anything (`about`); what changed since it was last told (`news`), which goes
// in its conversation, before what it now reads, as a bot believes that over
// its instructions where the two differ; and what it has been told once it
// reads that, as JSON (`told`), for the next run to go by.
type Said = string | { about: string; news?: string; told?: unknown };

export type Feature<C extends FeatureCommands = FeatureCommands> = {
  // What servers and windows say they can do (`Host.can`), its commands'
  // feature, and what its files are named for: small letters and digits, a
  // letter first, and no name of a file every bot has.
  name: string;
  // The tools a run has, by name, gathered as the run begins beside its
  // model; one that fails is left out, and the bot told why, and so is a
  // tool named as one the bot already has.
  tools?: (run: Run) => ToolSet | Promise<ToolSet>;
  // Its tools a run that only looks has too, by name: those that change
  // nothing, or only ask the user, as with a card.
  looksWith?: string[];
  // A run's tools as they are called, every one of them, the bot's own, the
  // plugins' and the features': one the feature stands in for is put in place
  // of its own, such as with another `execute`. Where several do, the last of
  // them in the list is called first. Failing, it fails the run.
  // A call it makes of what it stands in for may wait for the user to allow
  // it, as one by the bot does: so it makes that one first, before it does
  // anything else, as the whole is called anew once they do.
  wrap?: (tools: ToolSet, run: Run) => ToolSet;
  // What it tells the bot.
  prompt?: (run: Run) => Said | Promise<Said>;
  // What it tells ChatGPT's voice speaking for the bot in a voice chat, if
  // anything: the voice answers small things itself, and has none of the
  // bot's instructions but the user's own.
  voice?: (at: { botId: string; host: FeatureHost }) => Promise<string>;
  // Takes what a bot said in a run one of the feature's wakes with `about`
  // began, or why it failed (`role`), in the bot's turn. A run that ends with
  // nothing to say has none. It is asked again, with the same id, until it
  // settles, so what it does goes by the message's id.
  answered?: (
    message: Pick<Message, "at" | "id" | "role" | "text">,
    at: { about: string; botId: string; host: FeatureHost },
  ) => Promise<void>;
  // Whether what such a wake asks is still to be answered, asked before the
  // run that would: one that isn't is let go.
  wanted?: (at: {
    about: string;
    botId: string;
    host: FeatureHost;
  }) => Promise<boolean>;
  // Those of its tools whose calls are plainly harmless, all of them or by
  // what they are given, and run without a review: one that only reads what
  // is the bot's, or only shows the user a card. Any other is reviewed as
  // whatever else the bot does.
  harmless?: { [tool: string]: true | ((input: never) => boolean) };
  // What a call of one of its tools does, in words the user knows, for a
  // card that asks them about it and the review that decides: its input may
  // name things by ids only the bot knows. Null leaves it to the reviewer;
  // what it says is shown, so it holds no value the user keeps from bots.
  shown?: {
    [tool: string]: (input: never, run: Run) => Promise<Shown | null>;
  };
  // Reviews each call of a run's tools, every feature's and the bot's own,
  // before it runs, those of a step at once. One that fails stops the call.
  // Tools the model's provider runs, such as web search, never come here, nor
  // does what a feature does in a tool's place (`wrap`).
  review?: (action: Action, run: Run) => Verdict | Promise<Verdict>;
  // Whether a feature may still use a screen after the user answers a card.
  checkScreen?: (host: FeatureHost, computer: string | null) => Promise<void>;
  // Why no command may run on this server outside a run, as in a routine's
  // check, where no one can be asked; nothing when one may.
  unattended?: (host: FeatureHost) => Promise<string | void>;
  // What windows ask of it (`feature`), by name: about a bot, on the server
  // writing it, in the bot's turn; or about none, on any server.
  commands?: {
    [K in keyof C]: (
      input: C[K]["input"],
      at: { botId?: string; host: FeatureHost },
    ) => Promise<C[K]["result"]>;
  };
  // Those of its commands no press of the user's asks, such as what only
  // reads, which analytics leaves out.
  quiet?: (keyof C & string)[];
  // Those of its commands that don't take the bot's turn, as they only read,
  // or may wait on the internet: what else the user asks of the bot
  // meanwhile, such as to stop, doesn't wait for them. They change no more
  // than the feature's own files.
  anytime?: (keyof C & string)[];
  // A voice chat the user had with a bot ended, on the server it ran on, in
  // the bot's turn: told only when something was said in it.
  voiceChat?: (
    chat: { began: number; ended: number; turns: VoiceTurn[] },
    at: { botId: string; host: FeatureHost },
  ) => Promise<void>;
  // The kinds of card it shows, by kind.
  cards?: { [kind: string]: CardKind<never> };
  // What of it goes with a bot the user shares with someone else, as its
  // skills do: never what it knows of the user. Failing, nothing is shared.
  onShare?: (at: {
    botId: string;
    host: FeatureHost;
  }) => Promise<Partial<Pick<GrokRecipe, "skills">>>;
  // What it keeps of a bot brought over from Grok Bot, or from someone who
  // shared it, from its recipe, in the new bot's folder before the bot is
  // there; failing, no bot is made.
  onImport?: (
    recipe: GrokRecipe,
    at: { botId: string; host: FeatureHost },
  ) => Promise<void>;
  // What goes with a bot the user deletes beyond its folder, such as what the
  // feature keeps of it in the folder the bots share, on the server deleting
  // it, while its folder is still there. What fails is logged, and the bot is
  // deleted all the same.
  onDelete?: (at: { botId: string; host: FeatureHost }) => Promise<void>;
  // Its JSON files in a bot's folder that a copy of the bot starts with: what
  // the user set, not what came of the bot's conversation.
  copied?: string[];
  // What sends the messages its bots write, by name, which no other feature
  // has (`Outgoing.by`).
  sends?: { [name: string]: Sender };
  // Takes what every feature's `run.send` sends, as one feature does
  // (./features/drafts.ts).
  drafts?: (message: Outgoing, run: Run) => Promise<unknown>;
  // The kinds of thing it has routines wait for, by name; it says when one
  // happens (`host.fire`).
  triggers?: { [on: string]: TriggerKind<never> };
  // What it keeps going on a server while that runs the bots, such as a
  // connection: begun once the server has caught up with the others, and
  // ended by what it answers as the server stops.
  start?: (host: FeatureHost) => () => void;
  // Looks at what is due, every 15 seconds and not again before the last look
  // has ended; on a server that sleeps between, as Multibots Cloud does,
  // whenever it wakes, which it does by when `next` says, if not null.
  tick?: (host: FeatureHost) => Promise<void> | void;
  next?: (
    host: FeatureHost,
    now: number,
  ) => number | null | Promise<number | null>;
  // What answers for the feature's own bots, which no server of the user's
  // runs, such as one someone else shares: what a window asks of a bot whose
  // id is `<name>-` and then the feature's own comes here, on any server.
  elsewhere?: (
    command: BotCommand,
    at: { host: FeatureHost },
  ) => Promise<unknown>;
  // What its `<name>.json`, JSON under `<name>/`, or a sealed file of its own
  // (`file`), in a bot's folder or the one they share, holds once a newer
  // version of it comes from another server over the one here: the newer, with
  // what it lacks of the older, or nothing when the newer has it all. It is
  // asked every time one comes, not only after servers wrote apart, so it
  // builds on the newer and brings nothing back the newer took out: what is
  // removed is marked so, not left out.
  merge?: (file: string, older: unknown, newer: unknown) => unknown;
};

// What a window asks of one bot.
export type BotCommand = Extract<Command, { botId: string }>;

// A kind of card, with what its cards hold typed.
export const defineCard = <D>(kind: CardKind<D>) =>
  kind as unknown as CardKind<never>;

// A kind of trigger, with what a routine keeps of one typed.
export const defineTrigger = <S>(kind: TriggerKind<S>) =>
  kind as unknown as TriggerKind<never>;

// A feature, with its commands typed.
export const defineFeature = <C extends FeatureCommands = Record<never, never>>(
  feature: Feature<C>,
) => feature as unknown as Feature;

// What takes something that happened for a bot, beside a feature's commands.
export const fireCommand = "fire";

const named = /^[a-z][a-z0-9]*$/;

// The feature whose own bot elsewhere an id is (`Feature.elsewhere`), if it
// is one's: every other bot's is a UUID.
export const elsewhereOf = (botId: string) =>
  /^[0-9a-f]{8}-/.test(botId)
    ? undefined
    : /^([a-z][a-z0-9]*)-/.exec(botId)?.[1];

// The feature a file of a bot's folder, or of the folder the bots share, is
// named for.
export const featureOf = (path: string) =>
  /^(?:files\/)?([a-z][a-z0-9]*)(?:[./]|$)/.exec(path)?.[1];

// What the features need of the server's bots (./bots.ts).
type Base = Omit<
  FeatureHost,
  | "ask"
  | "askServer"
  | "bot"
  | "shared"
  | "cards"
  | "changed"
  | "checkScreen"
  | "fire"
  | "leads"
  | "look"
  | "routines"
  | "send"
  | "servers"
  | "tools"
  | "wake"
> & {
  servers: () => Server[];
  add: (botId: string, path: string, data: Uint8Array) => Promise<Attachment>;
  leads: (feature: string) => boolean;
  // Asks a server a feature's command about no bot.
  askServer: (
    hostId: string,
    feature: string,
    command: string,
    input: unknown,
  ) => Promise<unknown>;
  look: (feature: string, botId: string, text: string) => Promise<void>;
  // Files the user gives a bot, kept in its folder.
  keep: (botId: string, uploads: Upload[]) => Promise<Attachment[]>;
  // Says something happened to the bots whose routines wait for it, and takes
  // it for one of them, in its turn.
  fire: (feature: string, event: RoutineEvent) => Promise<void>;
  take: (botId: string, event: RoutineEvent) => Promise<void>;
  routines: Omit<FeatureHost["routines"], "kinds">;
  // The tools a bot has from its plugins and the features but one.
  tools: (
    feature: string,
    botId: string,
    signal: AbortSignal,
  ) => Promise<ToolSet>;
  ask: (
    feature: string,
  ) => (name: string, input: unknown, botId: string) => Promise<void>;
  wake: (feature: string) => FeatureHost["wake"];
  // What failed in the background for a bot.
  failed: (botId: string, error: unknown) => void;
  dir: string;
  // The names a bot's own files have, which no feature takes.
  reserved: string[];
  replica: Pick<Replica, "has" | "paths" | "scan" | "write">;
  // A feature's file of a bot's, or of the folder they share, changed; or
  // a bot of a feature's elsewhere did.
  changed: (id: string, extra: { feature?: string; whiteboard?: true }) => void;
  cards: (feature: string) => FeatureHost["cards"];
};

// Each file's changes here, one at a time, by its folder and path.
type Turns = Map<string, Promise<unknown>>;

const kept = (base: Base, id: string, feature: string, turns: Turns): Kept => {
  const pathOf = (file: string) => {
    const names = file.split("/");
    const own =
      file === `${feature}.json` ||
      new RegExp(`^${feature}(\\.[a-z0-9]+)?\\.sealed$`).test(file) ||
      (names[0] === feature && names.length > 1 && file.endsWith(".json"));
    if (!own || names.some((name) => !name || name === "." || name === ".."))
      throw new Error(
        `${feature} keeps ${feature}.json, ${feature}.sealed, ${feature}.<key>.sealed and JSON files under ${feature}/, not ${file}.`,
      );
    return join(base.dir, id, ...names);
  };
  const read = async <T>(file: string, fallback: T) => {
    const path = pathOf(file);
    // Never written: nothing is read.
    if (!base.replica.has(id, file)) return fallback;
    const saved = await base.disk.readFile(path).catch(absent);
    if (saved === null) return fallback;
    return file.endsWith(".sealed")
      ? base.disk.unseal<T>(saved)
      : (JSON.parse(saved.toString()) as T);
  };
  const write = async (file: string, value: unknown) => {
    pathOf(file);
    const { reached, wrote } = await base.replica.write(id, file, () => ({
      data: value,
    }));
    if (!wrote) throw new Error("That bot is gone.");
    base.changed(id, { feature });
    return reached;
  };
  return {
    list: () =>
      base.replica
        .paths(id)
        .flatMap(([path]) => (path.startsWith(`${feature}/`) ? [path] : [])),
    read,
    update: <T>(file: string, fallback: T, change: (value: T) => T) => {
      const turn = `${id}/${file}`;
      const done = (turns.get(turn) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          const next = change(await read(file, fallback));
          await write(file, next);
          return next;
        });
      turns.set(turn, done);
      void done
        .catch(() => {})
        .then(() => {
          if (turns.get(turn) === done) turns.delete(turn);
        });
      return done;
    },
    write,
  };
};

type Given = {
  about: string[];
  news: string[];
  told: { [feature: string]: unknown };
  tools: ToolSet;
  // What the features make of a call; null when none reviews any.
  review: ((action: Omit<Action, "harmless">) => Promise<Reviewed>) | null;
  wrap: (tools: ToolSet) => ToolSet;
};
// A verdict, with the feature whose card asks.
export type Reviewed =
  | { refuse: string }
  | { ask: { feature: string; kind: string; data: unknown; until?: number } }
  | undefined;
const nothing: Given = {
  about: [],
  news: [],
  review: null,
  told: {},
  tools: {},
  wrap: (tools) => tools,
};

// The features of a server: what each is handed, and what they add together.
export const featureSet = (features: Feature[], base: Base) => {
  const byName = new Map<string, Feature>();
  const kinds = new Map<string, { feature: string; kind: CardKind }>();
  const senders = new Map<string, { feature: string; send: Sender }>();
  const triggers = new Map<string, TriggerKind>();
  const firing = new Map<string, string>();
  for (const feature of features) {
    if (
      !named.test(feature.name) ||
      byName.has(feature.name) ||
      base.reserved.includes(feature.name)
    )
      throw new Error(`A feature can't be named ${feature.name}.`);
    byName.set(feature.name, feature);
    for (const [name, kind] of Object.entries(feature.cards ?? {})) {
      if (kinds.has(name))
        throw new Error(`Two features show a card of the kind ${name}.`);
      kinds.set(name, {
        feature: feature.name,
        kind: kind as unknown as CardKind,
      });
    }
    for (const [name, send] of Object.entries(feature.sends ?? {})) {
      if (senders.has(name))
        throw new Error(`Two features send messages by ${name}.`);
      senders.set(name, { feature: feature.name, send });
    }
    for (const [on, kind] of Object.entries(feature.triggers ?? {})) {
      if (triggers.has(on))
        throw new Error(`Two features have a trigger of the kind ${on}.`);
      const { check, ...rest } = kind as unknown as TriggerKind;
      triggers.set(on, {
        ...rest,
        // With its own feature's files, whichever feature asks, in the turn
        // the routine is set in.
        ...(check && {
          check: (spec, at) =>
            check(spec, { ...at, host: inTurn(feature.name, at.botId) }),
        }),
      });
      firing.set(on, feature.name);
    }
  }
  const drafter = features.find(({ drafts }) => drafts);
  // The feature that answers for a bot of its own elsewhere, by the bot's id.
  const elsewhere = (botId: string) => {
    const feature = byName.get(elsewhereOf(botId) ?? "");
    return feature?.elsewhere ? feature : null;
  };
  const tooled = features.filter(({ tools }) => tools);
  const prompted = features.filter(({ prompt }) => prompt);
  const wrapping = features.filter(({ wrap }) => wrap);
  const reviewers = features.filter(({ review }) => review);
  const hosts = new Map<string, FeatureHost>();
  const host = (feature: string): FeatureHost => {
    let made = hosts.get(feature);
    if (!made) {
      const turns: Turns = new Map();
      made = {
        askServer: (hostId, command, input) =>
          base.askServer(hostId, feature, command, input),
        browser: base.browser,
        bot: (botId) => ({
          ...kept(base, botId, feature, turns),
          add: (path, data) => base.add(botId, path, data),
          folder: join(base.dir, botId, "files"),
          keep: (uploads) => base.keep(botId, uploads),
          scan: async () => {
            await base.replica.scan(botId);
          },
        }),
        ask: (name, input, botId, failed) => {
          const asked = base.ask(feature)(name, input, botId);
          return failed
            ? asked.catch(async (error) => void (await failed(error)))
            : asked;
        },
        bots: base.bots,
        canLook: base.canLook,
        cards: base.cards(feature),
        changed: (botId, only = undefined) =>
          base.changed(
            botId ?? sharedId,
            botId && elsewhere(botId) ? { ...only } : { feature },
          ),
        chatgpt: base.chatgpt,
        computer: base.computer,
        checkScreen: async (computer) => {
          for (const { name, checkScreen } of features)
            await checkScreen?.(host(name), computer);
        },
        disk: base.disk,
        fire: (event) => {
          if (firing.get(event.on) !== feature)
            throw new Error(`${feature} has no trigger ${event.on}.`);
          return base.fire(feature, event);
        },
        id: base.id,
        largest: base.largest,
        leads: () => base.leads(feature),
        look: (botId, text) => base.look(feature, botId, text),
        makers: base.makers,
        name: base.name,
        plugins: base.plugins,
        send: async (botId, message) => {
          const sender = senders.get(message.by);
          if (!sender)
            throw new Error(
              `${base.name} can't send by ${message.app}. Update Multibots there.`,
            );
          return sender.send(message, { botId, host: host(sender.feature) });
        },
        relay: base.relay,
        servers: () =>
          base
            .servers()
            .filter((server) => can(server, feature))
            .map(({ cloud, id, name }) => ({ cloud, id, name })),
        routines: { ...base.routines, kinds: triggers },
        shell: async (...command) => {
          for (const { name, unattended } of features) {
            const why = await unattended?.(host(name));
            if (why) throw new Error(why);
          }
          return base.shell(...command);
        },
        asUser: base.asUser,
        sleeps: base.sleeps,
        timeZone: base.timeZone,
        tools: (botId, signal) => base.tools(feature, botId, signal),
        turn: base.turn,
        receive: base.receive,
        voice: base.voice,
        wake: base.wake(feature),
        writes: base.writes,
        shared: {
          ...kept(base, sharedId, feature, turns),
          folder: join(base.dir, sharedId, "files", feature),
          scan: async () => {
            if (await base.replica.scan(sharedId))
              base.changed(sharedId, { feature });
          },
        },
        window: base.window,
      };
      hosts.set(feature, made);
    }
    return made;
  };
  // A feature's host in a bot's turn.
  const inTurn = (feature: string, botId: string | undefined): FeatureHost => {
    const whole = host(feature);
    if (botId === undefined) return whole;
    // Either would wait for the turn it is in, for good.
    const outside = (what: string) => async () => {
      throw new Error(`${what} waits for a bot's turn: not from one.`);
    };
    return {
      ...whole,
      ask: async (name, input, about, failed) =>
        void whole
          .ask(name, input, about, failed)
          .catch((error: unknown) => base.failed(about, error)),
      fire: outside("fire"),
      turn: outside("turn"),
      bots: {
        ...whole.bots,
        send: async (from, to, text, files) => {
          if (to === botId)
            throw new Error(
              "A bot is woken in its own turn with wake, not sent a message.",
            );
          void whole.bots
            .send(from, to, text, files)
            .catch((error: unknown) => base.failed(to, error));
        },
      },
    };
  };
  const ticking = features.filter(({ tick }) => tick);
  const sleeping = features.filter(({ next }) => next);
  const looking = new Set<string>();
  let stops: (() => void)[] = [];
  // What a feature fails at by itself is logged, and the rest go on.
  const guarded = <T>(act: () => T) => {
    try {
      return act();
    } catch (error) {
      base.failed(sharedId, error);
      return undefined;
    }
  };
  const anytime = (name: string, command: string) =>
    byName.get(name)?.anytime?.includes(command as never) ?? false;
  const called = features.filter(({ voiceChat }) => voiceChat);
  return {
    // The files a copy of a bot starts with.
    copied: features.flatMap(({ copied = [] }) => copied),
    anytime,
    // Answers what is asked of a bot of a feature's elsewhere; null for any
    // other.
    elsewhere: (botId: string) => {
      const feature = elsewhere(botId);
      return (
        feature &&
        ((command: BotCommand) =>
          feature.elsewhere!(command, { host: host(feature.name) }))
      );
    },
    host,
    inTurn,
    kinds,
    start: () => {
      stops = features.flatMap(
        ({ name, start }) => guarded(() => start?.(host(name))) ?? [],
      );
    },
    stop: () => {
      for (const stop of stops) guarded(stop);
      stops = [];
    },
    // Each look, for the server to wait for as it stops.
    tick: () =>
      ticking.flatMap(({ name, tick }) => {
        if (looking.has(name)) return [];
        looking.add(name);
        return [
          (async () => tick!(host(name)))()
            .catch((error: unknown) => base.failed(sharedId, error))
            .finally(() => looking.delete(name)),
        ];
      }),
    // When one that sleeps between looks next, if ever.
    next: async (now: number) =>
      Math.min(
        Infinity,
        ...(await Promise.all(
          sleeping.map(async ({ name, next }) => {
            try {
              return (await next!(host(name), now)) ?? Infinity;
            } catch (error) {
              base.failed(sharedId, error);
              return Infinity;
            }
          }),
        )),
      ),
    // Tells the features a voice chat ended.
    voiceChat: async (
      botId: string,
      chat: { began: number; ended: number; turns: VoiceTurn[] },
    ) => {
      for (const feature of called)
        try {
          await feature.voiceChat!(chat, {
            botId,
            host: inTurn(feature.name, botId),
          });
        } catch (error) {
          base.failed(botId, error);
        }
    },
    // What each server says it can do.
    names: features.map(({ name }) => name),
    // Whether a feature takes what a run of its own says.
    answers: (name: string) => Boolean(byName.get(name)?.answered),
    answered: (
      name: string,
      about: string,
      botId: string,
      message: Message,
    ) => {
      const { at, id, role, text } = message;
      return byName.get(name)!.answered!(
        { at, id, role, text },
        { about, botId, host: inTurn(name, botId) },
      );
    },
    wanted: async (
      { about, feature }: { about: string; feature: string },
      botId: string,
    ) =>
      (await byName
        .get(feature)!
        .wanted?.({ about, botId, host: host(feature) })) ?? true,
    // A feature's command, for a bot or for none.
    command: (
      name: string,
      command: string,
      input: unknown,
      botId: string | undefined,
    ) => {
      // Every feature with triggers takes what it fired for a bot.
      if (
        command === fireCommand &&
        botId !== undefined &&
        byName.get(name)?.triggers
      )
        return base.take(botId, input as RoutineEvent).then(() => null);
      const commands = byName.get(name)?.commands;
      if (!commands || !Object.hasOwn(commands, command))
        throw new Error(
          `${base.name} has no ${name} ${command}. Update Multibots there.`,
        );
      return commands[command]!(input, {
        botId,
        host: anytime(name, command) ? host(name) : inTurn(name, botId),
      });
    },
    // What of each goes with a bot shared with someone else.
    shared: async (botId: string) => {
      const skills: GrokRecipe["skills"] = [];
      for (const { name, onShare } of features) {
        const gave = await onShare?.({ botId, host: host(name) });
        skills.push(...(gave?.skills ?? []));
      }
      return { skills };
    },
    imported: async (botId: string, recipe: GrokRecipe) => {
      for (const { name, onImport } of features)
        await onImport?.(recipe, { botId, host: host(name) });
    },
    deleted: async (botId: string) => {
      for (const { name, onDelete } of features)
        try {
          await onDelete?.({ botId, host: host(name) });
        } catch (error) {
          base.failed(botId, error);
        }
    },
    // What of something that happened starts a routine (./routines.ts).
    waiting: (routine: Routine, event: RoutineEvent) => {
      if (!routine.enabled) return null;
      if (event.routineId && event.routineId !== routine.id) return null;
      const kind = triggers.get(event.on);
      const met = triggersOf(routine).filter(
        (trigger): trigger is Extract<Trigger, { kind: "event" }> =>
          trigger.kind === "event" &&
          trigger.on === event.on &&
          Boolean(
            kind &&
            (!kind.matches ||
              guarded(() => kind.matches!(trigger.spec, event))),
          ),
      );
      const found = met.length ? matched(met, event.items) : null;
      return (
        found && {
          ...found,
          what: `started (${[...new Set(met.map(({ words }) => words))].join("; ")})`,
        }
      );
    },
    // What a feature makes of the version of its file here and a newer one
    // come over it, or null for the newer: so too when it makes the newer, or
    // either is no JSON, so that servers that have the same send it no more.
    merge: (path: string, older: string, newer: string) => {
      const merge = byName.get(featureOf(path) ?? "")?.merge;
      if (!merge) return null;
      try {
        const came = JSON.parse(newer) as unknown;
        const made = merge(path, JSON.parse(older), came);
        const both = made === undefined ? undefined : JSON.stringify(made);
        return both === undefined || both === JSON.stringify(came)
          ? null
          : both;
      } catch {
        return null;
      }
    },
    // What the features tell the voice of a bot in a voice chat.
    forVoice: async (botId: string) =>
      (
        await Promise.all(
          features.map(async ({ name, voice }) => {
            try {
              return await voice?.({ botId, host: host(name) });
            } catch (error) {
              base.failed(botId, error);
            }
          }),
        )
      ).filter((said) => said !== undefined),
    // What the features give a run: their tools, the first of a name, what
    // each tells the bot, and what they make of all its tools. One that fails
    // gives none, and the bot is told so; a run stopped meanwhile fails.
    forRun: async (
      begun: () => Omit<Run, "about" | "host" | "card" | "send" | "told">,
      told: { [feature: string]: unknown },
      // What the run answers, when it is a feature's.
      answers: { about: string; feature: string } | null,
      card: (feature: string) => Run["card"],
      onError: (error: unknown) => void,
      // One whose tools are left out, and what any tells the bot, as outside
      // a run.
      without?: string,
    ): Promise<Given> => {
      if (![tooled, prompted, wrapping, reviewers].some(({ length }) => length))
        return nothing;
      const run = begun();
      const of = (feature: Feature): Run => ({
        ...run,
        ...(answers?.feature === feature.name
          ? { about: answers.about }
          : { reads: () => [] }),
        card: card(feature.name),
        host: host(feature.name),
        send: async (message) => {
          if (!senders.has(message.by))
            throw new Error(`Nothing sends by ${message.by}.`);
          if (!drafter)
            throw new Error("There is nothing to review messages with here.");
          return drafter.drafts!(message, of(drafter));
        },
        told: told[feature.name],
      });
      const failed = (feature: Feature, error: unknown) => {
        if (run.signal.aborted) throw error;
        onError(error);
        return `${feature.name} isn't available in this run: ${error instanceof Error ? error.message : String(error)}`;
      };
      const [gave, said] = await Promise.all([
        Promise.all(
          tooled.map(async (feature) => {
            if (feature.name === without) return { feature, tools: {} };
            try {
              return { feature, tools: await feature.tools!(of(feature)) };
            } catch (error) {
              return { failure: failed(feature, error), feature, tools: {} };
            }
          }),
        ),
        Promise.all(
          (without === undefined ? prompted : []).map(async (feature) => {
            try {
              const says = await feature.prompt!(of(feature));
              return {
                feature,
                ...(typeof says === "string" ? { about: says } : says),
              };
            } catch (error) {
              return { about: failed(feature, error), feature };
            }
          }),
        ),
      ]);
      const tools: ToolSet = {};
      const harmless = new Map<string, true | ((input: never) => boolean)>();
      const shown = new Map<string, (input: never) => Promise<Shown | null>>();
      for (const { feature, tools: own } of gave)
        for (const [name, tool] of Object.entries(own)) {
          if (run.looks && !feature.looksWith?.includes(name)) continue;
          if (name in tools)
            onError(
              new Error(
                `${feature.name} gives a tool named ${name}, which another has.`,
              ),
            );
          else {
            tools[name] = tool;
            const plain = feature.harmless?.[name];
            if (plain) harmless.set(name, plain);
            const show = feature.shown?.[name];
            if (show) shown.set(name, (input) => show(input, of(feature)));
          }
        }
      return {
        about: [
          ...said.map(({ about }) => about),
          ...gave.flatMap(({ failure }) => (failure ? [failure] : [])),
        ].filter(Boolean),
        review: reviewers.length
          ? async (call) => {
              const plain = harmless.get(call.tool);
              const said = await shown
                .get(call.tool)?.(call.input as never)
                .catch(() => null);
              const action = {
                ...call,
                harmless:
                  plain === true || Boolean(plain?.(call.input as never)),
                ...(said && { shown: said }),
              };
              for (const feature of reviewers) {
                const verdict = await feature.review!(action, of(feature));
                if (verdict)
                  return "ask" in verdict
                    ? { ask: { ...verdict.ask, feature: feature.name } }
                    : verdict;
              }
            }
          : null,
        news: said.flatMap(({ news }) => (news ? [news] : [])),
        told: Object.fromEntries(
          said.flatMap(({ feature: { name }, told }) =>
            told === undefined ? [] : [[name, told]],
          ),
        ),
        tools,
        wrap: (all) =>
          wrapping.reduce(
            (wrapped, feature) => feature.wrap!(wrapped, of(feature)),
            all,
          ),
      };
    },
  };
};

export type Features = ReturnType<typeof featureSet>;
