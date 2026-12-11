import { approvalsWindow } from "./approvals/window";
import { connectorsWindow } from "./connectors/window";
import { draftsWindow } from "./drafts/window";
import { emailWindow } from "./email/window";
import type { WindowFeature } from "./feature";
import { groupsWindow } from "./groups/window";
import { handoffsWindow } from "./handoffs/window";
import { libraryWindow } from "./library/window";
import { mediaWindow } from "./media/window";
import { memoryWindow } from "./memory/window";
import { newbotsWindow } from "./newbots/window";
import { notificationsWindow } from "./notifications/window";
import { pagesWindow } from "./pages/window";
import { primaryWindow } from "./primary/window";
import { rosterWindow } from "./roster/window";
import { searchWindow } from "./search/window";
import { shortcutsWindow } from "./shortcuts/window";
import { skillsWindow } from "./skills/window";
import { takeoverWindow } from "./takeover/window";
import { teamWindow } from "./team/window";
import { templatesWindow } from "./templates/window";
import { triggersWindow } from "./triggers/window";
import { vaultWindow } from "./vault/window";
import { voiceWindow } from "./voice/window";

// The features the window has, by name in the order of the alphabet: one line
// each, for a file of the feature's own (README, "Adding a feature").
export const features: WindowFeature[] = [
  approvalsWindow,
  connectorsWindow,
  draftsWindow,
  emailWindow,
  groupsWindow,
  handoffsWindow,
  libraryWindow,
  mediaWindow,
  memoryWindow,
  newbotsWindow,
  notificationsWindow,
  pagesWindow,
  primaryWindow,
  rosterWindow,
  searchWindow,
  shortcutsWindow,
  skillsWindow,
  takeoverWindow,
  teamWindow,
  templatesWindow,
  triggersWindow,
  vaultWindow,
  voiceWindow,
];
