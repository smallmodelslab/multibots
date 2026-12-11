import { cardHold } from "@wrkrsh/multibots-runtime";
import type { NewbotsCommands } from "../../shared/features/newbots";
import { botsKey, call, featureClient, messageOf, refresh } from "../data";
import type { BotMenuProps } from "../feature";
import { toastAction, toastError, toastWorking } from "../shell/Toasts";
import { MenuItem } from "../ui/menu";

const newbots = featureClient<NewbotsCommands>("newbots");
const fail = (error: unknown) => toastError(messageOf(error));

// The bots being copied, each once at a time: one takes as long as the slowest
// server online does to have it.
const copying = new Set<string>();

// A copy of the bot, opened once the list has it, whose routines wait for the user
// to turn them on.
export const Duplicate = ({ bot, hosts, onSelect }: BotMenuProps) => {
  const duplicate = async () => {
    copying.add(bot.id);
    let said: (() => void) | undefined;
    const slow = setTimeout(() => {
      said = toastWorking(`Duplicating ${bot.name}`);
    }, 300);
    const { bot: copy, paused } = await newbots
      .call("duplicate", null, bot.id)
      .finally(() => {
        copying.delete(bot.id);
        clearTimeout(slow);
        said?.();
      });
    await refresh(botsKey);
    onSelect(copy);
    if (!paused.length) return;
    toastAction(
      `${copy.name}'s routines are off, so they don't run twice.`,
      "Turn on",
      () => {
        for (const routineId of paused)
          call({
            botId: copy.id,
            enabled: true,
            routineId,
            type: "routine.enable",
          }).catch(fail);
      },
    );
  };
  return (
    <MenuItem
      hold={
        cardHold("newbots", bot, hosts) ??
        (copying.has(bot.id) ? `Duplicating ${bot.name}` : null)
      }
      onClick={() => void duplicate().catch(fail)}
    >
      Duplicate
    </MenuItem>
  );
};
