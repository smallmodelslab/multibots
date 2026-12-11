import { useSyncExternalStore } from "react";

import type { Comment } from "@wrkrsh/multibots-runtime";

// What the user has said of parts of what a bot's features show, such as a
// chart of a page, going out with their next message to it, which collects
// over the composer until then. Kept for the window's session, as what they
// wrote is.
export type Pending = Comment & { key: string };

const keyOf = (botId: string) => `openbots.comments.${botId}`;
const none: Pending[] = [];
const kept = new Map<string, Pending[]>();
const listeners = new Set<() => void>();

const read = (botId: string) => {
  let comments = kept.get(botId);
  if (!comments) {
    const saved = sessionStorage.getItem(keyOf(botId));
    comments = saved ? (JSON.parse(saved) as Pending[]) : none;
    kept.set(botId, comments);
  }
  return comments;
};

export const changeComments = (
  botId: string,
  change: (comments: Pending[]) => Pending[],
) => {
  const next = change(read(botId));
  kept.set(botId, next);
  if (next.length) sessionStorage.setItem(keyOf(botId), JSON.stringify(next));
  else sessionStorage.removeItem(keyOf(botId));
  for (const listener of listeners) listener();
};

export const useComments = (botId: string) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => read(botId),
  );
