import type { WindowFeature } from "../feature";
import { Duplicate } from "./Duplicate";
import { NewBotCard } from "./NewBotCard";

export const newbotsWindow: WindowFeature = {
  cards: { newBot: NewBotCard },
  menu: Duplicate,
  name: "newbots",
};
