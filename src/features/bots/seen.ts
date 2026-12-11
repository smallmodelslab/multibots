import { useSyncExternalStore } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import {
  after,
  laterSeen,
  unread,
  type SeenBots,
} from "../../shared/attention";

// How far the user has seen each bot's conversation, kept by this window, so
// a list marks what arrived while they were elsewhere.

const key = "openbots.seen";
let seen: SeenBots = (() => {
  try {
    // Released versions kept the message alone.
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as {
      [botId: string]: SeenBots[string] | string;
    };
    return Object.fromEntries(
      Object.entries(saved).map(([botId, each]) => [
        botId,
        typeof each === "string" ? { at: 0, id: each } : each,
      ]),
    );
  } catch {
    return {};
  }
})();
const listeners = new Set<() => void>();

// Takes what is later than what the window has, as when the user saw a bot
// on another computer.
export const takeSeen = (taken: SeenBots) => {
  const later = Object.entries(taken).filter(([botId, each]) =>
    laterSeen(each, seen[botId]),
  );
  if (!later.length) return;
  seen = { ...seen, ...Object.fromEntries(later) };
  localStorage.setItem(key, JSON.stringify(seen));
  for (const listener of listeners) listener();
};

export const markRead = ({ id, last }: Pick<Bot, "id" | "last">) => {
  if (last && seen[id]?.id !== last.id)
    takeSeen({ [id]: { at: after(seen[id]?.at), id: last.id } });
};
export const markUnread = ({ id }: Pick<Bot, "id">) =>
  takeSeen({ [id]: { at: after(seen[id]?.at), id: null } });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useSeen = () => useSyncExternalStore(subscribe, () => seen);

// Whether a bot said something the user hasn't seen.
export const useUnread = () => {
  const seen = useSeen();
  return (bot: Pick<Bot, "id" | "last">) => unread(bot, seen[bot.id]);
};
