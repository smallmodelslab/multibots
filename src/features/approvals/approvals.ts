import type { ApprovalCommands } from "../../shared/features/approvals";
import { featureClient } from "../data";

export const approvals = featureClient<ApprovalCommands>("approvals");

// Where a rule's row is in Settings (../openSettings.ts).
export const ruleAnchor = (id: string) => `approvals-rule-${id}`;
