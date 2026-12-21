import type { Sender } from "@wrkrsh/webhooks";
import type { BoardElement, BoardFile } from "@wrkrsh/whiteboard/scene";

// What a Multibots GUI and the Multibots runtime say to each other: the
// runtime keeps and runs the bots, finds the user's other computers and
// routes commands to them; a GUI, such as Multibots' window or Multiwork's,
// shows them. They talk over a private local socket (./connect.ts).

// The protocol this package speaks. A runtime answers GUIs of any protocol
// from its `minimum` to its own; a GUI of a newer one has the runtime
// update, and one of an older one than the runtime's `minimum` is too old.
// A feature doesn't raise it: runtimes and GUIs say what they can do by name
// (`can`).
export const protocol = 7;

// What every runtime that takes features can do: their commands and cards,
// a message from one bot to another, and the folder all the bots share.
export const featuresName = "features";

// What every server that rings features can do: a run the user didn't ask for,
// which only looks. One before it would run that as any other.
export const looksName = "looks";
export const screenApprovals = "screen-approvals";

// Whether a computer's runtime can do something beyond its protocol, by
// name: a feature's, `featuresName` or `looksName`. One of a release before it
// can't.
export const can = (host: Pick<Host, "can"> | undefined, name: string) =>
  Boolean(host?.can?.includes(name));

// The folder all of the user's bots share, which every server keeps as it
// keeps a bot's, by its id among them. It is no bot: no server lists it.
export const sharedId = "shared";

// When a routine wakes its bot: a time, once or every week on chosen days,
// or every so many minutes within hours of chosen days; or whenever its
// webhook is called. Days are 0 for Sunday to 6 for Saturday; times are
// wall-clock in `timeZone`, minutes after midnight (`until` up to 1440, the
// day's end), so a routine keeps its time across daylight saving changes.
export type Schedule =
  | { kind: "once"; at: number }
  | {
      kind: "weekly";
      days: number[];
      hour: number;
      minute: number;
      timeZone: string;
    }
  | {
      kind: "every";
      minutes: number;
      days: number[];
      from: number;
      until: number;
      timeZone: string;
    }
  | { kind: "webhook" };

// One of the things that start a routine: a time; a call of its webhook; or
// something that happens, of a kind a feature declares (`on`), such as mail
// that comes in, with what it waits for in words and, for that feature alone,
// as it keeps it. One of the last two may be narrowed: to what meets every
// condition of `where` on its fields, and then to what fits a description
// (`only`), which a model checks before a run starts.
export type Trigger =
  | { kind: "schedule"; schedule: Exclude<Schedule, { kind: "webhook" }> }
  | ({ kind: "webhook" } & Narrowed)
  | ({ kind: "event"; on: string; words: string; spec: unknown } & Narrowed);
export type Narrowed = { where?: Condition[]; only?: string };
// A field, by its path ("body.action"), that is one of some values, or holds
// one of them, whatever their case; or that does neither.
export type Condition = {
  field: string;
  is: "is" | "isNot" | "contains" | "lacks";
  values: string[];
};

// A run of a routine: what started it, which may be the user, to test it or
// with a button elsewhere, as on a page; and once it ended, when, and why it
// failed if it did. It runs until then.
export type RoutineRun = {
  id: string;
  at: number;
  by: "schedule" | "webhook" | "event" | "test" | "user";
  endedAt?: number;
  error?: string;
};

// What routines are held to, so a busy trigger can't run away with the user's
// model: how many a bot has, and the triggers of each; the runs kept of each;
// the minutes between scheduled runs; and the runs started within an hour, of
// one and of them all.
export const routineLimits = {
  hourly: { all: 300, one: 200 },
  minutes: 5,
  routines: 50,
  runs: 20,
  triggers: 8,
};

// How a bot sounds in a voice chat. On ChatGPT the voices are those of
// Codex's voice mode (gpt-live-1-codex); its calls take nothing but the
// voice, so the pace and the language are asked of the voice in words.
// Asked to, it speaks slower, but no faster than it does. On the user's own
// speech model the voice is one its server offers.
export type VoiceSettings = {
  voice: string;
  // Null for the speech server's default.
  ownVoice: string | null;
  speed: "normal" | "slow";
  // Null to speak whatever the user speaks.
  language: string | null;
};

// What a bot wears on its avatar.
export type Accessories = {
  hat: "none" | "beanie" | "cap" | "top-hat" | "party";
  glasses: "none" | "round" | "square" | "sunglasses";
};

// A bot of Grok Bot's, in the recipe Grok Bot shares its templates in: its
// profile (`description` is its instructions), what it remembers, its
// skills, routines and plugins, and the skill it starts with. A bot read
// from Grok Bot's app on this computer has its profile alone.
type GrokPiece = { name: string; description: string; content: string };
export type GrokRecipe = {
  profile: { name: string; description: string; avatarColor?: string };
  memory: {
    kind?: string | null;
    createdAt?: string | null;
    content: string;
  }[];
  skills: GrokPiece[];
  routines: GrokPiece[];
  plugins: { name: string }[];
  gettingStarted?: { skill: string };
};

// Whether a host's bots can see and use its screen, through the Multidesktop
// Multibots carries: they can, or the system has yet to allow it, or the host
// has no screen for them.
export type Screen = "ready" | "blocked" | null;

// A Multibots client: this computer, another of the user's on their tailnet,
// or Multibots Cloud, a server of theirs that Multibots hosts. A server keeps
// a copy of every bot and runs them; a computer with server mode off only
// shows them, as the phone does.
export type Host = {
  id: string;
  name: string;
  os: string;
  self: boolean;
  online: boolean;
  server: boolean;
  // How many bots it holds now, running or in a voice chat: a bot's next
  // run goes to the server holding the fewest.
  running: number;
  // What its bots run on first: ChatGPT, Grok, or the id of a model the user
  // hosts; null while it has none, and its bots cannot answer.
  model: string | null;
  // What its voice chats run on: ChatGPT's voice mode, or the user's own
  // transcription and speech models with the voices the first speech
  // server offers; null while it has neither.
  voice: { kind: "chatgpt" } | { kind: "own"; voices: string[] } | null;
  screen: Screen;
  // The protocol its runtime speaks; left out by one of before 5.
  protocol?: number;
  // It is Multibots Cloud.
  cloud?: boolean;
  // What its runtime can do beyond its protocol, by name (`can`); left out
  // by one of before features.
  can?: string[];
};

// The server a bot runs on when the user picked one, by its host's id and its
// name, shown while it is offline.
export type RunsOn = { id: string; name: string };

// Whether a server knows which server the user has a bot run on: one that
// doesn't runs it anywhere.
export const knowsRunsOn = ({ protocol: spoken = 0 }: Pick<Host, "protocol">) =>
  spoken >= 6;

// What a bot is doing, as the server writing it says: what it works on
// while it runs, the voice chat it is in, by its call's id, and, when what it
// works on answers a feature rather than its conversation, what that is
// (`Bot.workingOn`).
export type BotStatus = {
  working: string | null;
  call: string | null;
  workingOn?: string;
};

// A file sent with a message, kept in the bot's folder.
export type Attachment = {
  name: string;
  // In the bot's folder.
  path: string;
  size: number;
  type: string;
  // An image's or a video's, in pixels, when known.
  width?: number;
  height?: number;
};

// What a file is, by its name's extension, for one nothing else says.
const fileTypes: { [extension: string]: string } = {
  aac: "audio/aac",
  avif: "image/avif",
  bmp: "image/bmp",
  css: "text/css",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  eml: "message/rfc822",
  flac: "audio/flac",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  ico: "image/x-icon",
  ipynb: "application/x-ipynb+json",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  m4a: "audio/mp4",
  m4v: "video/mp4",
  md: "text/markdown",
  mjs: "text/javascript",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  pdf: "application/pdf",
  png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  svg: "image/svg+xml",
  tsv: "text/tab-separated-values",
  txt: "text/plain",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
  xhtml: "text/html",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  yaml: "application/yaml",
  yml: "application/yaml",
  zip: "application/zip",
};
export const fileType = (name: string) =>
  fileTypes[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ??
  "application/octet-stream";

export type Message = {
  id: string;
  role: "user" | "bot" | "error";
  text: string;
  at: number;
  attachments?: Attachment[];
  // Files in its folder the bot shows the user, such as an image it made.
  // `text` says which in plain words, for a GUI that doesn't draw them.
  files?: Attachment[];
  // The message it replies to, as that said when it was quoted.
  replyTo?: Quote;
  // Another conversation's message it passes on.
  forwarded?: Forwarded;
  // The emoji the user reacted to it with, in the order they picked them.
  reactions?: string[];
  // The user changed what it says since sending it.
  edited?: boolean;
  // A text the bot wrote for the user to send, shown as a card with Send and
  // Don't send (`draft.decide`). `text` says the same in plain words, for a
  // GUI that doesn't know it.
  draft?: Draft;
  // What a feature shows in it for the user to decide (`card.decide`), each a
  // card of its kind. `text` says the same in plain words, for a GUI that
  // doesn't know cards.
  cards?: Card[];
  // What the user said of parts of something a feature shows, sent with it.
  // Of one sent with no words of its own, `text` says them (`commentsText`),
  // for a GUI that doesn't know them.
  comments?: Comment[];
  // It shows what the user did themselves, so it isn't news to them.
  known?: boolean;
  // The bot of the user's that sent it, for one a bot sends another: its
  // role is the user's, for a GUI that doesn't know it.
  from?: { botId: string; name: string };
  // The bot of the user's it went to, for one this bot sent another: there it
  // is the message `from` this one.
  to?: { botId: string; name: string };
};

// What the user said of one part of something a feature shows, such as a chart
// of a page: the part as they know it (`on`), what they said, and what tells
// the bot alone which part it is.
export type Comment = {
  feature: string;
  on: string;
  text: string;
  part: string;
};
export const commentsText = (comments: Comment[]) =>
  comments.map(({ on, text }) => `${on}: ${text}`).join("\n");

// Something a feature shows in a bot's conversation for the user to decide,
// such as a bot it suggests or an action it asks leave for: `waiting` for
// them, then `done`, as one that only shows something is from the start.
// `data` is its kind's own, as that feature's window
// draws it; `text` says it, and what came of it, in plain words, for a
// window that doesn't know the kind and for the bot's next run.
export type Card<D = unknown> = {
  id: string;
  kind: string;
  state: "waiting" | "done";
  // What the user chose, once they did.
  choice?: string;
  // When it came to this state, later than the one before.
  at: number;
  text: string;
  data: D;
};

// How many of a message's cards wait for the user.
export const waitingCards = ({ cards }: Pick<Message, "cards">) =>
  cards?.reduce((sum, { state }) => sum + Number(state === "waiting"), 0) ?? 0;

// What a bot whose cards wait says of itself.
export const cardsWaiting = (cards: number) =>
  cards === 1
    ? "A card waits for your answer"
    : `${cards} cards wait for your answer`;

// Why a GUI cannot ask anything of features now; null when it can. The
// runtime it asks through sends what it asks to a server that knows it, and
// one of before features would send it to any, which may drop it unanswered.
export const featuresHold = (hosts: Pick<Host, "name" | "can" | "self">[]) => {
  const here = hosts.find(({ self }) => self);
  return !here || can(here, featuresName)
    ? null
    : `Update Multibots on ${here.name} first.`;
};

// Why the user cannot decide a card of a feature's now, as its buttons say
// it; null when they can. The server writing the bot decides it, so one that
// doesn't know the feature, or can't be seen to, holds it.
export const cardHold = (
  feature: string,
  { server }: Pick<Bot, "server">,
  hosts: Pick<Host, "id" | "name" | "can" | "self">[],
) => {
  const writer = hosts.find(({ id }) => id === server);
  return (
    featuresHold(hosts) ??
    (!writer
      ? "The computer running this bot can't be reached."
      : can(writer, feature)
        ? null
        : `Update Multibots on ${writer.name} first.`)
  );
};

// A text to send from the user's Messages, which leaves only once they press
// Send. It is `waiting` for them, then `notSent`, or `sending` until the Mac
// that sends it says how it went: `sent`; `failed`, not sent, for `error`,
// which they may send again; or `unsure`, as when that Mac stopped while
// sending it, which is never sent again.
export type Draft = {
  kind: "imessage";
  // Who it goes to, as the user's Contacts name them, else their number or
  // address; a group by its name, or everyone in it.
  to: string;
  // Their number or email address; null for a group.
  address: string | null;
  // The conversation it goes to, by its id in Messages; null for someone the
  // user has none with yet.
  chat: string | null;
  text: string;
  // The Mac that sends it, by its host's id.
  hostId: string;
  state: "waiting" | "notSent" | "sending" | DraftOutcome["state"];
  // When it came to this state, later than the one before.
  at: number;
  error?: string;
  // Where Multiwork shows it, for one written while answering Multiwork.
  multiwork?: DraftMail;
};
// The account that asked and the wake that did, whose one email there the
// draft is under; that email's id, once it is sent; and the `at` of what
// Multiwork last took of the draft.
export type DraftMail = {
  account: string;
  wake: string;
  mail?: string;
  told?: number;
};
export type DraftOutcome = {
  state: "sent" | "failed" | "unsure";
  at: number;
  error?: string;
};

// Whether the user has yet to send a draft or not.
export const undecided = (draft: Pick<Draft, "state"> | undefined) =>
  draft?.state === "waiting" || draft?.state === "failed";

// Whether one copy of a draft says more than another: one sent was sent, else
// the one that changed last. Never both of each other, so two servers that
// merge their copies end with the same, and so does an app that has two.
export const furtherDraft = (
  a: Pick<Draft, "at" | "state">,
  b: Pick<Draft, "at" | "state"> | undefined,
) => !b || (b.state !== "sent" && (a.state === "sent" || a.at > b.at));

// Whether a computer's runtime knows drafts: one that doesn't drops what the
// user decides of one.
export const knowsDrafts = ({ protocol: spoken = 0 }: Pick<Host, "protocol">) =>
  spoken >= 5;

// Why the user cannot decide a draft now, as its card's buttons say it. The
// server writing the bot keeps what they decide, so one that is too old, or
// that can't be seen not to be, holds both; the draft's own Mac sends it, as
// a server, so one that is away or has server mode off holds Send.
export const draftHolds = (
  { hostId }: Pick<Draft, "hostId">,
  { server }: Pick<Bot, "server">,
  hosts: Pick<Host, "id" | "name" | "online" | "protocol" | "server">[],
): { decline: string | null; send: string | null } => {
  const writer = hosts.find(({ id }) => id === server);
  if (!writer || !knowsDrafts(writer)) {
    const held = writer
      ? `Update Multibots on ${writer.name} first.`
      : "The computer running this bot can't be reached.";
    return { decline: held, send: held };
  }
  const mac = hosts.find(({ id }) => id === hostId);
  return {
    decline: null,
    send: !mac
      ? "The Mac that sends it isn't online."
      : !mac.online
        ? `${mac.name} sends it, and isn't online.`
        : !mac.server
          ? `${mac.name} sends it. Turn on server mode there.`
          : null,
  };
};

// A conversation with one of its drafts as the user decided it, once a
// server took that, unless the draft has moved on since.
export const withDecided = <T extends { messages: Message[] }>(
  conversation: T,
  messageId: string,
  { at }: Pick<Draft, "at">,
  send: boolean,
): T => ({
  ...conversation,
  messages: conversation.messages.map((each) =>
    each.id === messageId && each.draft?.at === at
      ? {
          ...each,
          draft: { ...each.draft, state: send ? "sending" : "notSent" },
        }
      : each,
  ),
});

// What became of a draft, which its card says after who it is to; null while
// it is undecided.
export const draftOutcome = ({ at, state }: Pick<Draft, "at" | "state">) => {
  if (state === "notSent") return "Not sent";
  if (state === "sending") return "Sending";
  if (state === "unsure") return "It may not have been sent. Check Messages.";
  if (state !== "sent") return null;
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return date.toDateString() === new Date().toDateString()
    ? `Sent ${time}`
    : `Sent ${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
};

// What a bot whose drafts wait says of itself.
export const draftsWaiting = (drafts: number) =>
  drafts === 1
    ? "A text waits for you to send it"
    : `${drafts} texts wait for you to send them`;

export type Quote = {
  messageId: string;
  role: Message["role"];
  // The bot that sent it, when another of the user's did.
  from?: string;
  text: string;
};
export type Forwarded = { author: string; text: string };

// The reactions a message offers.
export const quickReactions = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

// A message's reactions with `emoji` added, or taken back if it was there.
export const toggleReaction = (reactions: string[] = [], emoji: string) => {
  const next = reactions.includes(emoji)
    ? reactions.filter((each) => each !== emoji)
    : [...reactions, emoji];
  return next.length ? next : undefined;
};

// A file on its way to a bot, its bytes in base64.
export type Upload = { name: string; type: string; data: string };

// How many files a message carries, and how large each may be.
export const uploadLimits = { count: 10, bytes: 25 * 1024 * 1024 };

export type Bot = {
  id: string;
  // The server running it now, or that would run it.
  server: string;
  name: string;
  hue: number;
  accessories?: Accessories;
  instructions: string;
  createdAt: number;
  // Pinned to the top of every client's sidebar, and when.
  pinnedAt: number | null;
  // The server it runs on, waiting while that is offline; null, or left out,
  // for any.
  runsOn?: RunsOn | null;
  voice: VoiceSettings;
  // The voice chat it is in, by its call's id.
  call: string | null;
  // What it is doing while it runs.
  working: string | null;
  // What that answers when it isn't its conversation: a feature's name and
  // the feature's own name for it, as `groups:<id>` for a group chat.
  workingOn?: string;
  last: Message | null;
  // How many of its drafts wait for the user to send them or not; left out
  // by a server of before them.
  drafts?: number;
  // How many of its cards wait for the user to decide them; left out by a
  // server of before them, and with none.
  waiting?: number;
  // The cards, by id, that its runs answering a feature wait on, with what
  // each answers as `workingOn` says it, so the feature's place shows them
  // too; left out with none.
  asking?: { on: string; cards: string[] }[];
};

export type Routine = {
  id: string;
  title: string;
  instructions: string;
  schedule: Schedule;
  // What starts it, when `schedule` alone doesn't say: that is then the first
  // time among them, or a webhook, for a GUI that doesn't know them.
  triggers?: Trigger[];
  enabled: boolean;
  nextRunAt: number | null;
};

export type BotFile = { path: string; size: number; modifiedAt: number };

// A webhook routine's webhook as the user sees it: where it is called, who
// calls it, the secret that sender proves itself with (null until the user
// pastes the sender's own), and whether the relay has it as it is.
export type Webhook = {
  url: string;
  sender: Sender;
  secret: string | null;
  registered: boolean;
};

export type BotDetail = {
  bot: Bot;
  messages: Message[];
  // What the bot wrote last of what it has in progress, shown after its
  // messages.
  recap: string | null;
  routines: Routine[];
  // Its webhook routines' webhooks, by routine, for the user to copy: never
  // in what the bot sees.
  webhooks: Record<string, Webhook>;
  // Its routines' newest runs, newest first, by routine; left out by a server
  // of before them, and with none.
  runs?: Record<string, RoutineRun[]>;
  // What is in its folder.
  files: BotFile[];
  // The shell commands it ran most recently, newest last.
  commands: string[];
};

// What a client asks the servers, its own or another's over the tailnet:
// a bot's go to the server that writes it.
export type Commands = {
  "bots.list": { args: Record<never, never>; result: Bot[] };
  "bot.get": { args: { botId: string }; result: BotDetail | null };
  "bot.create": {
    args: {
      name: string;
      hue: number;
      instructions: string;
      accessories?: Accessories;
    };
    result: Bot;
  };
  // A bot brought over from Grok Bot: it sets up what its recipe holds
  // beyond its name and instructions on its first run.
  "bot.import": {
    args: { recipe: GrokRecipe; hue: number; accessories?: Accessories };
    result: Bot;
  };
  "bot.update": {
    args: {
      botId: string;
      name?: string;
      hue?: number;
      accessories?: Accessories;
      instructions?: string;
      pinned?: boolean;
      runsOn?: RunsOn | null;
      voice?: VoiceSettings;
    };
    result: null;
  };
  "bot.delete": { args: { botId: string }; result: null };
  "bot.send": {
    args: {
      botId: string;
      text: string;
      uploads: Upload[];
      // The id of the message of this conversation it replies to.
      replyTo?: string;
      forwarded?: Forwarded;
      // Taken only by a server that has their features.
      comments?: Comment[];
      // The bot sending it, by id, when another of the user's bots does.
      from?: string;
    };
    result: Message;
  };
  "bot.stop": { args: { botId: string }; result: null };
  "message.react": {
    args: { botId: string; messageId: string; emoji: string };
    result: null;
  };
  // Only the user's own messages are edited and deleted.
  "message.edit": {
    args: { botId: string; messageId: string; text: string };
    result: null;
  };
  "message.delete": {
    args: { botId: string; messageId: string };
    result: null;
  };
  // The user sends a message's draft, or doesn't. It settles once that is
  // kept; how the sending went shows in the draft.
  "draft.decide": {
    args: { botId: string; messageId: string; send: boolean };
    result: null;
  };
  // The server writing a bot asks the Mac of a draft the user sent to send
  // it: it does so once however often it is asked, only a draft its own copy
  // of the conversation has as `sending`.
  "draft.send": {
    args: { hostId: string; botId: string; messageId: string };
    result: DraftOutcome;
  };
  // The user decides a message's card: `choice` is one its kind offers, and
  // `input` what they entered with it. It settles once its feature has done
  // what that takes and the card is kept; one decided already settles for
  // the same choice, and fails for another.
  "card.decide": {
    args: {
      botId: string;
      messageId: string;
      cardId: string;
      choice: string;
      input?: unknown;
    };
    result: null;
  };
  // A command of a feature's, by the feature's name and its own: about a
  // bot, which goes to the server writing it, or about none, which the server
  // `hostId` names answers, else any that knows the feature. Each feature
  // types its own (`FeatureCommands`).
  feature: {
    args: {
      feature: string;
      name: string;
      botId?: string;
      hostId?: string;
      input?: unknown;
    };
    result: unknown;
  };
  // A voice chat: on ChatGPT, the bot's host places the call for the
  // window's WebRTC offer and answers with the call's. On the user's own
  // models there is no offer: the window sends what the user says with
  // voice.hear and plays what voice.listen brings.
  "voice.start": {
    args: { botId: string; sdp: string | null };
    result: { callId: string; sdp: string | null };
  };
  "voice.stop": { args: { botId: string; callId: string }; result: null };
  // Something the user said, as WAV in base64.
  "voice.hear": {
    args: { botId: string; callId: string; audio: string };
    result: null;
  };
  // The next thing the bot says, as audio in base64; none when it says
  // nothing for a while, and ended once the call is over.
  "voice.listen": {
    args: { botId: string; callId: string };
    result: { clip: { audio: string; type: string } | null; ended: boolean };
  };
  // Watching a server's screen: it answers the window's WebRTC offer.
  "screen.view": {
    args: { hostId: string; sdp: string };
    result: { session: string; sdp: string };
  };
  "screen.close": { args: { hostId: string; session: string }; result: null };
  "routine.enable": {
    args: { botId: string; routineId: string; enabled: boolean };
    result: null;
  };
  // Who calls a webhook routine, or the secret of a sender that makes its
  // own, which the user pastes.
  "routine.webhook": {
    args: { botId: string; routineId: string; sender: Sender; secret?: string };
    result: null;
  };
  // A file of the bot's, base64.
  "file.read": { args: { botId: string; path: string }; result: string };
  // The whiteboard the bot and the user draw on: its elements, and the ids
  // of its images' files, each read once by `whiteboard.file`.
  "whiteboard.get": {
    args: { botId: string };
    result: { elements: BoardElement[]; files: string[] };
  };
  // The board as the bot sees it, a PNG in base64, for a window that does
  // not draw it itself, such as the phone's; null while nothing is drawn.
  "whiteboard.image": { args: { botId: string }; result: string | null };
  // The elements a window changed, merged into the board.
  "whiteboard.save": {
    args: { botId: string; elements: BoardElement[] };
    result: null;
  };
  "whiteboard.file": { args: { botId: string; id: string }; result: BoardFile };
  // An image's file a window added, as Excalidraw gives it.
  "whiteboard.addFile": {
    args: {
      botId: string;
      file: { id: string; mimeType: string; dataURL: string };
    };
    result: null;
  };
};

// A feature's commands, by name: what each takes and answers.
export type FeatureCommands = {
  [name: string]: { input: unknown; result: unknown };
};

export type CommandName = keyof Commands;
export type Command = {
  [K in CommandName]: { type: K } & Commands[K]["args"];
}[CommandName];
export type ResultOf<K extends CommandName> = Commands[K]["result"];

// Something about the bots changed: one of them, only its whiteboard, or
// which there are; or, with `sharedId` for its bot, what a feature keeps in
// the folder they share, by the feature's name.
export type Change = {
  botId: string | null;
  whiteboard?: true;
  feature?: string;
};

export type AccountState = {
  signedIn: boolean;
  email: string | null;
  // A sign-in waiting for its code to be entered.
  pending: { code: string; url: string } | null;
};

// The models this computer's user hosts, each a server behind an
// OpenAI-style API, in lists with ChatGPT's place ("chatgpt") — and Grok's
// ("grok") for bots — among them: the bots' models, which bots try in order;
// the voice's transcription and speech models; and those that make images and
// videos for the bots, tried in order, without ChatGPT for videos, as it makes
// none. A voice chat runs on ChatGPT's voice when it comes first, else on the
// user's models once there is one of each kind, which hearing and speaking each
// try in order.
export type ModelList = "bots" | "voice" | "images" | "videos";
export type OwnModelKind =
  | "bots"
  | "transcription"
  | "speech"
  | "images"
  | "videos";
export type OwnModel = {
  id: string;
  kind: OwnModelKind;
  model: string;
  address: string;
};
export type BuiltInModel = "chatgpt" | "grok";
export type OwnModelsState = {
  bots: (OwnModel | BuiltInModel)[];
  voice: (OwnModel | "chatgpt")[];
  images: (OwnModel | "chatgpt")[];
  videos: (OwnModel | "chatgpt")[];
};
// The context window a chat model is taken to have when neither the user
// nor its server says.
export const defaultContextWindow = 128_000;
// What connecting a model takes: the server's address, the model's id
// (the server's first when blank), its key, when it takes one, and for a
// chat model its context window in tokens (the server's when blank).
export type OwnModelInput = {
  address: string;
  model: string;
  key: string;
  window: string;
};

// The Multidesktop client this server's runtime carries, through which its
// bots use its screen: its version, null in a runtime without one; and the
// user's other computers they reach through Multidesktop's cloud, null until
// m11 is signed in to it.
export type MultidesktopState = {
  version: string | null;
  computers: string[] | null;
  // Stable Multidesktop ids keyed by the names the tools accept.
  desktopIds?: Record<string, string>;
  signingIn: boolean;
};

// Whether this computer's bots read the user's Messages and write texts for
// them to send: it can't be had here (`none`), as on a computer that isn't a
// Mac or isn't a server; the user hasn't allowed it (`off`); macOS has yet to
// be told to let Multibots Messages read them (`needsDisk`, its Full Disk
// Access) or send from Messages (`needsMessages`); or they do (`ready`).
export type ImessageState =
  | "none"
  | "off"
  | "needsDisk"
  | "needsMessages"
  | "ready";

// This computer's Chrome, in which its bots use tabs of their own through
// the Multibots extension: whether it was set up, and whether the extension
// is connected.
export type ChromeState = { setUp: boolean; connected: boolean };

// An app this computer's bots reach through Composio, by Composio's slug:
// connected, never connected, or connected once and needing a new sign-in.
export type Plugin = {
  slug: string;
  name: string;
  logo: string | null;
  status: "connected" | "notConnected" | "needsReconnecting";
};

export type PluginsState = {
  // Whether this computer has a Composio key.
  composio: boolean;
  // The apps whose sign-ins are open in the browser, by their slugs.
  connecting: string[];
};

export type PairingState = {
  // This computer's pairing code, in groups.
  code: string;
  // The user's computers whose Multibots holds another code, by their names
  // on the tailnet.
  unpaired: string[];
};

export type ChannelName = "stable" | "nightly";

// What the runtime tells every GUI about this computer and the user's.
// This computer's link to the user's Multiwork, whose bots are these:
// Multiwork wakes a bot by mail it sees, and the bot answers by mail there.
// `userId` is the Multiwork account the link acts as, by its WorkOS user
// id; `email` is its email as Multiwork last named it.
export type MultiworkState = {
  // The account linked, once Multiwork took this computer's bots.
  linked: { url: string; email: string; userId: string } | null;
  // A link waiting for the user to allow it in their browser, then for
  // Multiwork to take this computer's bots the first time.
  linking: "browser" | "publishing" | null;
  // Taking this computer's bots off Multiwork, to unlink it.
  unlinking: boolean;
  // Why linking, publishing the bots or unlinking failed last, or why
  // Multiwork dropped the link.
  error: string | null;
};

export type RuntimeState = {
  // The runtime's release, 0.0.0 for a build from source.
  version: string;
  // This computer's user, by name.
  user: string;
  // This computer first.
  hosts: Host[];
  chatgpt: AccountState;
  grok: AccountState;
  ownModels: OwnModelsState;
  plugins: PluginsState;
  pairing: PairingState;
  // Multibots Cloud, turned on for the user's computers: `online` while this
  // one reaches it.
  cloud: "off" | "offline" | "online";
  tailscale: "running" | "stopped" | "missing";
  multidesktop: MultidesktopState;
  chrome: ChromeState;
  imessage: ImessageState;
  multiwork: MultiworkState;
  // Why the runtime hasn't started, while it waits; null once it has. The
  // Multibots app from before the runtime still holds what it sealed
  // (`held`, in words: "your ChatGPT sign-in"), or is open and runs the bots
  // itself (`appOpen`). Until it starts, the runtime runs no bot and writes
  // nothing: it starts once the latest Multibots app hands everything over,
  // or the user goes on without it (`goOnWithout`) with that app closed.
  // Neither, for a few seconds after it starts with a Multibots app open,
  // until it can tell that app is the latest (which connects) or the one from
  // before (which never does). Everything else is empty meanwhile, and other
  // commands are refused.
  waiting: { held: string[]; appOpen: boolean } | null;
  // Whether this computer tells us which features are used and what fails.
  analytics: boolean;
};

// What a GUI asks the runtime, each settling with its result.
export type Runtime = {
  state: () => RuntimeState;
  call: <K extends CommandName>(
    command: { type: K } & Commands[K]["args"],
  ) => ResultOf<K>;
  // Makes this computer a server, or only a client once another server has
  // every bot.
  setServer: (on: boolean) => void;
  signIn: () => void;
  signOut: () => void;
  signInGrok: () => void;
  signOutGrok: () => void;
  // Takes another computer's pairing code, or makes a new one (null).
  pair: (code: string | null) => void;
  // Turns Multibots Cloud on for the user's computers, with an invite and the
  // Anthropic API key its bots run on, or gives it another key.
  turnOnCloud: (invite: string, key: string) => void;
  changeCloudKey: (key: string) => void;
  // Turns it off for all of them, once one of them has every bot.
  turnOffCloud: () => void;
  // The models a server serves, with the context window it says each has,
  // for the model and context window fields to suggest.
  servedModels: (
    address: string,
    key: string,
  ) => { id: string; contextWindow: number | null }[];
  // Checks the server answers before keeping it, unless its attempt is
  // cancelled first; settles with the kept model's id.
  connectModel: (
    kind: OwnModelKind,
    input: OwnModelInput,
    attempt: string,
  ) => string;
  cancelConnectModel: (attempt: string) => void;
  disconnectModel: (id: string) => void;
  // A list of models in a new order, by id ("chatgpt" for ChatGPT, "grok" for
  // Grok).
  orderModels: (list: ModelList, order: string[]) => void;
  // Checks a Composio key works before keeping it; an empty one removes it.
  setComposioKey: (key: string) => void;
  // A page of the apps Composio offers, or only those connected.
  plugins: (query: {
    search: string;
    cursor: string | null;
    connected: boolean;
  }) => {
    plugins: Plugin[];
    cursor: string | null;
  };
  // Asks for the app's sign-in, which the runtime has a GUI open (`open`).
  connectPlugin: (slug: string) => void;
  disconnectPlugin: (slug: string) => void;
  // Asks the system to let bots see and use this computer's screen.
  allowScreen: () => void;
  // Lets bots read the user's Messages and write texts for them to send, or
  // shows what macOS still needs told: opens the setting, or has it ask.
  allowImessage: () => void;
  // Sets this computer's Chrome up for the extension: the folder Chrome
  // loads it from, for the GUI to show.
  setUpChrome: () => string;
  // Signs m11 in to Multidesktop's cloud, so bots reach the user's other
  // computers.
  signInMultidesktop: () => void;
  // Links this computer to the user's Multiwork, opening its sign-in in
  // the browser (`open`), and settles once they allow it: a Multiwork app
  // names its origin and the account it is signed in as (its WorkOS user
  // id, and its email for messages), and the link is made, replacing the
  // one before, only as that account; Multibots' own app names none, for
  // the runtime's own Multiwork as whoever allows it. Or unlinks it, a link
  // being made included, which takes its bots off Multiwork.
  linkMultiwork: (to?: { url: string; userId: string; email: string }) => void;
  unlinkMultiwork: () => void;
  // The bots of Grok Bot's app on this computer, to bring over.
  grokBots: () => GrokRecipe[];
  setAnalytics: (on: boolean) => void;
  // The feature flags on in the GUI, by id, which analytics and log records
  // name. The first report of a launch means a GUI opened.
  setFlags: (flags: string[]) => void;
  // What the GUI asking can do beyond its protocol, by name, as a runtime
  // says of itself (`Host.can`): the features it has a window for. A runtime
  // of before features has no such method.
  windowCan: (names: string[]) => void;
  // An action the user took in a GUI alone, and whether it worked.
  track: (action: string, succeeded: boolean) => void;
  // What a GUI failed at, for analytics: never its message.
  reportError: (scope: string, msg: string, error: unknown) => void;
  // Where a bot's file, or its folder without `path`, is on this computer
  // when it is a server, for a GUI to open; null on a computer that only
  // shows the bots, which reads the file with `file.read` instead.
  localPath: (botId: string, path: string | null) => string | null;
  // How the GUI draws a bot's whiteboard with no window open, for
  // view_whiteboard: a command that reads `{ elements, files }` as JSON on
  // its stdin and writes the PNG in base64 on its stdout.
  registerRenderer: (command: string[]) => void;
  // The files of the data folder still sealed by the Multibots app of
  // before the runtime, by their paths in it, which that app's identity
  // alone opens. The runtime waits to start until each is handed over.
  sealedFiles: () => string[];
  // One of them, opened: the runtime seals it its own way, and replaces
  // the app's bytes only once it has opened its own copy again. With
  // `opened` false the app could not open it, as the app before the runtime
  // could not either: the runtime keeps its bytes beside it, goes on without
  // it, and answers what the user can do instead.
  handOver: (path: string, value: unknown, opened: boolean) => string | null;
  // Starts the runtime without what the Multibots app from before it still
  // holds, which stays beside each file as `<file>.multibots-app`; refused
  // while that app is open. The user sets it up again: signs in, pairs.
  goOnWithout: () => void;
  // Installs the newest release, which the runtime then moves to at once:
  // its own channel's, or for a GUI that needs a newer protocol than this
  // runtime speaks, the GUI's channel's. Refused when no release newer than
  // this one is out and this one is older than the GUI needs. A GUI of any
  // protocol may ask this.
  update: (request?: { channel: ChannelName; protocol: number }) => {
    latest: string;
    available: boolean;
  };
  // Stops the runtime, as `multibots down` does after the login service.
  quit: () => void;
};
export type Method = keyof Runtime;
export type Args<M extends Method> = Parameters<Runtime[M]>;
export type Result<M extends Method> = ReturnType<Runtime[M]>;

// What the runtime tells GUIs as it happens: its state, a change to the
// bots, and a page for the user to open in the browser, such as a sign-in.
export type RuntimeEvents = {
  state: RuntimeState;
  change: Change;
  open: string;
};
