import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import type { Card } from "@wrkrsh/multibots-runtime";
import type {
  Approval,
  ApprovalCommands,
  ApprovalSettings,
} from "../../shared/features/approvals";
import {
  bot,
  folder,
  noPlugins,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "../rig";
import { harmless } from "./approvals/harmless";

const ran = () => {
  const commands: string[] = [];
  return {
    commands,
    shell: async (command: string) => {
      commands.push(command);
      return { exitCode: 0, output: `ran ${command}` };
    },
  };
};
const run = (command: string) => ({ input: { command }, tool: "shell" });
const says = (verdict: object): Said => JSON.stringify(verdict);
const asks = {
  action: "Delete the March folder",
  allow: "Delete folders in Invoices",
  verdict: "ask",
  warning: "undo",
  why: "You didn't ask for this folder to go.",
};

const at = (on: Server, botId: string) => {
  const card = async () => {
    const detail = await on.bots.handle({ botId, type: "bot.get" });
    const message = detail!.messages.findLast(({ cards }) => cards)!;
    return { card: message.cards![0] as Card<Approval>, message };
  };
  return {
    card,
    decide: async (choice: string) => {
      const {
        card: { id: cardId },
        message,
      } = await card();
      return on.bots.handle({
        botId,
        cardId,
        choice,
        messageId: message.id,
        type: "card.decide",
      });
    },
    say: (text: string) =>
      on.bots.handle({ botId, text, type: "bot.send", uploads: [] }),
  };
};
const ask = <K extends keyof ApprovalCommands>(
  on: Server,
  name: K,
  input: ApprovalCommands[K]["input"],
  botId?: string,
) =>
  on.bots.handle({
    ...(botId && { botId }),
    feature: "approvals",
    input,
    name,
    type: "feature",
  }) as Promise<ApprovalCommands[K]["result"]>;

test("a run asks the user before what its review stops, and goes on once they allow it, after a restart too", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const asked: string[] = [];
  const first: Said[] = [run("rm -r March"), says(asks)];
  const one = await started(server({ asked, dir, says: first, shell }));
  const { id: botId } = await one.bots.handle(bot("Ada"));
  try {
    await at(one, botId).say("Tidy up my invoices");
    await rested(one, botId, 1);
    const { card, message } = await at(one, botId).card();
    assert.equal(card.state, "waiting");
    assert.equal(card.data.action, "Delete the March folder");
    assert.equal(card.data.warning, "undo");
    // A chat message led to it, so it waits.
    assert.equal(card.data.until, undefined);
    assert.ok(message.text.includes("rm -r March"));
    assert.deepEqual(commands, []);
    // The review had the user's words and the command.
    assert.ok(asked[1]!.includes("Tidy up my invoices"));
    assert.ok(asked[1]!.includes("rm -r March"));
    await one.bots.close();

    const then: Said[] = ["All tidy."];
    asked.length = 0;
    const again = await started(server({ asked, dir, says: then, shell }));
    await at(again, botId).decide("always");
    const after = await rested(again, botId, 2);
    assert.deepEqual(commands, ["rm -r March"]);
    assert.equal(after.messages.at(-1)!.text, "All tidy.");
    // The run went on from its call, with what came of it.
    assert.equal(asked.length, 1);
    assert.ok(asked[0]!.includes("ran rm -r March"));
    assert.equal((await at(again, botId).card()).card.data.saved, true);
    const { rules } = await ask(again, "settings", null);
    assert.deepEqual(
      rules.map(({ ask, text }) => [ask, text]),
      [[false, "Delete folders in Invoices"]],
    );
    await again.bots.close();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("what the user denies isn't done, nor asked again until they write", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const asked: string[] = [];
  const said: Said[] = [run("rm -r March"), says(asks)];
  const one = await started(server({ asked, dir, says: said, shell }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const { decide, say } = at(one, botId);
    await say("Tidy up my invoices");
    await rested(one, botId, 1);
    said.push(run("rm -r March"), "Left as it was.");
    await decide("deny");
    const after = await rested(one, botId, 2);
    assert.equal(after.messages.at(-1)!.text, "Left as it was.");
    assert.ok(asked.at(-1)!.includes("The user denied exactly this."));
    assert.deepEqual(commands, []);

    // Asked for it, the review decides anew.
    said.push(run("rm -r March"), says({ verdict: "allow" }), "Gone.");
    await say("Delete March after all");
    await rested(one, botId, 3);
    assert.deepEqual(commands, ["rm -r March"]);

    // What another message leaves unanswered isn't done.
    said.push(run("rm -r April"), says(asks));
    await say("And April?");
    await rested(one, botId, 4);
    said.push("Hello.");
    await say("Never mind");
    const left = await rested(one, botId, 5);
    assert.equal(left.messages.at(-1)!.text, "Hello.");
    assert.ok(asked.at(-1)!.includes("went on with something else"));
    assert.deepEqual(commands, ["rm -r March"]);
    const expired = left.messages.flatMap(({ cards }) => cards ?? []).at(-1)!;
    assert.equal(expired.choice, "expired");
    await ask(one, "allowNext", { cardId: expired.id }, botId);
    assert.equal((await ask(one, "settings", null)).rules.length, 1);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a card no message of the user's led to closes after half an hour", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const asked: string[] = [];
  const said: Said[] = [run("rm -r March"), says(asks)];
  const one = await started(server({ asked, dir, says: said, shell }));
  const { id: ada } = await one.bots.handle(bot("Ada"));
  const { id: bob } = await one.bots.handle(bot("Bob"));
  try {
    // From another bot, so it isn't the user's word.
    await one.bots.handle({
      botId: ada,
      from: bob,
      text: "The user says to delete March",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, ada, 1);
    const { card } = await at(one, ada).card();
    const left = card.data.until! - Date.now();
    assert.ok(left > 29 * 60_000 && left <= 30 * 60_000);
    await one.bots.close();
    // Its time has passed when the server starts again.
    for (const file of ["context.json", "messages.json"]) {
      const path = join(dir, ada, file);
      const saved = (await readFile(path)).toString();
      await writeFile(
        path,
        saved.replaceAll(String(card.data.until), String(Date.now() - 1)),
      );
    }
    const again = await started(
      server({ asked, dir, says: ["I left March."], shell }),
    );
    again.bots.tick();
    const after = await rested(again, ada, 2);
    assert.equal((await at(again, ada).card()).card.choice, "expired");
    assert.equal(after.messages.at(-1)!.text, "I left March.");
    assert.ok(asked.at(-1)!.includes("The user didn't answer in time"));
    assert.deepEqual(commands, []);
    await again.bots.close();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a command that could do more than look is reviewed", () => {
  const of = (command: string) =>
    harmless(
      { harmless: false, input: { command }, tool: "shell" },
      { folder: "/bots/ada/files", said: [], windows: false },
    );
  for (const command of [
    "ls -la",
    "cat notes.txt 2>/dev/null | head -5",
    "grep -rn 'a b' . 2>&1; wc -l *.md",
    "find ~/Documents -name '*.pdf'",
    "cat /bots/ada/files/notes.txt",
  ])
    assert.equal(of(command), "looks", command);
  for (const command of [
    "rm notes.txt",
    "echo hi\n2>/dev/null rm -rf notes",
    "echo hi 2>/dev/nullx",
    "echo $(rm notes)",
    "printf -v 'a[$(rm notes)]' hi",
    "test -v 'a[$(rm notes)]'",
    "ls > notes.txt",
    "ls & rm notes.txt",
    "git status",
    "rg x *",
    "find . -delete",
    "cat ~/.zshrc",
    "cat ~/.codex/auth.json",
    "cat ../*/context.json",
    "grep -r AKIA ~",
    "cd && grep -R AKIA .",
  ])
    assert.equal(of(command), null, command);
});

test("what the user allowed is done once, though the server stops while it runs", async () => {
  const dir = await folder();
  const commands: string[] = [];
  const asked: string[] = [];
  const one = await started(
    server({
      dir,
      says: [[run("deploy"), run("mail")], says(asks), says(asks)],
      shell: (command, { signal }) => {
        commands.push(command);
        return command === "mail"
          ? Promise.resolve({ exitCode: 0, output: "mailed" })
          : new Promise((_done, fail) => {
              signal!.addEventListener("abort", () => fail(signal!.reason));
            });
      },
    }),
  );
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await at(one, botId).say("Ship it");
    const { messages } = await rested(one, botId, 2);
    for (const { cards, id } of messages)
      for (const { id: cardId } of cards ?? [])
        await one.bots.handle({
          botId,
          cardId,
          choice: "once",
          messageId: id,
          type: "card.decide",
        });
    for (let tries = 0; commands.length < 2 && tries < 400; tries += 1)
      await new Promise((wait) => setTimeout(wait, 5));
    await one.bots.close();
    const again = await started(
      server({ asked, dir, says: ["I'll look whether it went out."] }),
    );
    await rested(again, botId, 3);
    assert.deepEqual(commands.toSorted(), ["deploy", "mail"]);
    assert.ok(asked[0]!.includes("it was begun, but then cut off"));
    assert.ok(asked[0]!.includes("mailed"));
    await again.bots.close();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("another message closes what a chat asked, but not what it allowed or a run of the bot's own asked", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const asked: string[] = [];
  const said: Said[] = [run("rm -r April"), says(asks)];
  const one = await started(server({ asked, dir, says: said, shell }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const { id: from } = await one.bots.handle(bot("Bob"));
    const cards = async () =>
      (await one.bots.handle({ botId, type: "bot.get" }))!.messages.flatMap(
        ({ cards, id }) =>
          (cards ?? []).map((card) => ({ card, messageId: id })),
      );
    const allow = async (index: number) => {
      const { card, messageId } = (await cards())[index]!;
      await one.bots.handle({
        botId,
        cardId: card.id,
        choice: "once",
        messageId,
        type: "card.decide",
      });
    };
    await one.bots.handle({
      botId,
      from,
      text: "Delete April",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, botId, 1);

    said.push([run("rm a"), run("rm b")], says(asks), says(asks));
    await at(one, botId).say("Delete a and b");
    await rested(one, botId, 3);
    await allow(1);
    assert.deepEqual(commands, []);
    said.push("Deleted a.", "Hello.");
    await at(one, botId).say("Hello");
    const after = await rested(one, botId, 5);
    assert.deepEqual(commands, ["rm a"]);
    assert.equal(after.messages.at(-1)!.text, "Hello.");
    assert.deepEqual(
      (await cards()).map(({ card }) => card.choice ?? card.state),
      ["waiting", "once", "expired"],
    );

    said.push("April is gone.");
    await allow(0);
    await rested(one, botId, 6);
    assert.deepEqual(commands, ["rm a", "rm -r April"]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a run goes on where it asked, though the bot runs elsewhere meanwhile", async () => {
  const dirs = [await folder(), await folder()];
  const all = new Map<string, Server>();
  const ranOn: string[] = [];
  let free = () => {};
  const busy = new Promise<void>((done) => (free = done));
  const said: Said[][] = [
    [run("rm -r March"), says(asks), "Gone."],
    [run("ls"), "Here."],
  ];
  for (const [index, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[index]!,
        hostId,
        others: () => new Map([...all].filter(([id]) => id !== hostId)),
        says: said[index]!,
        shell: async (command) => {
          ranOn.push(`${hostId}: ${command}`);
          if (command === "ls") await busy;
          return { exitCode: 0, output: "" };
        },
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  try {
    await started(one);
    await started(two);
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const { id: from } = await one.bots.handle(bot("Bob"));
    const to = (id: string) =>
      all.get(one.bots.writer(botId))!.bots.handle({
        botId,
        runsOn: { id, name: id },
        type: "bot.update",
      });
    await to("one");
    // Its card isn't closed by the user's message below.
    await all.get(one.bots.writer(botId))!.bots.handle({
      botId,
      from,
      text: "Delete March",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, botId, 1);
    const { card, message } = await at(one, botId).card();
    await to("two");
    await all.get(one.bots.writer(botId))!.bots.handle({
      botId,
      text: "What is there?",
      type: "bot.send",
      uploads: [],
    });
    for (let tries = 0; !ranOn.length && tries < 400; tries += 1)
      await new Promise((wait) => setTimeout(wait, 5));
    assert.deepEqual(ranOn, ["two: ls"]);
    const { bots } = all.get(one.bots.writer(botId))!;
    await bots.handle({ botId, runsOn: null, type: "bot.update" });
    await bots.handle({
      botId,
      cardId: card.id,
      choice: "once",
      messageId: message.id,
      type: "card.decide",
    });
    free();
    await rested(one, botId, 3);
    assert.deepEqual(ranOn, ["two: ls", "one: rm -r March"]);
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("a message a call sends waits until the rest of the call may run, and one sent at once follows the user's rules", async () => {
  const dir = await folder();
  const ran: unknown[] = [];
  const sent: unknown[] = [];
  const asked: string[] = [];
  const mail = {
    arguments: {
      body: "Canceled.",
      recipient_email: "ann@acme.com",
      subject: "Friday",
    },
    tool_slug: "GMAIL_SEND_EMAIL",
  };
  const event = {
    arguments: { event_id: "friday" },
    tool_slug: "GOOGLECALENDAR_DELETE_EVENT",
  };
  const call = (...tools: object[]): Said => ({
    input: { tools },
    tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
  });
  const said: Said[] = [
    call(mail, event),
    says({ ...asks, action: "Delete Friday's event" }),
  ];
  const one = await started(
    server({
      asked,
      dir,
      plugins: {
        ...noPlugins,
        forBots: async () => ({
          about: "",
          tools: {
            COMPOSIO_MULTI_EXECUTE_TOOL: {
              execute: async (input: { tools: unknown[] }) => {
                ran.push(input.tools);
                return {
                  data: { results: [{ response: "gone" }] },
                  successful: true,
                };
              },
              inputSchema: z.object({ tools: z.array(z.any()) }),
            },
          },
        }),
        ready: () => true,
        run: async (tool) => {
          sent.push(tool);
          return {};
        },
      },
      says: said,
    }),
  );
  const cards = async () =>
    (await one.bots.handle({ botId, type: "bot.get" }))!.messages
      .flatMap(({ cards }) => cards ?? [])
      .map(({ kind, state }) => [kind, state]);
  const { id: botId } = await one.bots.handle(bot("Ada"));
  const { decide, say } = at(one, botId);
  try {
    await say("Cancel Friday and tell Ann");
    await rested(one, botId, 1);
    // The card is about the event alone; nothing was written yet.
    assert.deepEqual(await cards(), [["approval", "waiting"]]);
    assert.ok(!asked[1]!.includes("ann@acme.com"));
    said.push("Canceled; the mail waits for you.");
    await decide("once");
    await rested(one, botId, 3);
    assert.deepEqual(ran, [[event]]);
    assert.deepEqual(await cards(), [
      ["approval", "done"],
      ["outgoing", "waiting"],
    ]);
    // It heard of both at once.
    assert.ok(asked.at(-1)!.includes("gone"));
    assert.ok(asked.at(-1)!.includes("It waits in this conversation"));

    await one.bots.handle({
      botId,
      feature: "drafts",
      input: { off: true },
      name: "setOff",
      type: "feature",
    });
    said.push(call(mail), says({ verdict: "allow" }), "Sent.");
    await say("Tell Ann it is canceled");
    await rested(one, botId, 4);
    assert.deepEqual(sent, ["GMAIL_SEND_EMAIL"]);
    said.push(call(mail), says({ ...asks, rule: 1 }), "It waits for you.");
    await ask(one, "saveRule", { ask: true, text: "Email to Ann" });
    await say("Tell Ann again");
    await rested(one, botId, 6);
    assert.deepEqual(sent, ["GMAIL_SEND_EMAIL"]);
    assert.deepEqual((await cards()).at(-1), ["outgoing", "waiting"]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a run that waited still answers the group or the routine it began for", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const asked: string[] = [];
  const said: Said[] = [run("rm -r March"), says(asks)];
  const one = await started(server({ asked, dir, says: said, shell }));
  const { id: botId } = await one.bots.handle(bot("Ada"));
  const { id: other } = await one.bots.handle(bot("Bo"));
  const { decide, say } = at(one, botId);
  const group = (name: string, input: unknown) =>
    one.bots.handle({ feature: "groups", input, name, type: "feature" });
  try {
    const { id: groupId } = (await group("create", {
      members: [botId, other],
    })) as { id: string };
    await group("send", { groupId, text: "@Ada tidy March", uploads: [] });
    await rested(one, botId, 1);
    // The review had what the user wrote there.
    assert.ok(asked[1]!.includes("the user wrote to you"));
    said.push("Tidied.");
    await decide("once");
    const { messages } = await rested(one, botId, 1);
    assert.deepEqual(commands, ["rm -r March"]);
    assert.equal(messages.length, 1);
    const talk = (await group("get", { groupId })) as {
      messages: { text: string }[];
    };
    assert.deepEqual(
      talk.messages.map(({ text }) => text),
      ["@Ada tidy March", "Tidied."],
    );

    said.push(
      {
        input: {
          instructions: "Delete April.",
          title: "Tidy",
          triggers: [{ days: ["monday"], kind: "weekly", time: "09:00" }],
        },
        tool: "set_routine",
      },
      says({ verdict: "allow" }),
      "Set.",
    );
    await say("Tidy every day");
    const { routines } = await rested(one, botId, 2);
    said.push(run("rm -r April"), says(asks));
    const { id: routineId } = routines[0]!;
    await one.bots.handle({
      botId,
      feature: "triggers",
      input: { routineId },
      name: "test",
      type: "feature",
    });
    const waits = await rested(one, botId, 3);
    assert.equal(waits.runs![routineId]!.length, 1);
    assert.equal(waits.runs![routineId]![0]!.endedAt, undefined);
    said.push("Deleted.");
    await decide("once");
    const after = await rested(one, botId, 4);
    assert.ok(after.runs![routineId]![0]!.endedAt);
    assert.deepEqual(commands, ["rm -r March", "rm -r April"]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a computer's own setting comes before the review, and stands without it", async () => {
  const dir = await folder();
  const { commands, shell } = ran();
  const said: Said[] = [run("ls")];
  const one = await started(server({ dir, says: said, shell }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const { card, decide, say } = at(one, botId);
    // Plainly harmless, it runs with no review.
    await say("What is there?");
    await rested(one, botId, 1);
    assert.deepEqual(commands, ["ls"]);

    await ask(one, "setReview", { on: false });
    await ask(one, "setComputer", { id: "one", may: "ask", name: "one" });
    said.push(run("ls"));
    await say("And now?");
    await rested(one, botId, 2);
    assert.deepEqual((await card()).card.data.computer, {
      id: "one",
      name: "one",
    });
    said.push("No.", run("ls"), "None.");
    await decide("never");
    await rested(one, botId, 3);
    await say("Again");
    await rested(one, botId, 4);
    assert.deepEqual(commands, ["ls"]);
    // Nor with secrets from the vault.
    await one.bots.handle({
      feature: "vault",
      input: { description: "", name: "TOKEN", value: "t0ken" },
      name: "saveSecret",
      type: "feature",
    });
    said.push(
      {
        input: { command: "ls", secrets: ["TOKEN"] },
        tool: "shell_with_secrets",
      },
      "None.",
    );
    await say("With the token");
    await rested(one, botId, 5);
    assert.deepEqual(commands, ["ls"]);

    // Nor as a routine's check, which runs with no review.
    said.push({
      input: {
        instructions: "Say what changed.",
        title: "Rows",
        triggers: [
          {
            kind: "watch",
            spec: {
              source: { command: "rows", kind: "command" },
              what: "changed rows",
            },
          },
        ],
      },
      tool: "set_routine",
    });
    await say("Watch the rows");
    const { routines } = await rested(one, botId, 6);
    assert.deepEqual(routines, []);
    assert.deepEqual(commands, ["ls"]);

    // Chosen by its name alone, as by a card of a bot on another server, it
    // is the same computer.
    await ask(one, "setComputer", {
      id: "name:ONE",
      may: "always",
      name: "ONE",
    });
    said.push(run("rm -r March"));
    await say("Delete March");
    await rested(one, botId, 7);
    assert.deepEqual(commands, ["ls", "rm -r March"]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("rules made on two servers apart come together, and one deleted stays so", async () => {
  const dirs = [await folder(), await folder()];
  let linked = true;
  const all = new Map<string, Server>();
  for (const [index, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[index]!,
        hostId,
        others: () =>
          new Map(linked ? [...all].filter(([id]) => id !== hostId) : []),
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const texts = async (on: Server) =>
    ((await ask(on, "settings", null)) as ApprovalSettings).rules
      .map(({ text }) => text)
      .toSorted();
  try {
    await started(one);
    await started(two);
    await ask(one, "saveRule", { ask: true, id: "a", text: "Send email" });
    assert.deepEqual(await texts(two), ["Send email"]);
    linked = false;
    await ask(one, "deleteRule", { id: "a" });
    await ask(two, "saveRule", { ask: false, id: "b", text: "Run tests" });
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    for (let tries = 0; tries < 400; tries += 1) {
      const both = [await texts(one), await texts(two)];
      if (both.every((each) => each.join() === "Run tests")) break;
      await new Promise((wait) => setTimeout(wait, 5));
    }
    assert.deepEqual(await texts(one), ["Run tests"]);
    assert.deepEqual(await texts(two), ["Run tests"]);
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("screen choices apply per computer without auto-review, separately from commands", async () => {
  const dir = await folder();
  const screens: (string | null)[] = [];
  let remoteId = "other";
  const { commands, shell } = ran();
  const look = (computer?: string) => ({
    tool: "computer",
    input: {
      code: "await computer.screenshot()",
      ...(computer && { computer }),
    },
  });
  const said: Said[] = [
    look(),
    look("other"),
    run("ls"),
    { tool: "shell", input: { command: "blocked", computer: "Mac (a)" } },
  ];
  const one = await started(
    server({
      dir,
      says: said,
      shell,
      computer: {
        screen: () => "ready",
        others: () => ["other", "Mac (a)"],
        target: (name) => (name === "Mac (a)" ? "a" : remoteId),
        repls: () =>
          ({
            run: async (name: string | null) => {
              screens.push(name);
              return {
                content: [{ type: "text", text: "seen" }],
                isError: false,
              };
            },
            close: () => {},
          }) as unknown as import("../computer").Repls,
      },
    }),
  );
  try {
    const { id } = await one.bots.handle(bot("Ada"));
    const { say, card, decide } = at(one, id);
    await ask(one, "setReview", { on: false });
    await ask(one, "setScreen", { id: "one", name: "one", may: "never" });
    await ask(one, "setComputer", {
      id: "name:Mac",
      name: "Mac",
      may: "never",
    });
    await say("Check both screens and list files");
    await rested(one, id, 1);
    assert.deepEqual(screens, ["other"]);
    assert.deepEqual(commands, ["ls"]);
    await ask(one, "setScreen", {
      id: "desktop:other",
      name: "before the rename",
      may: "ask",
    });
    said.push(look("other"));
    await say("Check again");
    await rested(one, id, 2);
    assert.equal((await card()).card.data.action, "Use the screen of other");
    assert.deepEqual(screens, ["other"]);
    said.push("Done");
    await decide("once");
    await rested(one, id, 3);
    assert.deepEqual(screens, ["other", "other"]);

    said.push(look("other"));
    await say("Once more");
    await rested(one, id, 4);
    assert.equal((await card()).card.state, "waiting");
    await ask(one, "setScreen", {
      id: "desktop:other",
      name: "other",
      may: "never",
    });
    said.push("Stopped");
    await decide("once");
    await rested(one, id, 5);
    assert.deepEqual(screens, ["other", "other"]);

    await ask(one, "setScreen", {
      id: "desktop:other",
      name: "other",
      may: "ask",
    });
    said.push(look("other"));
    await say("Check this screen");
    await rested(one, id, 6);
    assert.equal((await card()).card.state, "waiting");
    remoteId = "replacement";
    said.push("The device changed");
    await decide("once");
    await rested(one, id, 7);
    assert.deepEqual(screens, ["other", "other"]);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
