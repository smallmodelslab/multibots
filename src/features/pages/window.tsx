import { lazy } from "react";

import type { WindowFeature } from "../feature";

// A bot's pages (src/runtime/features/pages.ts): a card in its conversation
// and a row in its library open one beside the conversation, where the user
// reads it, comments on its parts, shares it and renames it.
export const pagesWindow: WindowFeature = {
  beside: lazy(() => import("./PagePanel")),
  cards: { page: lazy(() => import("./PageCard")) },
  details: [
    { Section: lazy(() => import("./PageRows")), first: true, tab: "library" },
  ],
  name: "pages",
};
