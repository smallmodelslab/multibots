import { randomBytes } from "node:crypto";

import type { Command } from "@wrkrsh/multibots-runtime";
import {
  chatAsks,
  readInvitation,
  teamAddress,
  teamBotId,
  teamOf,
  type ChatCommand,
  type NewTeam,
  type Team,
  type TeamAsks,
  type TeamCommands,
  type TeamEvent,
  type TeamView,
} from "../../shared/features/team";
import {
  ask,
  codeFrom,
  codeLength,
  goneStatus,
  hostedLargest,
  skewMs,
  Unpaired,
} from "../../shared/peer";
import { defineFeature, type FeatureHost } from "../features";
import { relay } from "../relay";
import { checkSize } from "../route";
import { signedSocket } from "../signedSocket";

// The team bots the user is in, their own and others' (relay/src/team.ts).
// The bots themselves are at the relay: the user's servers keep which they
// are, and the code the user signs with in each, so every one of the user's
// computers reaches them, and pass on what a window asks of one.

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
  pinnedAt?: number | null;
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

class Gone extends Error {
  constructor() {
    super("You're no longer in this team bot.");
  }
}
const unreachable = "The team bot can't be reached.";

const addressOf = ({ person, team }: Pick<Joined, "person" | "team">) =>
  teamAddress(new URL(relay).host, team, person);

// Asks a team bot something as the user.
const askTeam = async <P extends keyof TeamAsks>(
  { code, person, team }: Pick<Joined, "code" | "person" | "team">,
  path: P,
  input: TeamAsks[P]["input"],
  timeoutMs = askMs,
): Promise<TeamAsks[P]["result"]> => {
  const answer = await ask(addressOf({ person, team }), code, path, {
    body: JSON.stringify(input),
    fetch: async (url, init) => {
      const came = await fetch(url, init).catch(() => null);
      if (came?.status === goneStatus) throw new Gone();
      // What fails outside the bot isn't signed by it.
      if (!came || (came.status >= 500 && !came.headers.has(proof)))
        throw new Error(unreachable);
      return came;
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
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
// invited, nor anything else of its owner's, nor what anyone says in it.
const shown = (view: TeamView): TeamView => ({
  ...view,
  chat: {
    ...view.chat,
    instructions: "",
    last: null,
    waiting: 0,
    working: null,
  },
  instructions: null,
  lessons: null,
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

// What this server hears from the team bots, while a window asks for them, by
// how the user came to be in each: how they see it now.
type Live = {
  link: ReturnType<typeof signedSocket> | null;
  view: TeamView | null;
  // How long to wait after the link drops before it is opened again.
  wait: number;
  // While it is asked how they see it, which one that hangs is once.
  asking: Promise<Team> | null;
};
type Hearing = { askedAt: number; teams: Map<string, Live> };
const hearing = new WeakMap<FeatureHost["shared"], Hearing>();
const hearMs = 10 * 60_000;

const heard = (host: FeatureHost) => {
  let all = hearing.get(host.shared);
  if (!all) {
    const made: Hearing = { askedAt: 0, teams: new Map() };
    const timer = setInterval(() => {
      if (Date.now() - made.askedAt < hearMs) return;
      clearInterval(timer);
      hearing.delete(host.shared);
      for (const { link } of made.teams.values()) link?.close();
    }, 60_000);
    timer.unref?.();
    hearing.set(host.shared, (all = made));
  }
  all.askedAt = Date.now();
  return all;
};
const deaf = (host: FeatureHost, id: string) => {
  const teams = hearing.get(host.shared)?.teams;
  teams?.get(id)?.link?.close();
  teams?.delete(id);
};

// Marks one gone, and tells the windows, once.
const isGone = async (host: FeatureHost, { id, team }: In) => {
  deaf(host, id);
  let newly = false;
  await change(host, id, (joined) => {
    newly = !joined.gone;
    return { ...joined, gone: true };
  });
  if (newly) host.changed(teamBotId(team));
};

// Asks one the user is in.
const askOf = async <P extends keyof TeamAsks>(
  host: FeatureHost,
  joined: In,
  path: P,
  input: TeamAsks[P]["input"],
  timeoutMs?: number,
) => {
  if (joined.gone) throw new Gone();
  try {
    return await askTeam(joined, path, input, timeoutMs);
  } catch (error) {
    if (error instanceof Gone) await isGone(host, joined);
    if (!(error instanceof Unpaired)) throw error;
    throw new Error(
      "The team bot didn't take this computer's signature. Check that its clock is right.",
    );
  }
};

const keepView = async (host: FeatureHost, id: string, view: TeamView) => {
  const kept = (await read(host))[id];
  if (kept && JSON.stringify(kept.view) !== JSON.stringify(shown(view)))
    await finish(host, id, view);
};

// Hears from one of them from now on, telling the windows what changes. Once
// the link drops they are told too, and ask again, which opens it again.
const hear = (host: FeatureHost, joined: In, live: Live) => {
  const botId = teamBotId(joined.team);
  live.link ??= signedSocket(addressOf(joined), joined.code, {
    onDrop: () => {
      live.link = null;
      live.view = null;
      setTimeout(() => host.changed(), live.wait).unref?.();
      live.wait = Math.min(live.wait * 2, 60_000);
    },
    onSaid: (said) => {
      const event = said as TeamEvent;
      live.wait = 1000;
      if ("whiteboard" in event)
        return host.changed(botId, { whiteboard: true });
      if ("gone" in event) return void isGone(host, joined).catch(() => {});
      live.view = event.view;
      void keepView(host, joined.id, event.view).catch(() => {});
      host.changed(botId);
      host.changed();
    },
  });
};

const look = async (
  host: FeatureHost,
  hearing: Hearing,
  joined: In,
): Promise<Team> => {
  const seen = await lookAt(host, hearing, joined);
  const { pinnedAt = null } = joined;
  return { ...seen, chat: { ...seen.chat, pinnedAt } };
};
const lookAt = async (
  host: FeatureHost,
  hearing: Hearing,
  joined: In,
): Promise<Team> => {
  const { gone = false, id, view } = joined;
  if (gone) return { ...view, away: false, gone, live: false };
  let live = hearing.teams.get(id);
  if (!live) {
    live = { asking: null, link: null, view: null, wait: 1000 };
    hearing.teams.set(id, live);
  }
  if (live.view) return { ...live.view, away: false, gone, live: true };
  const kept = { ...view, away: true, gone, live: false };
  live.asking ??= askHow(host, joined, live, kept).finally(() => {
    live.asking = null;
  });
  return soon(live.asking, kept);
};
const askHow = async (
  host: FeatureHost,
  joined: In,
  live: Live,
  kept: Team,
): Promise<Team> => {
  try {
    const now = await askOf(host, joined, "/view", null);
    await keepView(host, joined.id, now);
    // It says how it is first of all, so a window that shows this, or one that
    // didn't wait for it, hears of what changed meanwhile.
    hear(host, joined, live);
    return { ...now, away: false, gone: false, live: live.link !== null };
  } catch (error) {
    const gone = error instanceof Gone;
    return { ...kept, away: !gone, gone };
  }
};
// What a window is shown waits this long for a team bot, so one that hangs
// holds up none of the others.
const soonMs = 2000;
const soon = <T>(answer: Promise<T>, otherwise: T) =>
  Promise.race([
    answer,
    new Promise<T>((settled) => {
      setTimeout(settled, soonMs, otherwise).unref?.();
    }),
  ]);

// The user's own is deleted, and another's is left. One that is gone already
// is only taken off their list, with what came before of the same.
const remove = async (host: FeatureHost, team: string) => {
  const joined = await one(host, team);
  const path = joined.view.role === "owner" ? "/owner/delete" : "/leave";
  if (!joined.gone)
    await askOf(host, joined, path, null).catch((error: unknown) => {
      if (!(error instanceof Gone)) throw error;
    });
  const left: string[] = [];
  await host.shared.update<Kept>(file, {}, (kept) =>
    Object.fromEntries(
      Object.entries(kept).map(([id, each]) => {
        if (each?.team !== team || !each.view) return [id, each];
        left.push(id);
        return [id, null];
      }),
    ),
  );
  for (const id of left) deaf(host, id);
};

export const team = defineFeature<TeamCommands>({
  commands: {
    ask: async ({ id, input, path }, { host }) => {
      const result = await askOf(host, await one(host, id), path, input);
      if (path !== "/view") host.changed();
      return result;
    },
    create: async (asked, { host }) => {
      const [team, person] = [random(16), random(8)];
      const { code, id } = await begin(host, team, person);
      const made = { ...asked, code, person, team } satisfies NewTeam;
      await finish(host, id, await post("/team", made));
      return team;
    },
    join: async ({ link }, { host }) => {
      const invitation = readInvitation(relay, link);
      if (!invitation)
        throw new Error("That isn't an invitation to a team bot.");
      const { person, secret, team } = invitation;
      const already = "You're already in that team bot.";
      // Asked, as one they were removed from since may not be known gone.
      const now = (await all(host)).find((each) => each.team === team);
      const gone =
        !now ||
        (await askOf(host, now, "/view", null).then(
          () => false,
          (error: unknown) => error instanceof Gone,
        ));
      if (!gone) throw new Error(already);
      const { code, id, in: joined } = await begin(host, team, person);
      if (joined) throw new Error(already);
      const path = `/team/${team}/${person}/join`;
      await finish(host, id, await post(path, { code, secret }));
      return team;
    },
    list: async (_, { host }) => {
      const settled = Object.entries(await read(host)).map(
        ([id, each]) => each && !each.view && settle(host, id, each),
      );
      await soon<unknown>(Promise.all(settled), null);
      const joined = await all(host);
      if (!joined.length) return [];
      const hearing = heard(host);
      return Promise.all(joined.map((each) => look(host, hearing, each)));
    },
  },
  // A window asks a team bot what it asks any bot: it answers from the user's
  // own chat with it, but for whether they keep it, and pinned.
  elsewhere: async ({ botId, ...command }, { host }) => {
    const team = teamOf(botId)!;
    if (command.type === "bot.delete") return remove(host, team);
    const joined = await one(host, team);
    if (command.type === "bot.update") {
      const { pinned, type: _, ...rest } = command;
      if (pinned !== undefined && !Object.keys(rest).length) {
        const pinnedAt = pinned ? Date.now() : null;
        await change(host, joined.id, (now) => ({ ...now, pinnedAt }));
        return null;
      }
    }
    if (!(chatAsks as readonly Command["type"][]).includes(command.type))
      throw new Error("A team bot doesn't do that.");
    const { name } = joined.view;
    checkSize({ largest: hostedLargest, name }, {
      ...command,
      botId,
    } as Command);
    // Files take as long as they take to go, while its signature is good.
    const timeoutMs = command.type === "bot.send" ? skewMs : undefined;
    return askOf(host, joined, "/chat", command as ChatCommand, timeoutMs);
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
