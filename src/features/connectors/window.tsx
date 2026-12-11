import { lazy } from "react";

import type { WindowFeature } from "../feature";

// The apps the user's bots reach directly (src/shared/features/connectors.ts).
// They are connected on the Plugins page, or from the card a bot shows.
export const connectorsWindow: WindowFeature = {
  cards: {
    connect: lazy(async () => ({
      default: (await import("./ConnectCard")).ConnectCard,
    })),
  },
  name: "connectors",
};
