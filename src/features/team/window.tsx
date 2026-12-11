import { lazy } from "react";

import type { WindowFeature } from "../feature";
import { Share } from "./Share";
import { teamsHold, useTeams } from "./teams";

// Team bots in the window: listed with the user's own, made and joined from
// the New menu, and shared, changed and taught by their owner.
export const teamWindow: WindowFeature = {
  bots: {
    Corner: Share,
    Details: lazy(() =>
      import("./TeamDetails").then((each) => ({ default: each.TeamDetails })),
    ),
    use: useTeams,
    voice: "A team bot has no voice chats",
  },
  dialogs: [
    {
      Dialog: lazy(() =>
        import("./NewTeamBot").then((each) => ({ default: each.NewTeamBot })),
      ),
      hold: teamsHold,
      label: "New team bot",
    },
    {
      Dialog: lazy(() =>
        import("./JoinTeamBot").then((each) => ({
          default: each.JoinTeamBot,
        })),
      ),
      hold: teamsHold,
      label: "Join a team bot",
    },
  ],
  name: "team",
};
