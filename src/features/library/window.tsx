import { lazy } from "react";

import type { WindowFeature } from "../feature";
import { features } from "../features";
import { Files } from "./FileCard";
import { LinkCard } from "./LinkCard";
import { ResultCard } from "./ResultCard";
import { carries } from "./send";

// The library and results (src/runtime/features/library.ts): what a bot made
// and sent, in its details, and its files, links and tool results as cards in
// the conversation that open them.
export const libraryWindow: WindowFeature = {
  cards: { result: ResultCard },
  details: [{ Section: lazy(() => import("./Library")), tab: "library" }],
  files: {
    Files,
    // Every file no other feature draws.
    takes: (file) =>
      !features.some(
        ({ files, name }) => name !== "library" && files?.takes(file),
      ),
  },
  link: LinkCard,
  name: "library",
  carries,
};
