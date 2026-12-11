import type { Feature } from "../features";
import { approvals } from "./approvals";
import { connectors } from "./connectors";
import { draftsFeature } from "./drafts";
import { email } from "./email";
import { groups } from "./groups";
import { handoffs } from "./handoffs";
import { library } from "./library";
import { media } from "./media";
import { memory } from "./memory";
import { newbots } from "./newbots";
import { notifications } from "./notifications";
import { pages } from "./pages";
import { primary } from "./primary";
import { roster } from "./roster";
import { search } from "./search";
import { skills } from "./skills";
import { takeover } from "./takeover";
import { team } from "./team";
import { templates } from "./templates";
import { triggers } from "./triggers";
import { vault } from "./vault";
import { voice } from "./voice";

// The features every server has, by name in the order of the alphabet: one
// line each, for a file beside this one (README, "Adding a feature").
export const features: Feature[] = [
  approvals,
  connectors,
  draftsFeature,
  email,
  groups,
  handoffs,
  library,
  media,
  memory,
  newbots,
  notifications,
  pages,
  primary,
  roster,
  search,
  skills,
  takeover,
  team,
  templates,
  triggers,
  vault,
  voice,
];
