import type { Bot } from "@wrkrsh/multibots-runtime";
import { botsKey, call, messageOf, patch } from "../data";
import { toastError } from "../shell/Toasts";

// Pins a bot to the top of the sidebar, or takes it down.
export const pin = (bot: Bot, pinned: boolean) => {
  patch<Bot[]>(botsKey, (list) =>
    list.map((each) =>
      each.id === bot.id
        ? { ...each, pinnedAt: pinned ? Date.now() : null }
        : each,
    ),
  );
  call({ botId: bot.id, pinned, type: "bot.update" }).catch((error: unknown) =>
    toastError(messageOf(error)),
  );
};
