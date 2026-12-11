import { DurableObject } from "cloudflare:workers";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { checkKey } from "../../src/runtime/claude";
import { openWith, sealWith } from "../../src/runtime/sealed";
import {
  invitationLink,
  teamAddress,
  type NewTeam,
  type TeamAsks,
  type TeamBot,
  type TeamMember,
  type TeamView,
} from "../../src/shared/features/team";
import { codeLength, goneStatus, urlOf } from "../../src/shared/peer";
import type { Env } from "./env";
import { json, messageOf, readBody, signed } from "./http";

// A team bot: one bot its owner shares with other people, a Durable Object
// for each. It belongs to none of its people's computers and holds no
// pairing code, so nothing asked of it reaches one, and its owner's Anthropic
// API key, which only it has, pays for everyone.
//
// There are no accounts. Its owner makes it with an invite to Multibots
// Cloud, and invites each member by a link of their own. A link is good once:
// the member's Multibots trades its secret for a code it makes itself, which
// the owner never sees, and signs with that code from then on. So whoever
// asks is someone in it by the code they hold, and what they may ask is what
// `asks` lists for them.

// Someone in it: its owner, or a member, who has the secret of their link
// until they join and a code once they do.
type Person = { id: string; name: string; code?: string; secret?: string };
// All it keeps of itself, sealed. The owner is the first of its people.
type Kept = {
  id: string;
  // Where the relay is, as its owner reached it.
  host: string;
  key: string;
  timeZone: string;
  bot: TeamBot;
  people: Person[];
};

const largestTeam = 50;
const gone = "That team bot was deleted.";

const name = z
  .string()
  .trim()
  .min(1, "Give a name.")
  .max(40, "A name has at most 40 characters.");
const key = z
  .string()
  .regex(/^[\x21-\x7e]{1,1024}$/, "That isn't an Anthropic API key.");
const code = z.string().length(codeLength);
const bot = z.strictObject({
  accessories: z
    .strictObject({
      glasses: z.enum(["none", "round", "square", "sunglasses"]),
      hat: z.enum(["none", "beanie", "cap", "top-hat", "party"]),
    })
    .optional(),
  hue: z.number().min(0).max(360),
  instructions: z
    .string()
    .max(20_000, "Instructions have at most 20,000 characters."),
  name,
}) satisfies z.ZodType<TeamBot>;
const timeZone = z.string().refine((zone) => {
  try {
    return Boolean(Intl.DateTimeFormat(undefined, { timeZone: zone }));
  } catch {
    return false;
  }
});
const newTeam = z.strictObject({
  bot,
  code,
  invite: z.string().trim(),
  key,
  owner: name,
  person: z.string().regex(/^[0-9a-f]{16}$/),
  team: z.string().regex(/^[0-9a-f]{32}$/),
  timeZone,
}) satisfies z.ZodType<NewTeam>;
const joining = z.strictObject({ code, secret: z.string() });

// What someone gave, checked, or why it can't be taken.
const checked = <T>(type: z.ZodType<T>, given: unknown): T => {
  const { data, error } = type.safeParse(given);
  if (!error) return data;
  const [issue] = error.issues;
  throw new Error(
    issue?.code === "too_big" || issue?.code === "too_small"
      ? issue.message
      : issue?.code === "invalid_format"
        ? issue.message
        : "A team bot can't take that. Update Multibots.",
  );
};

const same = (one: string, other: string) => {
  const [a, b] = [one, other].map((text) =>
    createHash("sha256").update(text).digest(),
  );
  return timingSafeEqual(a!, b!);
};

// Everything that may be asked, each by the person asking.
type Asks = {
  [K in keyof TeamAsks]: {
    takes: z.ZodType<TeamAsks[K]["input"]>;
    answer: (
      input: TeamAsks[K]["input"],
      from: Person,
      kept: Kept,
    ) => TeamAsks[K]["result"] | Promise<TeamAsks[K]["result"]>;
  };
};
const nothing = z.null();

export class Team extends DurableObject<Env> {
  private kept: Kept | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      const sealed = await ctx.storage.get<Uint8Array>("team");
      if (sealed)
        this.kept = JSON.parse(
          openWith(this.sealing(), Buffer.from(sealed)),
        ) as Kept;
    });
  }

  private sealing() {
    return Buffer.from(this.env.CLOUD_KEY ?? "", "hex");
  }

  private async save() {
    if (!this.kept) throw new Error(gone);
    await this.ctx.storage.put(
      "team",
      new Uint8Array(sealWith(this.sealing(), JSON.stringify(this.kept))),
    );
  }

  private readonly asks: Asks = {
    "/leave": {
      answer: async (_, from, { people }) => {
        if (from === people[0])
          throw new Error("It's yours: delete it instead.");
        await this.remove(from.id);
        return null;
      },
      takes: nothing,
    },
    "/owner/change": {
      answer: async (change, _, kept) => {
        Object.assign(kept.bot, change);
        await this.save();
        return null;
      },
      takes: bot.partial(),
    },
    "/owner/delete": {
      answer: async () => {
        this.kept = null;
        await this.ctx.storage.deleteAll();
        return null;
      },
      takes: nothing,
    },
    "/owner/invite": {
      answer: async ({ name }, _, kept) => {
        if (kept.people.length >= largestTeam)
          throw new Error(`A team bot has at most ${largestTeam} people.`);
        const person: Person = {
          id: randomBytes(8).toString("hex"),
          name,
          secret: randomBytes(32).toString("base64url"),
        };
        kept.people.push(person);
        await this.save();
        return asMember(kept, person);
      },
      takes: z.strictObject({ name }),
    },
    "/owner/key": {
      answer: async ({ key }) => {
        await checkKey(key, this.env.ANTHROPIC_URL);
        if (this.kept) this.kept.key = key;
        await this.save();
        return null;
      },
      takes: z.strictObject({ key }),
    },
    "/owner/remove": {
      answer: async ({ id }, _, { people }) => {
        if (id === people[0]!.id)
          throw new Error("It's yours: delete it instead.");
        await this.remove(id);
        return null;
      },
      takes: z.strictObject({ id: z.string() }),
    },
    "/view": {
      answer: (_, from, kept) => asSeen(kept, from),
      takes: nothing,
    },
  };

  private async remove(id: string) {
    const { people } = this.kept!;
    const at = people.findIndex((person) => person.id === id);
    if (at < 1) return;
    people.splice(at, 1);
    await this.save();
  }

  // Makes the bot, answering with how its owner sees it.
  async make(
    host: string,
    { bot, code, key, owner, person, team, timeZone }: Omit<NewTeam, "invite">,
  ) {
    if (this.kept) throw new Error("There is a team bot there already.");
    const first = { code, id: person, name: owner };
    this.kept = { bot, host, id: team, key, people: [first], timeZone };
    await this.save();
    return asSeen(this.kept, first);
  }

  // Someone joins with their link's secret, and signs with `code` from then
  // on: how they see the bot, or null for a link that isn't good, as one is
  // once. Asked again with the same code, as when the answer never came, they
  // have joined.
  async join(id: string, { code, secret }: z.infer<typeof joining>) {
    const { kept } = this;
    const person = kept?.people.find((each) => each.id === id);
    if (!kept || !person) return null;
    if (person.code)
      return same(person.code, code) ? asSeen(kept, person) : null;
    if (!person.secret || !same(person.secret, secret)) return null;
    person.code = code;
    delete person.secret;
    await this.save();
    return asSeen(kept, person);
  }

  // What someone in it asks, at their own address.
  override async fetch(request: Request) {
    const url = new URL(request.url);
    const [, id, path] =
      /^\/team\/[^/]+\/([^/]+)(\/.*)$/.exec(url.pathname) ?? [];
    const kept = this.kept;
    const from = kept?.people.find((person) => person.id === id);
    if (!kept || !from?.code || !path)
      return new Response(null, { status: goneStatus });
    const asked = await signed(
      request,
      from.code,
      teamAddress(kept.host, kept.id, from.id),
      path,
    );
    if (!asked) return new Response(null, { status: 401 });
    const { body, proof } = asked;
    try {
      const result = await this.answer(
        path.slice("/openbots".length),
        body ? JSON.parse(body) : null,
        from,
      );
      return json(200, { result: result ?? null }, proof);
    } catch (error) {
      return json(500, { error: messageOf(error) }, proof);
    }
  }

  private answer(path: string, given: unknown, from: Person): unknown {
    const { kept } = this;
    // Removed or deleted while their request came in.
    if (!kept?.people.includes(from)) throw new Error(gone);
    if (path.startsWith("/owner/") && from !== kept.people[0])
      throw new Error("Only the bot's owner can do that.");
    if (!Object.hasOwn(this.asks, path))
      throw new Error(`A team bot has no ${path}.`);
    const { answer, takes } = this.asks[path as keyof TeamAsks] as {
      answer: (input: unknown, from: Person, kept: Kept) => unknown;
      takes: z.ZodType;
    };
    return answer(checked(takes, given), from, kept);
  }
}

const asMember = (
  { host, id: team }: Kept,
  { id, name, secret }: Person,
): TeamMember => ({
  id,
  link: secret
    ? invitationLink(new URL(urlOf(`${host}/`)).origin, {
        person: id,
        secret,
        team,
      })
    : null,
  name,
});

const asSeen = (kept: Kept, by: Person): TeamView => {
  const [owner, ...members] = kept.people;
  const { instructions, ...looks } = kept.bot;
  const its = by === owner;
  return {
    ...looks,
    id: kept.id,
    instructions: its ? instructions : null,
    members: its ? members.map((each) => asMember(kept, each)) : null,
    owner: owner!.name,
    role: its ? "owner" : "member",
    you: by.name,
  };
};

// Makes a team bot for someone with an invite to Multibots Cloud.
const make = async (request: Request, env: Env, host: string) => {
  const { invite, ...asked } = checked(
    newTeam,
    JSON.parse((await readBody(request)) ?? "null"),
  );
  const invited = (env.CLOUD_INVITES ?? "").split(/[\s,]+/).filter(Boolean);
  if (!env.CLOUD_KEY || !invited.includes(invite))
    throw new Error("That invite code isn't valid.");
  await checkKey(asked.key, env.ANTHROPIC_URL);
  return env.TEAMS.getByName(asked.team).make(host, asked);
};

const join = async (
  request: Request,
  env: Env,
  team: string,
  person: string,
) => {
  const asked = checked(
    joining,
    JSON.parse((await readBody(request)) ?? "null"),
  );
  const view = await env.TEAMS.getByName(team).join(person, asked);
  if (!view)
    throw new Error("That invitation was used or taken back. Ask for another.");
  return view;
};

// Where an invitation's link opens in a browser.
const invitationPage = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Multibots</title>
<style>
  :root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif }
  body { display: grid; margin: 0; min-height: 100vh; place-content: center }
  main { max-width: 22rem; padding: 2rem }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 .5rem }
  p { margin: 0 0 .5rem }
</style>
<main>
  <h1>You’re invited to a team bot</h1>
  <p>Copy this page’s address. In Multibots, click +, then Join a team bot, and paste it there.</p>
  <p><a href="https://multibots.ca">Get Multibots</a></p>
</main>
</html>
`;

// What is asked of team bots, from /team and /join on:
//
// POST /team                       Makes one (NewTeam): 200 with {"result"},
//                                  how its owner sees it, or {"error"} to
//                                  show them.
// POST /team/<team>/<person>/join  {"secret", "code"}: joins with an
//                                  invitation, answering with the view.
// /team/<team>/<person>/openbots…  Asks it (TeamAsks), signed with that
//                                  person's code.
// GET /join                        The page an invitation's link opens.
export const teamRequest = async (
  request: Request,
  env: Env,
): Promise<Response> => {
  const { host, pathname } = new URL(request.url);
  if (pathname === "/join")
    return new Response(invitationPage, {
      headers: {
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'",
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "no-referrer",
      },
    });
  const [, team, person, path] =
    /^\/team\/([0-9a-f]{32})\/([0-9a-f]{16})\/(join$|openbots(?:\/|$))/.exec(
      pathname,
    ) ?? [];
  if (path && path !== "join") return env.TEAMS.getByName(team!).fetch(request);
  if (request.method !== "POST" || !(path || pathname === "/team"))
    return json(404, null);
  const from = request.headers.get("cf-connecting-ip") ?? "";
  if (!(await env.COMPUTERS.limit({ key: from })).success)
    return json(429, { error: "Too many tries. Wait a minute." });
  try {
    const result = path
      ? await join(request, env, team!, person!)
      : await make(request, env, host);
    return json(200, { result });
  } catch (error) {
    return json(400, { error: messageOf(error) });
  }
};
