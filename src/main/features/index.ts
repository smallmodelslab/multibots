import type { AppFeature } from "../feature";
import { notifications } from "./notifications";

// What the features do in the app itself, by name in the order of the
// alphabet: one line each, for a file beside this one (README, "Adding a
// feature").
export const features: AppFeature[] = [notifications];
