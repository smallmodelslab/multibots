import { lazy } from "react";

import type { WindowFeature } from "../feature";

export const triggersWindow: WindowFeature = {
  details: [{ Section: lazy(() => import("./Routines")), tab: "details" }],
  name: "triggers",
};
