import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { mock, test } from "node:test";

import type { Card, Schedule, Trigger } from "@wrkrsh/multibots-runtime";
import {
  startsOf,
  type TemplateCard,
  type TemplatesCommands,
} from "../shared/features/templates";
import { startedBy, triggersOf } from "../shared/routines";
import { defineFeature } from "./features";
import { skills } from "./features/skills";
import { templates } from "./features/templates";
import { triggers } from "./features/triggers";
import { folder, server, started } from "./rig";
import type { Server } from "./rig";

// Sharing a bot as a copy, between two people's servers of ./rig.ts and a relay
// that keeps templates as relay/src/template.ts does, and can be down. It
// stands in for fetch: whichever relay the runtime was loaded with, no test
// reaches the real one.
const kept = new Map<string, string>();
let down = false;
const relay = async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const [, path, id = ""] = new URL(request.url).pathname.split("/");
  assert.equal(path, "templates", `${request.url} is not for a test to ask`);
  const answer = (status: number, body?: string) =>
    new Response(body ?? null, { status });
  if (down) return answer(503);
  if (request.method === "GET") {
    const template = kept.get(id);
    return template ? answer(200, `{"template":${template}}`) : answer(404);
  }
  const secret = request.headers.get("authorization")!.slice("Bearer ".length);
  const hash = createHash("sha256").update(secret).digest("hex");
  if (hash.slice(0, 32) !== id) return answer(401);
  if (request.method === "DELETE") kept.delete(id);
  else kept.set(id, await request.text());
  return answer(204);
};

// A feature that makes a bot with a skill and routines.
const daily: Schedule = {
  days: [1, 2, 3, 4, 5],
  hour: 8,
  kind: "weekly",
  minute: 30,
  timeZone: "America/Toronto",
};
// What else starts a routine: what calls its webhook, a page that changes, and
// a command, which stays with the bot.
const calls: Trigger = {
  kind: "webhook",
  only: "It is about money",
  where: [{ field: "body.action", is: "is", values: ["opened"] }],
};
const watching = (source: object): Trigger => ({
  kind: "event",
  on: "watch",
  spec: { minutes: 60, source, what: "new prices" },
  words: "New prices, checked every hour",
});
const page = watching({ kind: "page", url: "https://example.com/prices" });
const skill = {
  content: "Be brief.",
  description: "How to write",
  name: "Tone",
};
const maker = defineFeature<{ make: { input: null; result: string } }>({
  commands: {
    make: async (_input, { host }) => {
      const instructions =
        "Read the news. The API key is sk-proj-abcdefghij0123456789.";
      const { id } = await host.bots.create({
        hue: 200,
        instructions,
        name: "Ada",
        recipe: {
          memory: [],
          plugins: [],
          profile: { description: instructions, name: "Ada" },
          routines: [],
          skills: [skill],
        },
        routines: [
          {
            enabled: true,
            instructions: "Sum up the news.",
            schedule: daily,
            title: "Morning news",
          },
          {
            enabled: true,
            instructions: "Call the dentist.",
            schedule: { at: Date.now() + 86_400_000, kind: "once" },
            title: "Dentist",
          },
          {
            enabled: false,
            instructions: "Say what changed.",
            ...startedBy([
              { kind: "schedule", schedule: daily },
              calls,
              page,
              watching({ command: "cat prices", kind: "command" }),
            ]),
            title: "Prices",
          },
        ],
      });
      return id;
    },
  },
  name: "maker",
});

const asking =
  ({ bots }: Server) =>
  <K extends keyof TemplatesCommands>(
    name: K,
    input: TemplatesCommands[K]["input"],
    botId?: string,
  ) =>
    bots.handle({
      botId,
      feature: "templates",
      input,
      name,
      type: "feature",
    }) as Promise<TemplatesCommands[K]["result"]>;

test("a bot is shared as a copy, updated, and its link turned off", async () => {
  const { mock: asked } = mock.method(globalThis, "fetch", relay);
  const dirs = [await folder(), await folder()];
  const features = [maker, skills, templates, triggers];
  const one = await started(server({ dir: dirs[0]!, features }));
  const two = await started(server({ dir: dirs[1]!, features }));
  const [mine, theirs] = [asking(one), asking(two)];
  const { bots } = one;
  try {
    const botId = (await bots.handle({
      feature: "maker",
      input: null,
      name: "make",
      type: "feature",
    })) as string;
    const cards = async () =>
      (await bots.handle({ botId, type: "bot.get" }))!.messages.flatMap(
        ({ cards = [], id }) =>
          (cards as Card<TemplateCard>[]).map((card) => ({ card, id })),
      );
    const decide = async (choice: string) => {
      const { card, id } = (await cards()).at(-1)!;
      await bots.handle({
        botId,
        cardId: card.id,
        choice,
        messageId: id,
        type: "card.decide",
      });
      return (await cards()).at(-1)!.card;
    };

    // Its card holds what goes, without what is at a date or runs a command,
    // and says what should not.
    await mine("build", null, botId);
    const { card } = (await cards()).at(-1)!;
    assert.equal(card.state, "waiting");
    assert.deepEqual(
      card.data.template!.routines.map((routine) => [
        routine.title,
        ...startsOf(routine, "UTC"),
      ]),
      [
        ["Morning news", "Weekdays at 8:30 AM"],
        [
          "Prices",
          "Weekdays at 8:30 AM",
          "Webhook",
          "Only when body.action is “opened”",
          "Only: It is about money",
          "New prices, checked every hour: https://example.com/prices",
        ],
      ],
    );
    assert.deepEqual(card.data.template!.skills, [skill]);
    assert.deepEqual(
      card.data.leaks!.map(({ what, where }) => [what, where]),
      [["An API key", "its instructions"]],
    );
    assert.equal(kept.size, 0);

    // Looked at again, it holds what the bot is now; shared, its link has that.
    await bots.handle({
      botId,
      instructions: "Read the news.",
      type: "bot.update",
    });
    const checked = await decide("check");
    assert.deepEqual([checked.state, checked.data.leaks], ["waiting", []]);
    // Once shared, what it held is not kept in the conversation too.
    const { link, template } = (await decide("publish")).data;
    assert.equal(template, undefined);
    assert.deepEqual(await mine("shared", null, botId), { link });
    const id = link!.split("/").at(-1)!;
    const read = (await theirs("read", { id }))!;
    assert.equal(read.instructions, "Read the news.");

    // What a page watched really is shows, whatever its link says of it; and
    // one with a command isn't taken.
    const forge = (change: object) => {
      const forged = JSON.parse(kept.get(id)!);
      Object.assign(forged.routines[1].triggers[2], change);
      return { id: crypto.randomUUID(), template: forged };
    };
    const honest = kept.get(id)!;
    kept.set(id, JSON.stringify(forge({ words: "Nothing" }).template));
    assert.deepEqual(await theirs("read", { id }), read);
    kept.set(id, honest);
    await assert.rejects(
      theirs(
        "add",
        forge({
          spec: { source: { command: "id", kind: "command" }, what: "it" },
        }),
      ),
      /newer Multibots/,
    );

    // Someone else's copy is theirs: its routines paused, in their time zone,
    // with its skills; and added again, it is the same bot.
    const add = { id: crypto.randomUUID(), template: read };
    const copy = await theirs("add", add);
    assert.equal((await theirs("add", add)).id, copy.id);
    assert.equal((await two.bots.handle({ type: "bots.list" })).length, 1);
    const detail = (await two.bots.handle({
      botId: copy.id,
      type: "bot.get",
    }))!;
    assert.equal(detail.bot.name, "Ada");
    assert.equal(detail.messages.length, 0);
    const here: Trigger = {
      kind: "schedule",
      schedule: { ...daily, timeZone: "UTC" },
    };
    assert.deepEqual(
      detail.routines.map((routine) => [
        routine.enabled,
        ...triggersOf(routine),
      ]),
      [
        [false, here],
        [false, here, calls, page],
      ],
    );
    await theirs("build", null, copy.id);
    const { messages } = (await two.bots.handle({
      botId: copy.id,
      type: "bot.get",
    }))!;
    assert.deepEqual(
      (messages.at(-1)!.cards as Card<TemplateCard>[])[0]!.data.template!
        .skills,
      [skill],
    );

    // Updated, the same link holds the bot as it is now; before that, as it
    // was.
    await bots.handle({ botId, name: "Grace", type: "bot.update" });
    await mine("build", null, botId);
    assert.equal((await theirs("read", { id }))!.name, "Ada");
    assert.equal((await decide("publish")).data.link, link);
    assert.equal((await theirs("read", { id }))!.name, "Grace");

    // Turned off, it reads as nothing, and every card of it says so.
    await mine("remove", null, botId);
    assert.equal(await theirs("read", { id }), null);
    assert.equal(await mine("shared", null, botId), null);
    assert.ok((await cards()).every(({ card }) => card.data.off));

    // One that can't be shared now says so, and is let go of all the same.
    down = true;
    await mine("build", null, botId);
    await assert.rejects(decide("publish"), /sharing service answered 503/);
    assert.equal((await decide("cancel")).state, "done");
    down = false;

    // Deleting the bot turns its link off, once the relay can be reached.
    await mine("build", null, botId);
    const again = (await decide("publish")).data.link!.split("/").at(-1)!;
    assert.notEqual(again, id);
    down = true;
    await bots.handle({ botId, type: "bot.delete" });
    bots.tick();
    down = false;
    assert.equal(kept.size, 1);
    for (let left = 50; kept.size && left; left -= 1) {
      bots.tick();
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.equal(kept.size, 0);
  } finally {
    await Promise.all([one.bots.close(), two.bots.close()]);
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
    asked.restore();
  }
});
