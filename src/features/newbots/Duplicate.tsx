import { cardHold } from "@wrkrsh/multibots-runtime";
import type { NewbotsCommands } from "../../shared/features/newbots";
import { call, featureClient, messageOf } from "../data";
import type { BotMenuProps } from "../feature";
import { toastAction, toastError } from "../shell/Toasts";
import { MenuItem } from "../ui/menu";

const newbots = featureClient<NewbotsCommands>("newbots");
const fail = (error: unknown) => toastError(messageOf(error));

// A copy of the bot, opened once it is made, whose routines wait for the user
// to turn them on.
export const Duplicate = ({ bot, hosts, onSelect }: BotMenuProps) => {
  const duplicate = async () => {
    const { bot: copy, paused } = await newbots.call("duplicate", null, bot.id);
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
      hold={cardHold("newbots", bot, hosts)}
      onClick={() => void duplicate().catch(fail)}
    >
      Duplicate
    </MenuItem>
  );
};
