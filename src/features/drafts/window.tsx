import { lazy } from "react";

import type { WindowFeature } from "../feature";

export const draftsWindow: WindowFeature = {
  cards: {
    copyDraft: lazy(() => import("./CopyDraftCard")),
    outgoing: lazy(() => import("./OutgoingCard")),
  },
  name: "drafts",
};
