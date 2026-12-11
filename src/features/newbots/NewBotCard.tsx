import type { SuggestedBot } from "../../shared/features/newbots";
import { BotAvatar } from "../bots/BotAvatar";
import { CardAction, CardFrame } from "../bots/CardFrame";
import type { CardProps } from "../feature";
import "./newbots.css";

// A bot another one suggests: how it looks, its name and its job, and
// whether to add it, then what the user chose.
export const NewBotCard = ({
  card: { choice, data, id, state },
  decide,
  deciding,
  hold,
}: CardProps<SuggestedBot>) => {
  const waiting = state === "waiting";
  const added = choice === "add";
  return (
    <CardFrame
      actions={
        waiting ? (
          <>
            <CardAction
              deciding={deciding}
              hold={hold}
              onClick={() => decide("dismiss")}
              quiet
            >
              Dismiss
            </CardAction>
            <CardAction
              deciding={deciding}
              hold={hold}
              onClick={() => decide("add")}
            >
              Add
            </CardAction>
          </>
        ) : null
      }
      muted={!waiting && !added}
    >
      <div className="suggested-bot">
        {/* Apart from the bot's own, whose look may change once added. */}
        <BotAvatar bot={{ ...data, id: `suggested ${id}` }} size={44} />
        <div className="suggested-bot-text">
          <span className="suggested-bot-name">
            {data.name}
            {waiting ? null : (
              <span className="suggested-bot-outcome">
                {added ? "Added" : "Dismissed"}
              </span>
            )}
          </span>
          {data.job}
        </div>
      </div>
    </CardFrame>
  );
};
