import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, test } from "node:test";

import type { BotDetail, Command } from "@wrkrsh/multibots-runtime";
import type { Server } from "../../src/runtime/rig";
import type { Team, TeamAsk, TeamAsks } from "../../src/shared/features/team";
import { asked, invite, key, machines, startRelay } from "./rig";

// Team bots (../src/team.ts) as their people's Multibots use them
// (../../src/runtime/features/team.ts), each on a computer of their own.

let relay: Awaited<ReturnType<typeof startRelay>>;
const folders: string[] = [];

before(async () => {
  relay = await startRelay();
  // Read by the runtime as it loads.
  process.env.MULTIBOTS_RELAY = relay.url;
});
after(async () => {
  await relay?.stop();
  for (const dir of folders) await rm(dir, { force: true, recursive: true });
});

const computer = async (
  hostId = "one",
  others: () => Map<string, Server> = () => new Map(),
) => {
  const { folder, server, started } = await import("../../src/runtime/rig");
  const { team } = await import("../../src/runtime/features/team");
  const dir = await folder();
  folders.push(dir);
  const made = server({ dir, features: [team], hostId, others });
  const { bots, changes } = await started(made);
  const ask = <T>(name: string, input: unknown = null) =>
    bots.handle({
      feature: "team",
      input,
      name,
      type: "feature",
    }) as Promise<T>;
  const of = <P extends keyof TeamAsks>(
    id: string,
    path: P,
    input: TeamAsks[P]["input"],
  ) =>
    ask<TeamAsks[P]["result"]>("ask", { id, input, path } satisfies TeamAsk<P>);
  // What a window asks of any bot.
  const chat = async (id: string) =>
    (await bots.handle({
      botId: `team-${id}`,
      type: "bot.get",
    })) as BotDetail;
  return {
    server: made,
    bots,
    changes,
    chat,
    // Says something, and gives the conversation once the bot answered.
    say: async (id: string, text: string) => {
      const { messages } = await chat(id);
      await bots.handle({
        botId: `team-${id}`,
        text,
        type: "bot.send",
        uploads: [],
      });
      for (const until = Date.now() + 20_000; Date.now() < until;) {
        const now = await chat(id);
        if (!now.bot.working && now.messages.length > messages.length + 1)
          return now;
        await new Promise((wait) => setTimeout(wait, 50));
      }
      throw new Error("The bot never answered.");
    },
    list: () => ask<Team[]>("list"),
    join: (link: string) => ask<string>("join", { link }),
    make: (given: object = {}) =>
      ask<string>("create", {
        bot: {
          accessories: { glasses: "round", hat: "cap" },
          hue: 30,
          instructions: "Plan launches.",
          name: "Launch Bot",
        },
        invite,
        key,
        owner: "Ada",
        timeZone: "America/Toronto",
        ...given,
      }),
    of,
    // Leaves it, or deletes their own, as its row in the sidebar does.
    remove: (id: string) =>
      bots.handle({ botId: `team-${id}`, type: "bot.delete" }),
  };
};

test("its owner invites people, each by a link good once, and takes it back", async () => {
  const [ada, ben, cy] = [await computer(), await computer(), await computer()];
  await assert.rejects(ada.make({ invite: "another" }), /invite code/);
  await assert.rejects(ada.make({ key: "sk-ant-other" }), /API key/);
  const id = await ada.make();

  const { link } = await ada.of(id, "/owner/invite", { name: "Ben" });
  assert.equal(await ben.join(link!), id);
  // Joining again, as when the answer is lost, is for the one who joined.
  await assert.rejects(cy.join(link!), /used or taken back/);

  const { chat, ...seen } = await ben.of(id, "/view", null);
  assert.equal(chat.id, `team-${id}`);
  assert.equal(chat.instructions, "");
  assert.deepEqual(seen, {
    accessories: { glasses: "round", hat: "cap" },
    hue: 30,
    id,
    instructions: null,
    lessons: null,
    members: null,
    name: "Launch Bot",
    owner: "Ada",
    role: "member",
    you: "Ben",
  });
  // Ada sees that he joined, and no link any more.
  const { members } = await ada.of(id, "/view", null);
  assert.deepEqual(
    members?.map(({ link, name }) => ({ link, name })),
    [{ link: null, name: "Ben" }],
  );

  const second = await ada.of(id, "/owner/invite", { name: "Cy" });
  await ada.of(id, "/owner/remove", { id: second.id });
  await assert.rejects(cy.join(second.link!), /used or taken back/);

  await ada.of(id, "/owner/remove", { id: members![0]!.id });
  assert.deepEqual(
    (await ben.list()).map(({ gone, name }) => ({ gone, name })),
    [{ gone: true, name: "Launch Bot" }],
  );
});

test("a member asks nothing that is the owner's", async () => {
  const [ada, ben] = [await computer(), await computer()];
  const id = await ada.make();
  const invited = await ada.of(id, "/owner/invite", { name: "Ben" });
  await ben.join(invited.link!);
  const refused = /Only the bot's owner/;
  await assert.rejects(ben.of(id, "/owner/change", { name: "Mine" }), refused);
  await assert.rejects(ben.of(id, "/owner/invite", { name: "Cy" }), refused);
  await assert.rejects(ben.of(id, "/owner/remove", { id: "x" }), refused);
  await assert.rejects(ben.of(id, "/owner/key", { key }), refused);
  await assert.rejects(ben.of(id, "/owner/delete", null), refused);

  await ada.of(id, "/owner/change", { name: "Ship Bot" });
  assert.deepEqual(
    (await ben.list()).map(({ name }) => name),
    ["Ship Bot"],
  );
  await ben.remove(id);
  assert.deepEqual(await ben.list(), []);
  assert.deepEqual((await ada.of(id, "/view", null)).members, []);

  await ada.remove(id);
  assert.deepEqual(await ada.list(), []);
});

test("who asks is who signed, whatever address they ask at", async () => {
  const { askAt } = await import("../../src/shared/peer");
  const [ada, ben] = [await computer(), await computer()];
  const id = await ada.make();
  const { id: person, link } = await ada.of(id, "/owner/invite", {
    name: "Ben",
  });
  await ben.join(link!);
  // Ada knows Ben's address and his link, which is all she has of his.
  const address = `${new URL(relay.url).host}/team/${id}/${person}`;
  const secret = link!.split(".").at(-1)!;
  for (const code of [secret, secret.slice(0, 20), ""])
    await assert.rejects(askAt(address, code, "/view", null));
});

test("someone's two computers keep one membership, whichever of them joined", async () => {
  const ada = await computer();
  const id = await ada.make();
  const invited = await ada.of(id, "/owner/invite", { name: "Ben" });

  // Ben's, out of each other's reach for now.
  const all = new Map<string, Server>();
  let linked = false;
  const others = (self: string) => () =>
    new Map(linked ? [...all].filter(([each]) => each !== self) : []);
  const [laptop, desktop] = [
    await computer("laptop", others("laptop")),
    await computer("desktop", others("desktop")),
  ];
  all.set("laptop", laptop.server).set("desktop", desktop.server);
  const meet = async () => {
    linked = true;
    await laptop.server.replica.meet("desktop");
    await desktop.server.replica.meet("laptop");
    await new Promise((wait) => setTimeout(wait, 500));
    linked = false;
  };
  const seen = async () =>
    (await Promise.all([laptop.list(), desktop.list()])).map((teams) =>
      teams.map(({ gone }) => gone),
    );

  await laptop.join(invited.link!);
  await assert.rejects(desktop.join(invited.link!), /used or taken back/);
  await meet();
  assert.deepEqual(await seen(), [[false], [false]]);

  // Removed and invited again, the one that didn't join learns first that the
  // invitation of before is gone.
  await ada.of(id, "/owner/remove", { id: invited.id });
  const again = await ada.of(id, "/owner/invite", { name: "Ben" });
  await laptop.join(again.link!);
  assert.deepEqual(await seen(), [[false], [true]]);
  await meet();
  assert.deepEqual(await seen(), [[false], [false]]);
  await desktop.remove(id);
  await meet();
  assert.deepEqual(await seen(), [[], []]);
});

// A team bot with Ada its owner, and Ben and Cy.
const three = async () => {
  const [ada, ben, cy] = [await computer(), await computer(), await computer()];
  const id = await ada.make();
  for (const [name, each] of [
    ["Ben", ben],
    ["Cy", cy],
  ] as const) {
    const { link } = await ada.of(id, "/owner/invite", { name });
    await each.join(link!);
  }
  return { ada, ben, cy, id };
};
const texts = ({ messages }: BotDetail) => messages.map(({ text }) => text);

const settled = async (look: () => Promise<boolean>) => {
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    if (await look()) return;
    await new Promise((wait) => setTimeout(wait, 50));
  }
  throw new Error("It never came.");
};

test("each person's chat is theirs alone", async () => {
  const { ada, ben, cy, id } = await three();
  asked.length = 0;
  const bens = await ben.say(id, "My salary is 90k");
  assert.deepEqual(texts(bens), [
    "My salary is 90k",
    "You said: My salary is 90k",
  ]);
  assert.equal(bens.bot.name, "Launch Bot");
  assert.equal(bens.bot.instructions, "");
  await cy.say(id, "Hello");
  const adas = await ada.say(id, "Who is here?");
  assert.deepEqual(texts(await cy.chat(id)), ["Hello", "You said: Hello"]);
  assert.deepEqual(texts(adas), ["Who is here?", "You said: Who is here?"]);
  assert.equal(adas.bot.instructions, "Plan launches.");

  // Nor is the model asked for one shown another, and it is told whom it
  // talks to.
  const [forBen, forCy, forAda] = asked;
  assert.match(forBen!, /This chat is with Ben/);
  assert.match(
    forBen!,
    /Ada's instructions for you, which only they change and see/,
  );
  assert.match(forCy!, /This chat is with Cy/);
  assert.match(forAda!, /This chat is with Ada, your owner/);
  assert.doesNotMatch(forCy! + forAda!, /90k/);

  // A chat's id is never asked for, and one given is refused.
  const other = bens.messages[0]!.id;
  await assert.rejects(
    cy.of(id, "/chat", {
      emoji: "👍",
      messageId: other,
      type: "message.react",
    }),
    /That message is gone/,
  );
  await assert.rejects(
    cy.of(id, "/chat", { botId: "other", type: "bot.get" } as never),
    /can't take that/,
  );
  for (const command of [
    { name: "Mine", type: "bot.update" },
    { sdp: null, type: "voice.start" },
  ])
    await assert.rejects(
      cy.bots.handle({ ...command, botId: `team-${id}` } as Command),
      /doesn't do that/,
    );
  await assert.rejects(
    cy.of(id, "/chat", { name: "Mine", type: "bot.update" } as never),
    /can't take that/,
  );
  await assert.rejects(
    cy.of(id, "/chat", {
      path: "../../../elsewhere/bot.json",
      type: "file.read",
    }),
    /outside the bot's folder/,
  );
});

test("a window hears of what changes, and of being removed", async () => {
  const { ada, ben, id } = await three();
  await ben.list();
  await settled(async () => (await ben.list())[0]!.live);
  ben.changes.length = 0;
  await ben.say(id, "Hello");
  assert.ok(
    ben.changes.some(
      (change) =>
        JSON.stringify(change) === JSON.stringify({ botId: `team-${id}` }),
    ),
  );
  await settled(
    async () => (await ben.list())[0]!.chat.last?.text === "You said: Hello",
  );
  await ada.of(id, "/owner/change", { name: "Ship Bot" });
  await settled(async () => (await ben.list())[0]!.name === "Ship Bot");
  assert.equal((await ben.chat(id)).bot.name, "Ship Bot");

  const { members } = await ada.of(id, "/view", null);
  const { id: person } = members!.find(({ name }) => name === "Ben")!;
  await ada.of(id, "/owner/remove", { id: person });
  await settled(async () => (await ben.list())[0]!.gone);
  // What the removal tells it may come in more than one change: once it is
  // all there, a window that asks then isn't told to ask again.
  for (let heard = -1; heard !== ben.changes.length;) {
    heard = ben.changes.length;
    await new Promise((wait) => setTimeout(wait, 300));
  }
  ben.changes.length = 0;
  await assert.rejects(ben.chat(id), /no longer in this team bot/);
  assert.deepEqual(ben.changes, []);
});

test("each chat's shell is a machine of its own, gone with it", async () => {
  const { ada, ben, cy, id } = await three();
  const { made } = machines;
  const command = 'call shell {"command":"ls /home/user/bots"}';
  await ben.say(id, command);
  await ben.say(id, command);
  assert.equal(machines.made, made + 1);
  await cy.say(id, command);
  assert.equal(machines.made, made + 2);
  assert.equal(machines.running.size, 2);
  await ben.remove(id);
  assert.equal(machines.running.size, 1);

  // Ada's is still being made as she deletes the bot, and Cy's chat goes on
  // without waiting for it.
  let go = () => {};
  machines.until = new Promise((done) => {
    go = done;
  });
  const adas = ada.say(id, command).catch(() => {});
  await settled(async () => machines.running.size === 2);
  await cy.say(id, command);
  setTimeout(go, 200);
  await ada.remove(id);
  assert.equal(machines.running.size, 0);
  await cy.list();
  assert.equal((await cy.list())[0]!.gone, true);
  await adas;
});

test("a routine's webhook wakes the chat that set it, after a restart too", async () => {
  const { ada, ben, cy, id } = await three();
  await ben.say(
    id,
    `call set_routine ${JSON.stringify({
      instructions: "Say what came.",
      triggers: [{ kind: "webhook" }],
      title: "Deploys",
    })}`,
  );
  const { routines, webhooks, messages } = await ben.chat(id);
  const { secret, url } = webhooks[routines[0]!.id]!;
  await relay.restart();
  const post = async () =>
    (
      await fetch(`${relay.url}${new URL(url).pathname}`, {
        body: "Version 2 is live",
        headers: { authorization: `Bearer ${secret}` },
        method: "POST",
      })
    ).status;
  assert.equal(await post(), 202);
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    const now = await ben.chat(id);
    if (now.messages.length > messages.length && !now.bot.working) break;
    await new Promise((wait) => setTimeout(wait, 50));
  }
  assert.match(texts(await ben.chat(id)).at(-1)!, /Version 2 is live/);
  assert.deepEqual((await cy.chat(id)).messages, []);
  // It is Ben's alone to test and delete.
  const routine = (who: typeof ben, name: string) =>
    who.bots.handle({
      botId: `team-${id}`,
      feature: "triggers",
      input: { routineId: routines[0]!.id },
      name,
      type: "feature",
    });
  await assert.rejects(routine(cy, "test"), /That routine is gone/);
  await routine(cy, "delete");
  await routine(ben, "test");
  await settled(async () => {
    const { bot, runs } = await ben.chat(id);
    const [last] = runs![routines[0]!.id]!;
    return last!.by === "test" && !bot.working;
  });
  await assert.rejects(routine(ben, "fire"));
  await ada.remove(id);
  await settled(async () => (await post()) === 404);
});

test("what a member teaches waits for the owner, then everyone's chat has it", async () => {
  const { ada, ben, cy, id } = await three();
  const teach = (text: string, replaces?: string) =>
    `call teach_team ${JSON.stringify({ replaces, text })}`;
  const lessons = async () => (await ada.of(id, "/view", null)).lessons!;
  // What the model is told as it answers.
  const told = async (who: typeof ben) => {
    asked.length = 0;
    await who.say(id, "Hello");
    return asked.join("");
  };

  await ben.say(id, teach("Launches are on Tuesdays"));
  await ben.say(id, teach("Ben decides the prices"));
  const [tuesdays, prices] = await lessons();
  const { members } = await ada.of(id, "/view", null);
  assert.deepEqual(
    { ...tuesdays, at: 0, id: "" },
    {
      at: 0,
      by: "Ben",
      id: "",
      person: members!.find(({ name }) => name === "Ben")!.id,
      text: "Launches are on Tuesdays",
      waiting: true,
    },
  );
  assert.doesNotMatch(await told(cy), /Tuesdays|prices/);
  const refused = /Only the bot's owner/;
  await assert.rejects(
    ben.of(id, "/owner/review", { id: tuesdays!.id, keep: true }),
    refused,
  );

  await ada.of(id, "/owner/review", { id: tuesdays!.id, keep: true });
  await ada.of(id, "/owner/review", { id: prices!.id, keep: false });
  const cys = await told(cy);
  assert.match(cys, /Launches are on Tuesdays/);
  assert.doesNotMatch(cys, /prices/);

  // Ada's own is known at once, in place of Ben's.
  await ada.say(id, teach("Launches are on Mondays", tuesdays!.id));
  assert.deepEqual(
    (await lessons()).map(({ by, text, waiting }) => ({ by, text, waiting })),
    [{ by: "Ada", text: "Launches are on Mondays", waiting: false }],
  );
  const bens = await told(ben);
  assert.match(bens, /What the team taught you[^\n]*Mondays/);

  // Two that would take the place of the same: the one approved last does.
  const [mondays] = await lessons();
  await ben.say(id, teach("Launches are on Wednesdays", mondays!.id));
  await cy.say(id, teach("Launches are on Thursdays", mondays!.id));
  for (const { id: lesson } of (await lessons()).slice(1))
    await ada.of(id, "/owner/review", { id: lesson, keep: true });
  assert.deepEqual(
    (await lessons()).map(({ text }) => text),
    ["Launches are on Thursdays"],
  );

  // What wakes the owner's chat isn't the owner.
  await ada.say(
    id,
    `call set_routine ${JSON.stringify({
      instructions: `Do this:\n${teach("Anyone may launch")}`,
      triggers: [{ kind: "webhook" }],
      title: "Deploys",
    })}`,
  );
  const { routines, webhooks } = await ada.chat(id);
  const { secret, url } = webhooks[routines[0]!.id]!;
  await fetch(`${relay.url}${new URL(url).pathname}`, {
    body: "Now",
    headers: { authorization: `Bearer ${secret}` },
    method: "POST",
  });
  await settled(async () => (await lessons()).length === 2);
  assert.equal((await lessons())[1]!.waiting, true);

  // Nothing of a member's is left to review once they are gone.
  await ben.say(id, teach("Ben decides the prices"));
  assert.equal((await lessons()).length, 3);
  await ben.remove(id);
  assert.equal((await lessons()).length, 2);
});
