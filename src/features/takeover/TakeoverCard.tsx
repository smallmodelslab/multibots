import type { Step } from "../../shared/features/takeover";
import { CardAction, CardFrame } from "../bots/CardFrame";
import { useAppState } from "../data";
import type { CardProps } from "../feature";
import { openScreen } from "./open";
import { doneThere, hostOf, takeHold } from "./step";

// What a bot asks the user to do on a screen it uses. Where the screen isn't
// shown here, on that computer itself for one, they do it there and say when
// they are done; from another they take it over, and say so there.
export const TakeoverCard = ({
  bot,
  card: { choice, data, id: cardId, state },
  decide,
  deciding,
  hold,
}: CardProps<Step>) => {
  const hosts = useAppState()?.hosts ?? [];
  const host = hostOf(data, hosts);
  return (
    <CardFrame
      actions={
        state === "waiting" ? (
          <>
            <CardAction
              deciding={deciding}
              hold={hold}
              onClick={() => decide("skip")}
              quiet
            >
              Skip
            </CardAction>
            {doneThere(data, host) ? (
              <CardAction
                deciding={deciding}
                hold={hold}
                onClick={() => decide("done")}
              >
                I'm done
              </CardAction>
            ) : (
              <CardAction
                deciding={deciding}
                hold={hold ?? takeHold(host, hosts, data.computer)}
                onClick={() =>
                  openScreen({
                    botId: bot.id,
                    cardId,
                    host: host!,
                    taking: true,
                  })
                }
              >
                Take over
              </CardAction>
            )}
          </>
        ) : null
      }
      head={[
        host?.self ? "On this computer" : `On ${data.computer}`,
        ...(state === "done" ? [choice === "done" ? "Done" : "Skipped"] : []),
      ].join(" · ")}
      muted={state === "done" && choice !== "done"}
    >
      {data.step}
    </CardFrame>
  );
};
