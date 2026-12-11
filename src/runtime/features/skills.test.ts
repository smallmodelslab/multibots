import type { GrokRecipe } from "@wrkrsh/multibots-runtime";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";

import type { Skill, SkillsCommands } from "../../shared/features/skills";
import { bot, folder, rested, server, started, type Server } from "../rig";
import { skills } from "./skills";

const ask = async <K extends keyof SkillsCommands>(
  at: Server,
  name: K,
  input: SkillsCommands[K]["input"],
  botId?: string,
) =>
  (await at.bots.handle({
    botId,
    feature: "skills",
    input,
    name,
    type: "feature",
  })) as SkillsCommands[K]["result"];

const said = { instructions: "1. Open the CRM.", name: "Weekly health" };
const save = (more: object = {}) => ({
  input: { description: "Scores\neach account.", ...said, ...more },
  tool: "save_skill",
});
const read = { input: { name: "weekly  HEALTH" }, tool: "read_skill" };

// What the model was told since `from`, a prompt and its tools each time.
const told = (asked: string[], from: number, words: string) =>
  asked.slice(from).some((each) => each.includes(words));

test("a skill a bot saves is every bot's, until it is turned off or deleted, on every server", async () => {
  const dirs = [await folder(), await folder()];
  const all = new Map<string, Server>();
  const asked: string[] = [];
  const says: Parameters<typeof server>[0]["says"] = [];
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        asked,
        dir: dirs[at]!,
        features: [skills],
        hostId,
        others: () => new Map([...all].filter(([id]) => id !== hostId)),
        says,
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  let replies = 0;
  const run = async (botId: string, ...next: NonNullable<typeof says>) => {
    const from = asked.length;
    says.push(...next);
    await one.bots.handle({
      botId,
      text: "Go on",
      type: "bot.send",
      uploads: [],
    });
    await rested(one, botId, (replies += 1));
    return from;
  };
  try {
    await started(one);
    await started(two);
    const ada = await one.bots.handle(bot("Ada"));

    // With none saved, a run says nothing of them but how to save one.
    let from = await run(ada.id, save());
    assert.ok(told(asked, from, "save_skill"));
    assert.ok(!asked[from]!.includes("read_skill"));
    const [skill] = await ask(two, "library", null);
    assert.match(skill!.id, /^weekly-health-/);
    assert.deepEqual(skill, {
      description: "Scores each account.",
      id: skill!.id,
      name: "Weekly health",
      on: true,
    } satisfies Skill);
    assert.equal(
      await ask(two, "read", { id: skill.id }),
      `${said.instructions}\n`,
    );

    // Another bot is told its name and line, and reads it by name.
    const bob = await one.bots.handle(bot("Bob"));
    replies = 0;
    from = await run(bob.id, read);
    assert.ok(asked[from]!.includes("- Weekly health: Scores each account."));
    assert.ok(!asked[from]!.includes(said.instructions));
    assert.ok(told(asked, from, said.instructions));

    // Off for it, it isn't told of it, and can't read it.
    await ask(one, "turn", { id: skill.id, on: false }, bob.id);
    assert.deepEqual(await ask(two, "choices", null, bob.id), {
      [skill.id]: false,
    });
    from = await run(bob.id, read);
    assert.ok(!asked[from]!.includes("- Weekly health"));
    assert.ok(told(asked, from, "“Weekly health” is off for you."));

    // Nor can it save over it, until it is on again and it says to replace it.
    from = await run(bob.id, save({ instructions: "New", replace: true }));
    assert.ok(told(asked, from, "Until then, pick another name."));
    await ask(one, "turn", { id: skill.id, on: true }, bob.id);
    from = await run(bob.id, save({ instructions: "New" }));
    assert.ok(told(asked, from, "already. To change it"));
    await run(bob.id, save({ instructions: "New", replace: true }));
    assert.equal(await ask(two, "read", { id: skill.id }), "New\n");

    // Deleted from any server, it is gone from each.
    await ask(two, "delete", { id: skill.id });
    assert.deepEqual(await ask(one, "library", null), []);
    assert.equal(await ask(one, "read", { id: skill.id }), null);
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("a Grok Bot's skills join the library, on for the bot they came with", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Parameters<typeof server>[0]["says"] = [];
  const one = await started(server({ asked, dir, features: [skills], says }));
  const recipe = (name: string, content: string): GrokRecipe => ({
    gettingStarted: { skill: "Triage" },
    memory: [],
    plugins: [],
    profile: { description: "Sorts mail.", name },
    routines: [],
    skills: [
      { content, description: "Sorts the inbox.", name: "Triage" },
      { content: "", description: "Says hello.", name: "Greet" },
    ],
  });
  const bring = (name: string, content: string) =>
    one.bots.handle({
      hue: 1,
      recipe: recipe(name, content),
      type: "bot.import",
    });
  try {
    const ada = await bring("Ada", "Newest first.");
    await rested(one, ada.id, 1);
    assert.ok(asked[0]!.includes("- Triage: Sorts the inbox."));
    assert.ok(asked[0]!.includes("Then start with your skill"));

    // The same skill is the library's one; another of its name is named for
    // its bot, which means it by the name it had.
    const cal = await bring("Cal", "Newest first.");
    await rested(one, cal.id, 1);
    const before = asked.length;
    says.push({ input: { name: "Triage" }, tool: "read_skill" });
    const dee = await bring("Dee", "Oldest first.");
    await rested(one, dee.id, 1);
    assert.ok(asked.length > before + 1);
    assert.ok(told(asked, before, "Oldest first."));
    const all = await ask(one, "library", null);
    assert.deepEqual(
      all.map(({ name, on }) => [name, on]),
      [
        ["Greet", false],
        ["Triage", false],
        ["Triage (Dee)", false],
      ],
    );
    const [greet, triage, dees] = all.map(({ id }) => id) as [
      string,
      string,
      string,
    ];
    assert.equal(await ask(one, "read", { id: greet }), "Says hello.\n");
    assert.deepEqual(await ask(one, "choices", null, cal.id), {
      [greet]: true,
      [triage]: true,
    });
    assert.deepEqual(await ask(one, "choices", null, dee.id), {
      [dees]: true,
      [greet]: true,
      [triage]: false,
    });
    const own = await one.bots.handle({ botId: dee.id, type: "bot.get" });
    assert.deepEqual(own!.files, []);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
