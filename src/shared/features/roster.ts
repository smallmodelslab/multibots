// How the user organises their bots: in sections of the sidebar, or hidden
// from it. All of their computers and servers keep the same.

export type Section = {
  name: string;
  createdAt: number;
  // When it last changed.
  at: number;
  // Removed: kept so a computer that was away doesn't bring it back.
  gone?: true;
};

export type Roster = {
  // By its id.
  sections: { [id: string]: Section };
  // The section each bot was last moved to, null for none, by the bot's id.
  moved: { [botId: string]: { section: string | null; at: number } };
  // Whether each was last hidden or shown, by the bot's id.
  hidden: { [botId: string]: { hidden: boolean; at: number } };
};

export type RosterCommands = {
  get: { input: null; result: Roster };
  // What changed, each as it is now.
  change: { input: Partial<Roster>; result: null };
};

export const emptyRoster: Roster = { hidden: {}, moved: {}, sections: {} };

const newest = <T extends { at: number }>(
  a: { [id: string]: T } = {},
  b: { [id: string]: T } = {},
) => {
  const both = { ...a };
  for (const [id, entry] of Object.entries(b))
    if (!both[id] || entry.at > both[id].at) both[id] = entry;
  return both;
};

// Two rosters as one: of each section and bot, what changed last.
export const mergeRosters = (
  a: Partial<Roster>,
  b: Partial<Roster>,
): Roster => ({
  hidden: newest(a.hidden, b.hidden),
  moved: newest(a.moved, b.moved),
  sections: newest(a.sections, b.sections),
});
