import { lazy } from "react";

import type { WindowFeature } from "../feature";
import { ApprovalCard } from "./ApprovalCard";

// What bots ask the user leave for, and when they ask
// (src/runtime/features/approvals.ts). The card comes with the window: one
// loaded late would first show as a card the window can't answer.
export const approvalsWindow: WindowFeature = {
  name: "approvals",
  cards: { approval: ApprovalCard },
  settings: lazy(() => import("./ApprovalSettings")),
};
