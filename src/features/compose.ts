import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { Message } from "@wrkrsh/multibots-runtime";

// What the user has written to each bot and not yet sent, and the message it
// replies to or edits, kept for the window's session so that leaving the
// conversation or reloading into an update keeps them. What they wrote shows
// wherever the conversation is open: words may come to it after it was left.
const keep = (key: string, value: string) =>
  value ? sessionStorage.setItem(key, value) : sessionStorage.removeItem(key);
const listeners = new Set<() => void>();

export const writtenTo = (botId: string) =>
  sessionStorage.getItem(`openbots.draft.${botId}`) ?? "";
export const keepWritten = (botId: string, text: string) => {
  keep(`openbots.draft.${botId}`, text);
  for (const listener of listeners) listener();
};
export const useWritten = (botId: string) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => writtenTo(botId),
  );

export type Draft = { mode: "reply" | "edit"; message: Message } | null;
export const replyingTo = (botId: string) =>
  JSON.parse(
    sessionStorage.getItem(`openbots.replying.${botId}`) ?? "null",
  ) as Draft;
export const keepReplying = (botId: string, draft: Draft) =>
  keep(`openbots.replying.${botId}`, draft ? JSON.stringify(draft) : "");

// What a part of the window has the user go on writing to a bot, in the
// composer of its open conversation.
const open = new Map<string, (text: string) => void>();

export const compose = (botId: string, text: string) => open.get(botId)?.(text);

// Puts a message in a bot's composer, its conversation open or not; false,
// leaving what is there, when the user is writing something else in it.
export const writeTo = (botId: string, text: string) => {
  if (writtenTo(botId) === text) return true;
  if (writtenTo(botId).trim() || replyingTo(botId)?.mode === "edit")
    return false;
  if (open.has(botId)) compose(botId, text);
  else keepWritten(botId, text);
  return true;
};

// Hears what is to be written to a bot, for its composer.
export const useComposed = (botId: string, write: (text: string) => void) => {
  const hear = useEffectEvent(write);
  useEffect(() => {
    const heard = (text: string) => hear(text);
    open.set(botId, heard);
    return () => {
      if (open.get(botId) === heard) open.delete(botId);
    };
  }, [botId]);
};
