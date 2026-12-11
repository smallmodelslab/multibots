import { useEffect, useEffectEvent } from "react";

// What a part of the window has the user go on writing to a bot, in the
// composer of its open conversation.
const open = new Map<string, (text: string) => void>();

export const compose = (botId: string, text: string) => open.get(botId)?.(text);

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
