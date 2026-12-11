import type { Accessories, Bot } from "@wrkrsh/multibots-runtime";

// The bot a card suggests: what it is called, how it looks, and its job,
// which is what it is told to do once the user adds it.
export type SuggestedBot = {
  name: string;
  hue: number;
  accessories: Accessories;
  job: string;
};

export type NewbotsCommands = {
  // A copy of a bot: its profile, look, instructions and routines, not its
  // conversation or files. Its routines are paused, as the bot copied still
  // runs them: `paused` are those that were on.
  duplicate: { input: null; result: { bot: Bot; paused: string[] } };
};
