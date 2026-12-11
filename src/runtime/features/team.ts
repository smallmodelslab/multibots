import { randomBytes } from "node:crypto";

import {
  readInvitation,
  teamAddress,
  type NewTeam,
  type TeamAsks,
  type TeamCommands,
  type TeamView,
} from "../../shared/features/team";
import {
  ask,
  codeFrom,
  codeLength,
  goneStatus,
  Unpaired,
} from "../../shared/peer";
import { defineFeature, type FeatureHost } from "../features";
import { relay } from "../relay";

// The team bots the user is in, their own and others' (relay/src/team.ts).
// The bots themselves are at the relay: the user's servers keep which they
// are, and the code the user signs with in each, so every one of the user's
// computers reaches them.

// One try at making or joining a team bot, by who the user is there. It is
// kept, with a code of its own, before the relay is asked, so an answer that
// never comes loses nothing; and by an id of its own, so one that fails, as
// on a computer that doesn't know the user is in already, takes no other's
// place. `view` is what the bot last said of itself, to show while it can't
// be reached, and null until it is known that the user is in.
type Joined = {
  team: string;
  person: string;
  code: string;
  at: number;
  view: TeamView | null;
  gone?: boolean;
};
// Null for one that came to nothing or the user left, as another server may
// not know yet.
type Kept = { [id: string]: Joined | null };
type In = Joined & { id: string; view: TeamView };

const file = "team.sealed";
const random = (bytes: number) => randomBytes(bytes).toString("hex");
const read = (host: FeatureHost) => host.shared.read<Kept>(file, {});
const change = (
  host: FeatureHost,
  id: string,
  to: (joined: Joined) => Joined | null,
) =>
  host.shared.update<Kept>(file, {}, (kept) =>
    kept[id] ? { ...kept, [id]: to(kept[id]) } : kept,
  );

// Those the user is in, one for each: invited again after they were removed,
// as they are now.
const all = async (host: FeatureHost) => {
  const found = new Map<string, In>();
  const better = (a: In, b: In) =>
    Number(!a.gone) - Number(!b.gone) ||
    Number(a.view.role === "owner") - Number(b.view.role === "owner") ||
    a.at - b.at;
  for (const [id, joined] of Object.entries(await read(host))) {
    if (!joined?.view) continue;
    const each = { ...joined, id, view: joined.view };
    const other = found.get(each.team);
    if (!other || better(each, other) > 0) found.set(each.team, each);
  }
  return [...found.values()];
};
const one = async (host: FeatureHost, team: string) => {
  const joined = (await all(host)).find((each) => each.team === team);
  if (!joined) throw new Error("You aren't in that team bot.");
  return joined;
};

class Gone extends Error {}
const unreachable = "The team bot can't be reached.";

// Asks a team bot something as the user.
const askTeam = async <P extends keyof TeamAsks>(
  { code, person, team }: Pick<Joined, "code" | "person" | "team">,
  path: P,
  input: TeamAsks[P]["input"],
): Promise<TeamAsks[P]["result"]> => {
  const answer = await ask(
    teamAddress(new URL(relay).host, team, person),
    code,
    path,
    {
      body: JSON.stringify(input),
      fetch: async (url, init) => {
        const came = await fetch(url, init).catch(() => null);
        if (came?.status === goneStatus)
          throw new Gone("You're no longer in this team bot.");
        // What fails outside the bot isn't signed by it.
        if (!came || (came.status >= 500 && !came.headers.has(proof)))
          throw new Error(unreachable);
        return came;
      },
      signal: AbortSignal.timeout(askMs),
    },
  );
  const said = (await answer.json()) as {
    result: TeamAsks[P]["result"];
    error?: string;
  };
  if (said.error !== undefined) throw new Error(said.error);
  return said.result;
};
const proof = "x-openbots-proof";
const askMs = 60_000;

// What the relay answers someone who isn't in a team bot yet.
const post = async (path: string, body: unknown): Promise<TeamView> => {
  const answer = await fetch(`${relay}${path}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(askMs),
  }).catch(() => null);
  const said = (await answer?.json().catch(() => null)) as {
    result?: TeamView;
    error?: string;
  } | null;
  if (!said?.result)
    throw new Error(said?.error ?? "Team bots can't be reached. Try again.");
  return said.result;
};

// What any of the user's computers may keep of a view: not the links of those
// invited, nor anything else of its owner's.
const shown = (view: TeamView): TeamView => ({
  ...view,
  instructions: null,
  members: null,
});

// Begins to make or join one: the try under way for the same person there, as
// with the same link, or a new one.
const begin = async (host: FeatureHost, team: string, person: string) => {
  const under = (kept: Kept) =>
    Object.entries(kept).find(
      ([, each]) => each?.person === person && !each.gone,
    ) as [string, Joined] | undefined;
  const kept = await host.shared.update<Kept>(file, {}, (now) =>
    under(now)
      ? now
      : {
          ...now,
          [random(8)]: {
            at: Date.now(),
            code: codeFrom(randomBytes(codeLength)),
            person,
            team,
            view: null,
          },
        },
  );
  const [id, { code, view }] = under(kept)!;
  return { code, id, in: view !== null };
};
const finish = (host: FeatureHost, id: string, view: TeamView) =>
  change(host, id, (joined) => ({ ...joined, view: shown(view) }));

// What came of a try whose answer never came: the user is in, or it came to
// nothing, which is only known once the relay can't still be at it.
const settle = async (host: FeatureHost, id: string, joined: Joined) => {
  const past = Date.now() - joined.at;
  try {
    await finish(host, id, await askTeam(joined, "/view", null));
  } catch (error) {
    // Not the code it takes: another's, or this computer's clock is wrong.
    const after = error instanceof Gone ? 2 * askMs : 24 * 60 * 60_000;
    if ((error instanceof Gone || error instanceof Unpaired) && past > after)
      await change(host, id, () => null);
  }
};

const look = async (host: FeatureHost, joined: In) => {
  const { gone = false, id, view } = joined;
  if (gone) return { ...view, gone };
  try {
    const now = await askTeam(joined, "/view", null);
    if (JSON.stringify(shown(now)) !== JSON.stringify(view))
      await finish(host, id, now);
    return { ...now, gone };
  } catch (error) {
    if (!(error instanceof Gone)) return { ...view, gone };
    await change(host, id, (now) => ({ ...now, gone: true }));
    return { ...view, gone: true };
  }
};

// Takes one off the list, with what came before of the same.
const leave = (host: FeatureHost, team: string) =>
  host.shared.update<Kept>(file, {}, (kept) =>
    Object.fromEntries(
      Object.entries(kept).map(([id, each]) => [
        id,
        each?.team === team && each.view ? null : each,
      ]),
    ),
  );

export const team = defineFeature<TeamCommands>({
  commands: {
    ask: async ({ id, input, path }, { host }) => {
      const joined = await one(host, id);
      const result = await askTeam(joined, path, input).catch((error) => {
        if (!(error instanceof Unpaired)) throw error;
        throw new Error(
          "The team bot didn't take this computer's signature. Check that its clock is right.",
        );
      });
      if (path === "/leave" || path === "/owner/delete") await leave(host, id);
      else if (path !== "/view") host.changed();
      return result;
    },
    create: async (asked, { host }) => {
      const [team, person] = [random(16), random(8)];
      const { code, id } = await begin(host, team, person);
      const made = { ...asked, code, person, team } satisfies NewTeam;
      await finish(host, id, await post("/team", made));
      return team;
    },
    forget: async ({ id }, { host }) => {
      if (!(await one(host, id)).gone)
        throw new Error("You're still in that team bot.");
      await leave(host, id);
      return null;
    },
    join: async ({ link }, { host }) => {
      const invitation = readInvitation(relay, link);
      if (!invitation)
        throw new Error("That isn't an invitation to a team bot.");
      const { person, secret, team } = invitation;
      const already = "You're already in that team bot.";
      // Asked, as one they were removed from since may not be known gone.
      const now = (await all(host)).find((each) => each.team === team);
      if (now && !(await look(host, now)).gone) throw new Error(already);
      const { code, id, in: joined } = await begin(host, team, person);
      if (joined) throw new Error(already);
      const path = `/team/${team}/${person}/join`;
      await finish(host, id, await post(path, { code, secret }));
      return team;
    },
    list: async (_, { host }) => {
      await Promise.all(
        Object.entries(await read(host)).map(
          ([id, each]) => each && !each.view && settle(host, id, each),
        ),
      );
      return Promise.all((await all(host)).map((each) => look(host, each)));
    },
  },
  // Each server's tries, and that one came to nothing, was left or is gone.
  merge: (path, older, newer) => {
    if (path !== file) return undefined;
    const kept = { ...(newer as Kept) };
    for (const [id, was] of Object.entries(older as Kept)) {
      const now = kept[id];
      if (now === undefined || was === null) kept[id] = was;
      else if (now && ((was.gone && !now.gone) || (was.view && !now.view)))
        kept[id] = {
          ...now,
          view: now.view ?? was.view,
          ...((was.gone || now.gone) && { gone: true }),
        };
    }
    return kept;
  },
  name: "team",
});
