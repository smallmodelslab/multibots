import type { Accessories } from "@wrkrsh/multibots-runtime";

// Team bots (relay/src/team.ts): a bot shared with other people, hosted in an
// object of its own at the relay. Each person in it, its owner or a member,
// has an address there and a code of their own, which their requests are
// signed with as one computer's to another are (src/shared/peer.ts).

// What its owner sets of a team bot.
export type TeamBot = {
  name: string;
  hue: number;
  accessories?: Accessories;
  instructions: string;
};

// Someone a team bot is shared with, as its owner sees them: `link` is their
// invitation's while they have yet to join.
export type TeamMember = { id: string; name: string; link: string | null };

// A team bot as someone in it sees it. Its instructions and who it is shared
// with are for its owner alone.
export type TeamView = Omit<TeamBot, "instructions"> & {
  id: string;
  role: "owner" | "member";
  // The one asking, and the bot's owner.
  you: string;
  owner: string;
  instructions: string | null;
  members: TeamMember[] | null;
};

// What someone in a team asks of it, by path. Only its owner asks what is
// under "/owner".
export type TeamAsks = {
  "/view": { input: null; result: TeamView };
  // A member's chat goes with them.
  "/leave": { input: null; result: null };
  "/owner/change": { input: Partial<TeamBot>; result: null };
  "/owner/invite": { input: { name: string }; result: TeamMember };
  // A member, or an invitation nobody joined with yet.
  "/owner/remove": { input: { id: string }; result: null };
  // Another Anthropic API key for everyone's chats to run on.
  "/owner/key": { input: { key: string }; result: null };
  // The bot, and everyone's chats with it.
  "/owner/delete": { input: null; result: null };
};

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
  // Every one, as each last said, or `gone` once it was deleted or they were
  // removed from it.
  list: { input: null; result: (TeamView & { gone: boolean })[] };
  // Both answer with the bot's id.
  create: {
    input: Omit<NewTeam, "code" | "person" | "team">;
    result: string;
  };
  join: { input: { link: string }; result: string };
  // Something of `TeamAsks`, of one of them.
  ask: {
    input: { [P in keyof TeamAsks]: TeamAsk<P> }[keyof TeamAsks];
    result: unknown;
  };
  // Takes one that is gone off the list.
  forget: { input: { id: string }; result: null };
};
export type TeamAsk<P extends keyof TeamAsks> = {
  id: string;
  path: P;
  input: TeamAsks[P]["input"];
};
