import { useSyncExternalStore } from "react";

// What a feature shows beside a bot's conversation, in place of the bot's
// details: the feature's `beside` panel (./feature.ts), given `input`, such as
// a page's id. One bot has one at a time, there again when the user comes back
// to the bot.
export type Beside = { feature: string; input: string };

const open = new Map<string, Beside>();
const listeners = new Set<() => void>();

export const showBeside = (botId: string, beside: Beside | null) => {
  if (beside) open.set(botId, beside);
  else if (!open.delete(botId)) return;
  for (const listener of listeners) listener();
};

export const useBeside = (botId: string | undefined) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (botId === undefined ? null : (open.get(botId) ?? null)),
  );
