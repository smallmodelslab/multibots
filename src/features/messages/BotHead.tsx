import type { Message } from "@wrkrsh/multibots-runtime";
import { BotAvatar } from "../bots/BotAvatar";
import { useBots } from "../data";
import { openBot } from "../open";

// Over a message between two of the user's bots: the other bot, whose
// conversation it opens, or its name alone once it is gone. Nothing over any
// other message.
export const BotHead = ({ message: { from, to } }: { message: Message }) => {
  const other = from ?? to;
  return other ? <Other {...other} way={from ? "From" : "To"} /> : null;
};

const Other = ({
  botId,
  name,
  way,
}: {
  botId: string;
  name: string;
  way: "From" | "To";
}) => {
  const bot = useBots()?.find(({ id }) => id === botId);
  return bot ? (
    <button
      className="card-head bot-head glow"
      onClick={() => openBot(botId)}
      type="button"
    >
      {way}
      <BotAvatar bot={bot} size={16} />
      <span className="bot-head-name">{bot.name}</span>
    </button>
  ) : (
    <div className="card-head">
      {way} {name}
    </div>
  );
};
