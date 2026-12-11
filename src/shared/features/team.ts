import type { Accessories, Bot, Command } from "@wrkrsh/multibots-runtime";

// Team bots (relay/src/team.ts): a bot shared with other people, hosted in an
// object of its own at the relay. Each person in it, its owner or a member,
// has an address there and a code of their own, which their requests are
// signed with as one computer's to another are (src/shared/peer.ts).

// What its owner sets of a team bot.
export type TeamBot = {
  name: string;
  hue: number;
  accessories: Accessories;
  instructions: string;
};

// Someone a team bot is shared with, as its owner sees them: `link` is their
// invitation's while they have yet to join.
export type TeamMember = { id: string; name: string; link: string | null };

// Something a team bot was taught for everyone in it, who taught it, by their
// id and name, and when. One its owner didn't is `waiting` until they approve
// it, and the bot knows it from then on, in place of the one it `replaces`.
export type TeamLesson = {
  id: string;
  text: string;
  person: string;
  by: string;
  at: number;
  waiting: boolean;
  replaces?: string;
};

// A team bot as someone in it sees it. Its instructions, who it is shared
// with and what it learned are for its owner alone.
export type TeamView = Omit<TeamBot, "instructions"> & {
  id: string;
  role: "owner" | "member";
  // The one asking, and the bot's owner.
  you: string;
  owner: string;
  instructions: string | null;
  members: TeamMember[] | null;
  lessons: TeamLesson[] | null;
  // Their own chat with it, which nobody else in it sees, as a window lists a
  // bot: its id is `teamBotId`, and so is its server's.
  chat: Bot;
};

// A team bot's id as a window has it, one of the feature's own
// (`Feature.elsewhere`).
const prefix = "team-";
export const teamBotId = (team: string) => `${prefix}${team}`;
export const teamOf = (botId: string) =>
  botId.startsWith(prefix) ? botId.slice(prefix.length) : null;

// What someone may ask of their own chat: what a window asks of a bot, but to
// change or delete the bot, and what a hosted bot has none of, voice chats and
// texts to send.
export const chatAsks = [
  "bot.get",
  "bot.send",
  "bot.stop",
  "card.decide",
  // Testing and deleting a routine.
  "feature",
  "file.read",
  "message.delete",
  "message.edit",
  "message.react",
  "routine.enable",
  "routine.webhook",
  "whiteboard.addFile",
  "whiteboard.file",
  "whiteboard.get",
  "whiteboard.image",
  "whiteboard.save",
] as const satisfies Command["type"][];
type Asked = Extract<Command, { type: (typeof chatAsks)[number] }>;
type InChat<C> = C extends unknown ? Omit<C, "botId" | "from"> : never;
export type ChatCommand = InChat<Asked>;

// What someone in a team asks of it, by path. Only its owner asks what is
// under "/owner".
export type TeamAsks = {
  "/view": { input: null; result: TeamView };
  // Answers as a server does for a bot.
  "/chat": { input: ChatCommand; result: unknown };
  // Their chat goes with them, as it does for a member its owner removes.
  "/leave": { input: null; result: null };
  "/owner/change": { input: Partial<TeamBot>; result: null };
  "/owner/invite": { input: { name: string }; result: TeamMember };
  // A member, or an invitation nobody joined with yet.
  "/owner/remove": { input: { id: string }; result: null };
  // Approves what a member taught it, or lets go of it or of something it
  // knows.
  "/owner/review": { input: { id: string; keep: boolean }; result: null };
  // Another Anthropic API key for everyone's chats to run on.
  "/owner/key": { input: { key: string }; result: null };
  // The bot, and everyone's chats with it.
  "/owner/delete": { input: null; result: null };
};

// What a team bot tells someone in it over a WebSocket at their address: the
// bot or their chat as it now is, that their chat's whiteboard changed, or
// that it was deleted or they were removed from it.
export type TeamEvent =
  | { view: TeamView }
  | { whiteboard: true }
  | { gone: true };

// What makes a team bot, at POST /team: an invite to Multibots Cloud and an
// Anthropic API key, its owner's name, the code they will sign with and their
// time zone, and the bot. They pick its id and their own there, so what they
// keep before asking reaches it though the answer never comes.
export type NewTeam = {
  team: string;
  person: string;
  invite: string;
  key: string;
  code: string;
  owner: string;
  timeZone: string;
  bot: TeamBot;
};

// An invitation's link, which one person joins with once. What it is for
// comes after "#", so opening it in a browser sends the relay nothing of it.
export type Invitation = { team: string; person: string; secret: string };
export const invitationLink = (
  origin: string,
  { person, secret, team }: Invitation,
) => `${origin}/join#${team}.${person}.${secret}`;
export const readInvitation = (
  origin: string,
  link: string,
): Invitation | null => {
  const [, team, person, secret] =
    /^#([0-9a-f]{32})\.([0-9a-f]{16})\.([\w-]{43})$/.exec(
      link.trim().slice(`${origin}/join`.length),
    ) ?? [];
  return team && person && secret && link.trim().startsWith(`${origin}/join#`)
    ? { person, secret, team }
    : null;
};

// Where someone in a team asks it.
export const teamAddress = (host: string, team: string, person: string) =>
  `${host}/team/${team}/${person}`;

// What a window asks of the team bots its user is in, through any of the
// user's servers, which keep the codes they sign with.
export type TeamCommands = {
  // Every one. Their server hears from each as it changes for ten minutes
  // after this was last asked.
  list: { input: null; result: Team[] };
  // Both answer with the bot's id.
  create: {
    input: Omit<NewTeam, "code" | "person" | "team">;
    result: string;
  };
  join: { input: { link: string }; result: string };
  // Something of `TeamAsks`, of one of them. Leaving one, as deleting the
  // user's own, is what `bot.delete` asks of it, and pinning it `bot.update`.
  ask: {
    input: { [P in keyof TeamAsks]: TeamAsk<P> }[keyof TeamAsks];
    result: unknown;
  };
};
// A team bot the user is in: as it is now, or as it last was while it is
// `away`, when it can't be reached, without what is its owner's alone; or once
// it is `gone`: deleted, or they were removed from it. `live` while their
// server hears of what changes; a window asks again by itself otherwise.
export type Team = TeamView & { away: boolean; gone: boolean; live: boolean };
export type TeamAsk<P extends keyof TeamAsks> = {
  id: string;
  path: P;
  input: TeamAsks[P]["input"];
};
