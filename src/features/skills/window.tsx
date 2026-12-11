import { lazy } from "react";

import type { WindowFeature } from "../feature";

export const skillsWindow: WindowFeature = {
  details: [{ Section: lazy(() => import("./SkillsSection")), tab: "details" }],
  name: "skills",
};
