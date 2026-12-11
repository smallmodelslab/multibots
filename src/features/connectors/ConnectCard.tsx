import type {
  ConnectCard as Asked,
  ConnectChoice,
} from "../../shared/features/connectors";
import { CardAction, CardFrame } from "../bots/CardFrame";
import type { CardProps } from "../feature";
import { AppLine } from "../plugins/AppLine";
import {
  cancel,
  connect,
  logoOf,
  standing,
  useAttempts,
  useConnectors,
} from "./connectors";
import { FinishSignIn } from "./FinishSignIn";

// An app the bot needs, to connect from the conversation. Its runtime turns
// it done once the app is connected.
export const ConnectCard = ({
  card: { choice, data, state },
  decide,
  deciding,
  hold,
}: CardProps<Asked>) => {
  const connector = useConnectors()?.find(({ id }) => id === data.connector);
  const asking = useAttempts()[data.connector]?.asking ?? false;
  const waiting = state === "waiting";
  const status = connector?.status;
  const answer = (next: ConnectChoice) => decide(next);
  return (
    <CardFrame
      actions={
        waiting ? (
          <>
            <CardAction
              deciding={deciding}
              hold={hold}
              onClick={() => {
                if (status === "connecting") void cancel(data.connector);
                answer("later");
              }}
              quiet
            >
              Not now
            </CardAction>
            <CardAction
              deciding={deciding || asking}
              hold={hold}
              onClick={() =>
                status === "connected"
                  ? answer("connected")
                  : void connect(data.connector)
              }
            >
              {status === "connected"
                ? "Continue"
                : status === "connecting"
                  ? "Reopen"
                  : "Connect"}
            </CardAction>
          </>
        ) : null
      }
    >
      <AppLine
        logo={logoOf(data.connector)}
        name={data.name}
        status={
          !waiting
            ? { text: choice === "connected" ? "Connected" : "Not connected" }
            : connector
              ? standing(connector, asking)
              : null
        }
      />
      {waiting && connector ? <FinishSignIn connector={connector} /> : null}
    </CardFrame>
  );
};
