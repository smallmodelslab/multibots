import type { Bot } from "@wrkrsh/multibots-runtime";
import { cardHold } from "@wrkrsh/multibots-runtime";

import type { PagesCommands } from "../../shared/features/pages";
import { showBeside, useBeside } from "../beside";
import type { Pending } from "../bots/comments";
import { featureClient, messageOf, useAppState } from "../data";
import { toastError } from "../shell/Toasts";

export const pages = featureClient<PagesCommands>("pages");

// Why nothing can be done to a bot's pages now; null when it can.
export const useHold = (bot: Bot) =>
  cardHold("pages", bot, useAppState()?.hosts ?? []);

// A bot's pages, newest first; undefined until they are known.
export const usePages = (bot: Bot) => pages.use("list", null, bot.id);

export const openPage = (bot: Bot, page: string) =>
  showBeside(bot.id, { feature: "pages", input: page });

// Whether a page is the one beside its bot's conversation.
export const useIsOpen = (bot: Bot, page: string) => {
  const beside = useBeside(bot.id);
  return beside?.feature === "pages" && beside.input === page;
};

export const failed = (error: unknown) => {
  toastError(messageOf(error));
};

// A comment on a page, by the page and the part it is on, so that commenting
// on a part again changes what was said of it.
export const commentKey = (page: string, path = "", words = "") =>
  ["pages", page, path, words].join("\n");
export const isOn = (page: string, { key }: Pending) =>
  key.startsWith(`pages\n${page}\n`);
export const partOf = ({ key }: Pending) => key.split("\n")[2]!;
