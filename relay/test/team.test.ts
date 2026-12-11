import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, test } from "node:test";

import type { TeamAsk, TeamAsks } from "../../src/shared/features/team";
import type { Server } from "../../src/runtime/rig";
import { invite, key, startRelay } from "./rig";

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
  const { bots } = await started(made);
  const ask = <T>(name: string, input: unknown = null) =>
    bots.handle({
      feature: "team",
      input,
      name,
      type: "feature",
    }) as Promise<T>;
  return {
    server: made,
    list: () => ask<{ gone: boolean; name: string }[]>("list"),
    join: (link: string) => ask<string>("join", { link }),
    make: (given: object = {}) =>
      ask<string>("create", {
        bot: { hue: 30, instructions: "Plan launches.", name: "Launch Bot" },
        invite,
        key,
        owner: "Ada",
        timeZone: "America/Toronto",
        ...given,
      }),
    of: <P extends keyof TeamAsks>(
      id: string,
      path: P,
      input: TeamAsks[P]["input"],
    ) =>
      ask<TeamAsks[P]["result"]>("ask", {
        id,
        input,
        path,
      } satisfies TeamAsk<P>),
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

  const seen = await ben.of(id, "/view", null);
  assert.deepEqual(seen, {
    hue: 30,
    id,
    instructions: null,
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
  await ben.of(id, "/leave", null);
  assert.deepEqual(await ben.list(), []);
  assert.deepEqual((await ada.of(id, "/view", null)).members, []);

  await ada.of(id, "/owner/delete", null);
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
  await desktop.of(id, "/leave", null);
  await meet();
  assert.deepEqual(await seen(), [[], []]);
});
