import { tool, type ToolSet } from "ai";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

import {
  hasSkill,
  type Skill,
  type SkillChoices,
  type SkillsCommands,
} from "../../shared/features/skills";
import { defineFeature, type FeatureHost } from "../features";

// Skills: how to do a task, saved by a bot from chat, or brought over with one
// from Grok Bot, and shared by all the user's bots. Each is a Markdown file in
// the folder the bots share, its name and description ahead of what it says.
// A bot is told those of each skill it has as a run begins, and reads the
// rest when it uses one. What the user turned on or off for a bot is in the
// bot's own `skills.json`; a skill brought over with a bot is off for others
// until then.

const file = /^---\r?\n([\s\S]*?)\r?\n---\r?\n\s*([\s\S]*)$/;

// A value ahead of a skill, quoted or, in a file written by hand, not.
const valueOf = (written: string) => {
  try {
    return String(JSON.parse(written));
  } catch {
    return written;
  }
};

const parse = (id: string, text: string) => {
  const [, head = "", says = text] = file.exec(text) ?? [];
  const values = new Map(
    head.split(/\r?\n/).map((line) => {
      const colon = line.indexOf(":");
      return [
        line.slice(0, colon).trim(),
        valueOf(line.slice(colon + 1).trim()),
      ];
    }),
  );
  const skill: Skill = {
    description: values.get("description") ?? "",
    id,
    name: values.get("name") || id,
    on: values.get("on") !== "false",
  };
  return { says, skill };
};

const written = ({ description, name, on }: Omit<Skill, "id">, says: string) =>
  `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n${on ? "" : "on: false\n"}---\n\n${says.trim()}\n`;

const pathOf = (host: FeatureHost, id: string) =>
  join(host.shared.folder, `${id}.md`);

// The skills as last read from each server's folder, with the files they were
// read from, so a run reads only those that changed.
type Read = { mtimeMs: number; size: number; skill: Skill };
const lastRead = new Map<string, Map<string, Read>>();

const absent = (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return null;
};

const library = async (host: FeatureHost): Promise<Skill[]> => {
  const { disk, shared } = host;
  const before = lastRead.get(shared.folder);
  const now = new Map<string, Read>();
  const entries = await disk.entries(shared.folder).catch(absent);
  await Promise.all(
    (entries ?? []).map(async (entry) => {
      if (!entry.isFile() || !entry.name.endsWith(".md")) return;
      const id = entry.name.slice(0, -".md".length);
      const path = pathOf(host, id);
      // One deleted meanwhile is left out.
      const info = await disk.lstat(path).catch(absent);
      if (!info) return;
      const { mtimeMs, size } = info;
      const read = before?.get(id);
      if (read?.mtimeMs === mtimeMs && read.size === size) {
        now.set(id, read);
        return;
      }
      const text = await disk.readFile(path).catch(absent);
      if (text)
        now.set(id, { mtimeMs, size, skill: parse(id, text.toString()).skill });
    }),
  );
  lastRead.set(shared.folder, now);
  return [...now.values()]
    .map(({ skill }) => skill)
    .sort((a, b) => a.name.localeCompare(b.name));
};

const says = async (host: FeatureHost, { id }: Skill) =>
  parse(id, (await host.disk.readFile(pathOf(host, id))).toString()).says;

const choicesOf = (host: FeatureHost, botId: string) =>
  host.bot(botId).read<SkillChoices>("skills.json", {});

const choose = (host: FeatureHost, botId: string, choices: SkillChoices) =>
  host.bot(botId).update<SkillChoices>("skills.json", {}, (before) => ({
    ...before,
    ...choices,
  }));

// A name as the user may say it, whatever its case and spaces.
const plain = (name: string) =>
  name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// The skill a bot means by a name: one it has, as it is named or, for one
// named for its bot as it was brought over, as it was before; else one that
// is off for it.
const meant = (skills: Skill[], choices: SkillChoices, name: string) => {
  const has = skills.filter((skill) => hasSkill(skill, choices));
  const named = (skill: Skill) => plain(skill.name) === plain(name);
  return (
    has.find(named) ??
    has.find((skill) => plain(skill.name).startsWith(`${plain(name)} (`)) ??
    skills.find(named)
  );
};

const off = ({ name }: Skill) =>
  `“${name}” is off for you. The user turns it on under Skills in your details.`;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// One skill is saved at a time, so the next of its name finds it.
let saving: Promise<unknown> = Promise.resolve();
const inTurn = <T>(save: () => Promise<T>) => {
  const saved = saving.then(save);
  saving = saved.catch(() => {});
  return saved;
};

// Saves a skill, over one given its id, or as a new one, in a file named for
// it that no skill had before, so a choice made for one deleted is never its.
const save = async (
  host: FeatureHost,
  { id: kept, ...skill }: Omit<Skill, "id"> & { id?: string },
  text: string,
): Promise<Skill> => {
  const slug = [...plain(skill.name).replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")]
    .slice(0, 50)
    .join("")
    .replace(/^-|-$/g, "");
  const id = kept ?? `${slug || "skill"}-${randomUUID().slice(0, 8)}`;
  const { disk, shared } = host;
  await disk.mkdir(shared.folder, { recursive: true });
  const ready = join(shared.folder, `.${randomUUID()}.tmp`);
  try {
    await disk.writeFile(ready, written(skill, text));
    await disk.rename(ready, pathOf(host, id));
  } finally {
    await disk.rm(ready, { force: true });
  }
  return { ...skill, id };
};

export const skills = defineFeature<SkillsCommands>({
  commands: {
    choices: (_input, { botId, host }) => choicesOf(host, botId!),
    delete: async ({ id }, { host }) => {
      const skill = (await library(host)).find((each) => each.id === id);
      if (skill) {
        await host.disk.rm(pathOf(host, id), { force: true });
        await host.shared.scan();
      }
      return null;
    },
    library: (_input, { host }) => library(host),
    read: async ({ id }, { host }) => {
      const skill = (await library(host)).find((each) => each.id === id);
      return skill ? says(host, skill) : null;
    },
    turn: async ({ id, on }, { botId, host }) => {
      await choose(host, botId!, { [id]: on });
      return null;
    },
  },
  // A copy of a bot has the skills turned on and off as they are for it.
  copied: ["skills.json"],
  // Those the bot has, whichever bot saved them.
  onShare: async ({ botId, host }) => {
    const [all, choices] = await Promise.all([
      library(host),
      choicesOf(host, botId),
    ]);
    return {
      skills: await Promise.all(
        all
          .filter((skill) => hasSkill(skill, choices))
          .map(async (skill) => ({
            content: (await says(host, skill)).trim(),
            description: skill.description,
            name: skill.name,
          })),
      ),
    };
  },
  // Each of the bot's skills, on for it: one the library has already as it
  // is, or else as a new one, named for the bot when another has its name.
  onImport: async ({ profile, skills: brought }, { botId, host }) => {
    if (!brought.length) return;
    const choices = await inTurn(async () => {
      const kept = await library(host);
      const choices: SkillChoices = {};
      for (const { content, description, name } of brought) {
        const text = content.trim() || description;
        const base = oneLine(name);
        let as = base;
        let skill: Skill | undefined;
        for (let n = 1; !skill; n += 1) {
          const there = kept.filter((each) => plain(each.name) === plain(as));
          for (const each of there)
            if ((await says(host, each)).trim() === text) skill = each;
            // Another of its name isn't the one the bot had.
            else choices[each.id] ??= false;
          if (!skill && !there.length) {
            skill = await save(
              host,
              { description: oneLine(description), name: as, on: false },
              text,
            );
            kept.push(skill);
          }
          as = `${base} (${oneLine(profile.name)}${n > 1 ? ` ${n}` : ""})`;
        }
        choices[skill.id] = true;
      }
      return choices;
    });
    await host.shared.scan();
    await choose(host, botId, choices);
  },
  harmless: { read_skill: true },
  name: "skills",
  quiet: ["choices", "library", "read"],
  prompt: async ({ botId, host }) => {
    const all = await library(host);
    if (!all.length) return "";
    const choices = await choicesOf(host, botId);
    const has = all.filter((skill) => hasSkill(skill, choices));
    return has.length
      ? `Your skills, each how to do a task. Before you do what one is for, or when the user asks for one by name, read it with read_skill and follow it:\n${has.map(({ description, name }) => `- ${name}${description ? `: ${description.slice(0, 300)}` : ""}`).join("\n")}`
      : "";
  },
  looksWith: ["read_skill"],
  tools: async ({ botId, host, working }): Promise<ToolSet> => {
    const save_skill = tool({
      description:
        "Saves how to do a task as a skill, when the user asks you to: you and the user's other bots can then do it again the same way.",
      execute: async ({ description, instructions, name, replace }) => {
        const skill = await inTurn(async () => {
          const choices = await choicesOf(host, botId);
          const there = meant(await library(host), choices, name);
          if (there && !hasSkill(there, choices))
            throw new Error(
              `There is a skill of that name already. ${off(there)} Until then, pick another name.`,
            );
          if (there && !replace)
            throw new Error(
              `There is a skill called “${there.name}” already. To change it, read it, then save it whole with replace; else pick another name.`,
            );
          return save(
            host,
            {
              description: oneLine(description),
              id: there?.id,
              name: there?.name ?? oneLine(name),
              on: there?.on ?? true,
            },
            instructions,
          );
        });
        await host.shared.scan();
        return `Saved “${skill.name}”. The user reads it, turns it on and off for a bot and deletes it under Skills in a bot's details.`;
      },
      inputSchema: z.object({
        description: z
          .string()
          .min(1)
          .describe(
            "One line on what it does and when to use it: all a bot sees of it before reading it",
          ),
        instructions: z
          .string()
          .min(1)
          .describe(
            "All a bot that wasn't here needs, in Markdown: when to use it, the inputs and access it needs, the steps in order with the rules for deciding, how to check the result, what to return, and what needs the user's approval. Never a password or key.",
          ),
        name: z.string().min(1).describe("What the user calls it"),
        replace: z
          .boolean()
          .optional()
          .describe("Saves over the skill of that name"),
      }),
    });
    if (!(await library(host)).length) return { save_skill };
    return {
      read_skill: tool({
        description:
          "Reads one of your skills, to follow it. One the user asks for that you aren't told of may be off for you, which this says.",
        execute: async ({ name }) => {
          const [all, choices] = await Promise.all([
            library(host),
            choicesOf(host, botId),
          ]);
          const skill = meant(all, choices, name);
          if (!skill || !hasSkill(skill, choices)) {
            const has = all
              .filter((each) => hasSkill(each, choices))
              .map((each) => `“${each.name}”`);
            throw new Error(
              `${
                skill ? off(skill) : `There is no skill called “${name}”.`
              } You have ${has.join(", ") || "none"}.`,
            );
          }
          working(`Using ${skill.name}`);
          return says(host, skill);
        },
        inputSchema: z.object({ name: z.string() }),
      }),
      save_skill,
    };
  },
});
