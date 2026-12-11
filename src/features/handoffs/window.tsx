import { useMemo } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { previewOf } from "../../shared/preview";
import { BotAvatar } from "../bots/BotAvatar";
import { useBots } from "../data";
import type { WindowFeature } from "../feature";

// The user's other bots, which `@` in a bot's composer offers: what one is
// told of another, it hands on.
const useOthers = ({ id }: Bot) => {
  const bots = useBots();
  return useMemo(
    () =>
      (bots ?? [])
        .filter((bot) => bot.id !== id)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((bot) => ({
          detail: previewOf(bot.instructions),
          icon: <BotAvatar bot={bot} size={20} />,
          key: bot.id,
          name: bot.name,
        })),
    [bots, id],
  );
};

export const handoffsWindow: WindowFeature = {
  mentions: useOthers,
  name: "handoffs",
};
