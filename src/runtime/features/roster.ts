import {
  emptyRoster,
  mergeRosters,
  type Roster,
  type RosterCommands,
} from "../../shared/features/roster";
import { defineFeature } from "../features";

const file = "roster.json";

// The sidebar's sections and the bots hidden from it, which every server
// keeps. A hidden bot works as any other does.
export const roster = defineFeature<RosterCommands>({
  commands: {
    change: async (change, { host }) => {
      await host.shared.update<Roster>(file, emptyRoster, (kept) =>
        mergeRosters(kept, change),
      );
      return null;
    },
    get: (_input, { host }) => host.shared.read(file, emptyRoster),
  },
  merge: (_file, older, newer) =>
    mergeRosters(newer as Roster, older as Roster),
  name: "roster",
});
