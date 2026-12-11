import { lazy } from "react";

import type { WindowFeature } from "../feature";

export const draftsWindow: WindowFeature = {
  cards: { outgoing: lazy(() => import("./OutgoingCard")) },
  name: "drafts",
};
