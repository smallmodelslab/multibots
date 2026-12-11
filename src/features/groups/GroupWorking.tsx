import type { Bot } from "@wrkrsh/multibots-runtime";
import { groupName } from "../../shared/features/groups";
import { useBots } from "../data";
import { groups } from "./groups";

// In a bot's own conversation: the group it is answering.
export default function GroupWorking({
  about,
  bot,
}: {
  about: string;
  bot: Bot;
}) {
  const group = groups.use("list", null)?.find(({ id }) => id === about);
  const bots = useBots();
  return group && bots ? (
    <p className="group-note" role="status">
      {bot.name} is answering the group chat {groupName(group, bots)}
    </p>
  ) : null;
}
