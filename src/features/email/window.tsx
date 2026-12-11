import { lazy } from "react";

import type { ClaimCard as Claim } from "../../shared/features/email";
import { CardAction, CardFrame } from "../bots/CardFrame";
import type { CardProps, WindowFeature } from "../feature";

// Asks whether to claim an email address for the bots, then says what came
// of it.
const ClaimCard = ({ card, decide, deciding, hold }: CardProps<Claim>) => {
  const { address } = card.data;
  const waiting = card.state === "waiting";
  const claimed = card.choice === "claim";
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
              onClick={() => decide("claim")}
            >
              Claim
            </CardAction>
          </>
        ) : null
      }
      head={`Email address${waiting ? "" : claimed ? " · Claimed" : " · Not claimed"}`}
      muted={!waiting && !claimed}
    >
      <p className="m-0 select-text break-all font-medium">{address}</p>
      {waiting ? (
        <p className="m-0 text-muted-foreground">
          For all your bots, for good: it can't be changed later.
        </p>
      ) : null}
    </CardFrame>
  );
};

export const emailWindow: WindowFeature = {
  cards: { emailClaim: ClaimCard },
  name: "email",
  settings: lazy(() => import("./EmailSettings")),
};
