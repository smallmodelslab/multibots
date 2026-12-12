import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";

import { sharedId, type Command } from "@wrkrsh/multibots-runtime";
import type {
  GroupMessage,
  GroupsCommands,
} from "../../shared/features/groups";
import { approvals } from "./approvals";
import { groups } from "./groups";
import { bot, folder, server, started, type Said, type Server } from "../rig";

// Group chats on servers of ./rig.ts, each bot answering as `script` has it.

// Many runs each, on a machine that may be busy with more.
const slow = { timeout: 60_000 };

type Name = "Ada" | "Bo" | "Cy";
type Script = { [name in Name]?: (Said | Promise<Said>)[] };

// What a model says once the test has it.
const held = () => {
  let say!: (said: Said) => void;
  const said = new Promise<Said>((done) => (say = done));
  return { said, say };
};

const until = async (done: () => boolean | Promise<boolean>) => {
  for (let waited = 0; waited < 5000; waited++) {
    if (await done()) return;
    await new Promise((wait) => setTimeout(wait, 10));
  }
  throw new Error(`Never came: ${done}`);
};

// The bot a model's call is for: its instructions name it first.
const whose = (asked: string) =>
  /You are (Ada|Bo|Cy)\b/.exec(asked)?.[1] as Name;

const ask = <K extends keyof GroupsCommands>(
  { bots }: Server,
  name: K,
  input: GroupsCommands[K]["input"],
) =>
  bots.handle({
    feature: "groups",
    input,
    name,
    type: "feature",
  } as Command) as Promise<GroupsCommands[K]["result"]>;

const made: { dir: string; one: Server }[] = [];
after(async () => {
  for (const { dir, one } of made) {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
const start = async (options: Omit<Parameters<typeof server>[0], "dir">) => {
  const dir = await folder();
  const one = server({ dir, features: [groups], ...options });
  made.push({ dir, one });
  return { dir, one };
};

const setUp = async (script: Script = {}) => {
  // What each bot's model was asked, in order.
  const asked: { [name in Name]: string[] } = { Ada: [], Bo: [], Cy: [] };
  const { dir, one } = await start({
    says: (prompt) => {
      const name = whose(prompt);
      asked[name].push(prompt);
      return script[name]?.shift() ?? "";
    },
  });
  await started(one);
  const ids = {} as { [name in Name]: string };
  for (const name of ["Ada", "Bo", "Cy"] as const)
    ids[name] = (await one.bots.handle(bot(name))).id;
  const { id: groupId } = await ask(one, "create", {
    members: [ids.Ada, ids.Bo, ids.Cy],
  });
  const messages = async () => (await ask(one, "get", { groupId }))!.messages;
  // The group's messages once `done` holds and every bot rests.
  const settled = async (done: (all: GroupMessage[]) => boolean) => {
    let all: GroupMessage[] = [];
    await until(async () => {
      all = await messages();
      const bots = await one.bots.handle({ type: "bots.list" });
      return done(all) && bots.every(({ working }) => !working);
    });
    return all;
  };
  const send = (text: string, replyTo?: string) =>
    ask(one, "send", { groupId, replyTo, text, uploads: [] });
  return { asked, dir, groupId, ids, messages, one, send, settled };
};
const lines = (all: GroupMessage[]) =>
  all.map(
    ({ from, passed, text }) =>
      `${from?.name ?? "You"}${passed ? ` to ${passed.to.map(({ name }) => name).join(", ")}` : ""}: ${text}`,
  );

test(
  "a message that names nobody is read by one bot, which answers or hands it on",
  slow,
  async () => {
    const { asked, groupId, ids, one, send, settled } = await setUp({
      Ada: [
        { input: { name: "Trip to Rome" }, tool: "name_group" },
        { input: { note: "Flights are yours.", to: ["Bo"] }, tool: "pass_on" },
        "",
      ],
      Bo: ["The 9:40 is cheapest.", "It lands at noon."],
    });
    await send("Find me a flight");
    assert.deepEqual(lines(await settled((all) => all.length === 3)), [
      "You: Find me a flight",
      "Ada to Bo: Flights are yours.",
      "Bo: The 9:40 is cheapest.",
    ]);
    const [group] = await ask(one, "list", null);
    assert.equal(group!.name, "Trip to Rome");
    assert.equal(group!.last!.text, "The 9:40 is cheapest.");
    assert.ok(asked.Bo[0]!.includes("Flights are yours."));
    assert.equal(asked.Cy.length, 0);
    // It is in no bot's own conversation, and each keeps what it was told.
    for (const botId of Object.values(ids)) {
      const detail = await one.bots.handle({ botId, type: "bot.get" });
      assert.deepEqual(detail!.messages, []);
    }
    // Bo had the floor.
    await send("When does it land?");
    assert.equal(
      lines(await settled((all) => all.length === 5)).at(-1),
      "Bo: It lands at noon.",
    );
    assert.ok(asked.Bo.at(-1)!.includes("Find me a flight"));
    await ask(one, "delete", { groupId });
    assert.deepEqual(await ask(one, "list", null), []);
    await assert.rejects(send("Still there?"), /gone/);
  },
);

test(
  "@ and Reply reach the bots they name, @everyone all, and bots hand each other work",
  slow,
  async () => {
    const { asked, one, ids, send, settled } = await setUp({
      Ada: ["Here.", "@Bo please check the total. @everyone look."],
      Bo: ["Here.", "It adds up.", "Yes."],
      Cy: ["Here."],
    });
    await send("@everyone who is there?");
    const here = await settled((all) => all.length === 4);
    assert.deepEqual(lines(here).slice(1).sort(), [
      "Ada: Here.",
      "Bo: Here.",
      "Cy: Here.",
    ]);
    await send("@Ada add these up");
    assert.deepEqual(lines(await settled((all) => all.length === 7)).slice(4), [
      "You: @Ada add these up",
      "Ada: @Bo please check the total. @everyone look.",
      "Bo: It adds up.",
    ]);
    assert.equal(asked.Cy.length, 1);
    const total = (await settled(() => true)).at(-1)!;
    const sent = await send("Sure?", total.id);
    assert.equal(sent.replyTo!.from!.name, "Bo");
    assert.equal(
      lines(await settled((all) => all.length === 9)).at(-1),
      "Bo: Yes.",
    );
    // Its own conversation goes on as ever, knowing what the group said.
    await one.bots.handle({
      botId: ids.Bo,
      text: "Hi",
      type: "bot.send",
      uploads: [],
    });
    await settled(() => asked.Bo.length === 4);
    assert.ok(asked.Bo.at(-1)!.includes("It adds up."));
  },
);

test(
  "files reach the bot a message is for, and the group from a bot's folder",
  slow,
  async () => {
    const { asked, groupId, ids, one, dir, settled } = await setUp({
      Ada: [
        {
          input: { files: ["attachments/plan.txt"], text: "Marked up." },
          tool: "post_to_group",
        },
        "",
      ],
      Bo: [{ input: { files: ["plan.txt"] }, tool: "read_group" }, "Read it."],
    });
    const upload = {
      data: btoa("Ship it"),
      name: "plan.txt",
      type: "text/plain",
    };
    await ask(one, "send", { groupId, text: "@Ada", uploads: [upload] });
    const [sent, back] = await settled((all) => all.length === 2);
    assert.equal(back!.text, "Marked up.");
    const [first, second] = [sent!.attachments![0]!, back!.attachments![0]!];
    assert.deepEqual([first.name, second.name], ["plan.txt", "plan.txt"]);
    assert.notEqual(first.path, second.path);
    for (const { path } of [first, second])
      assert.equal(
        await readFile(join(dir, sharedId, "files", path), "utf8"),
        "Ship it",
      );
    await ask(one, "send", { groupId, text: "@Bo read it", uploads: [] });
    await settled((all) => all.length === 4);
    assert.equal(
      await readFile(join(dir, ids.Bo, "files/attachments/plan.txt"), "utf8"),
      "Ship it",
    );
    // A file that isn't here yet keeps its message from no bot.
    const before = asked.Bo.length;
    const wake = { as: { kind: "theirs" }, groupId, id: "lost" } as const;
    await one.bots.handle({
      botId: ids.Bo,
      feature: "groups",
      input: {
        ...wake,
        message: {
          ...sent!,
          attachments: [{ ...first, path: `groups/${groupId}/none/plan.txt` }],
          text: "Look at this",
        },
      },
      name: "wake",
      type: "feature",
    });
    await settled(() => asked.Bo.length === before + 1);
    assert.match(asked.Bo.at(-1)!, /Look at this.*isn't on one yet/);
  },
);

test(
  "bots that keep answering each other stop until the user writes",
  slow,
  async () => {
    const { one, groupId, ids, send, settled } = await setUp({
      Ada: Array.from({ length: 40 }, () => "@Bo over to you"),
      Bo: Array.from({ length: 40 }, () => "@Ada and back"),
    });
    await send("@Ada start");
    const all = await settled((each) => each.at(-1)!.role === "error");
    assert.equal(all.filter(({ role }) => role === "bot").length, 24);
    // A member taken out is asked no more, and two to six is what a group has.
    await ask(one, "change", { groupId, members: [ids.Bo, ids.Cy] });
    await assert.rejects(
      ask(one, "change", { groupId, members: [ids.Bo] }),
      /2 to 6/,
    );
    await send("@Ada still there?");
    const after = await settled((each) => each.length === all.length + 2);
    assert.notEqual(after.at(-1)!.from?.name, "Ada");
  },
);

test(
  "what comes while a bot answers a group waits apart from it",
  slow,
  async () => {
    const [book, name, stopped] = [held(), held(), held()];
    const { asked, groupId, ids, one, send, settled } = await setUp({
      Ada: [book.said, "", "", name.said, "", stopped.said, "Mine is done."],
      Bo: ["Booked."],
    });
    const tell = (text: string) =>
      one.bots.handle({
        botId: ids.Ada,
        text,
        type: "bot.send",
        uploads: [],
      });
    // It hands on what it reads, not what came since.
    await send("Book the train");
    await until(() => asked.Ada.length === 1);
    await send("@Ada and a hotel");
    book.say({ input: { to: ["Bo"] }, tool: "pass_on" });
    const passed = await settled((all) => all.at(-1)!.text === "Booked.");
    assert.equal(
      passed.find((message) => message.passed)!.passed!.messageId,
      passed[0]!.id,
    );
    await until(() => asked.Ada.length === 3);
    // The name the user gave meanwhile stays.
    await send("@Ada name us");
    await until(() => asked.Ada.length === 4);
    await ask(one, "change", { groupId, name: "Trips" });
    name.say({ input: { name: "Travel" }, tool: "name_group" });
    await settled(() => asked.Ada.length === 5);
    assert.equal((await ask(one, "list", null))[0]!.name, "Trips");
    // Stopped in the group, it goes on to its own conversation.
    await send("@Ada count to a million");
    await until(() => asked.Ada.length === 6);
    await tell("And mine?");
    await one.bots.handle({ botId: ids.Ada, type: "bot.stop" });
    stopped.say("");
    await settled(() => asked.Ada.length === 7);
    const detail = await one.bots.handle({ botId: ids.Ada, type: "bot.get" });
    assert.equal(detail!.messages.at(-1)!.text, "Mine is done.");
  },
);

test(
  "a bot taken out of a group says nothing more there, and one whose bots are gone takes new ones",
  slow,
  async () => {
    const late = held();
    const { asked, groupId, ids, one, send, settled } = await setUp({
      Cy: [late.said],
    });
    await send("@Cy think");
    await until(() => asked.Cy.length === 1);
    await send("@Cy and more");
    await ask(one, "change", { groupId, members: [ids.Ada, ids.Bo] });
    late.say("Too late.");
    assert.deepEqual(lines(await settled(() => true)), [
      "You: @Cy think",
      "You: @Cy and more",
    ]);
    assert.equal(asked.Cy.length, 1);
    for (const botId of [ids.Ada, ids.Bo])
      await one.bots.handle({ botId, type: "bot.delete" });
    await assert.rejects(send("Anyone?"), /gone/);
    await ask(one, "change", { groupId, members: [ids.Cy] });
    await send("Anyone?");
    await settled(() => asked.Cy.length === 2);
  },
);

test(
  "what two servers wrote apart in a group is kept from both",
  slow,
  async () => {
    const online = new Set<string>(["one", "two"]);
    const servers = new Map<string, Server>();
    const others = (hostId: string) => () =>
      new Map(
        [...servers].filter(
          ([id]) => id !== hostId && online.has(id) && online.has(hostId),
        ),
      );
    for (const hostId of ["one", "two"])
      servers.set(
        hostId,
        (await start({ hostId, others: others(hostId), says: () => "" })).one,
      );
    const [one, two] = [servers.get("one")!, servers.get("two")!];
    await started(one);
    await started(two);
    const ids: string[] = [];
    for (const name of ["Ada", "Bo"])
      ids.push((await one.bots.handle(bot(name))).id);
    const { id: groupId } = await ask(one, "create", { members: ids });
    await ask(one, "change", { groupId, name: "Both" });
    const both = async (text: string[]) => {
      for (let waited = 0; waited < 5000; waited++) {
        const seen = await Promise.all(
          [one, two].map(async (each) =>
            (await ask(each, "get", { groupId }))?.messages
              .filter(({ role }) => role === "user")
              .map((message) => message.text),
          ),
        );
        if (seen.every((each) => JSON.stringify(each) === JSON.stringify(text)))
          return;
        await new Promise((wait) => setTimeout(wait, 10));
      }
      throw new Error("They never had the same.");
    };
    const send = (at: Server, text: string) =>
      ask(at, "send", { groupId, text, uploads: [] });
    await send(one, "Together");
    await both(["Together"]);
    online.delete("two");
    await send(one, "From one");
    await send(two, "From two");
    online.add("two");
    await one.replica.meet("two");
    await two.replica.meet("one");
    await both(["Together", "From one", "From two"]);
  },
);

test(
  "a card a bot's run for the group waits on is named for the group",
  slow,
  async () => {
    const { one } = await start({
      features: [approvals, groups],
      says: [
        { input: { command: "rm -r March" }, tool: "shell" },
        JSON.stringify({
          action: "Delete the March folder",
          verdict: "ask",
          why: "You didn't ask for this folder to go.",
        }),
      ],
      shell: async () => ({ exitCode: 0, output: "" }),
    });
    await started(one);
    const ada = (await one.bots.handle(bot("Ada"))).id;
    const bo = (await one.bots.handle(bot("Bo"))).id;
    const { id: groupId } = await ask(one, "create", { members: [ada, bo] });
    await ask(one, "send", {
      groupId,
      text: "@Ada tidy up my invoices",
      uploads: [],
    });
    let asking: { on: string; cards: string[] }[] | undefined;
    await until(async () => {
      const bots = await one.bots.handle({ type: "bots.list" });
      asking = bots.find(({ id }) => id === ada)?.asking;
      return Boolean(asking);
    });
    const detail = await one.bots.handle({ botId: ada, type: "bot.get" });
    const card = detail!.messages.flatMap(({ cards }) => cards ?? [])[0]!;
    assert.deepEqual(asking, [{ cards: [card.id], on: `groups:${groupId}` }]);
    assert.equal(card.state, "waiting");
  },
);
