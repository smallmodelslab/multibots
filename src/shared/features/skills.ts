// The skills all the user's bots share: how to do a task, saved by a bot to
// be read again when it is next done.
export type Skill = {
  id: string;
  name: string;
  // One line on what it is for.
  description: string;
  // Whether a bot the user never turned it on or off for has it.
  on: boolean;
};

// The skills the user turned on or off for a bot, by id.
export type SkillChoices = { [id: string]: boolean };

export const hasSkill = ({ id, on }: Skill, choices: SkillChoices) =>
  choices[id] ?? on;

export type SkillsCommands = {
  // Every skill, by name.
  library: { input: null; result: Skill[] };
  // What a skill says, as Markdown; null for one deleted.
  read: { input: { id: string }; result: string | null };
  // For every bot.
  delete: { input: { id: string }; result: null };
  // About a bot.
  choices: { input: null; result: SkillChoices };
  turn: { input: { id: string; on: boolean }; result: null };
};
