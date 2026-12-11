import type { WindowFeature } from "../feature";
import { TakeoverCard } from "./TakeoverCard";
import { TakeoverOverlay } from "./TakeoverOverlay";
import { TakeoverScreen } from "./TakeoverScreen";

export const takeoverWindow: WindowFeature = {
  cards: { takeover: TakeoverCard },
  name: "takeover",
  Always: TakeoverOverlay,
  screen: TakeoverScreen,
};
