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
  const url = data.connector.includes("://") ? data.connector : null;
  const all = useConnectors();
  const connector = all?.find((each) =>
    url ? each.url === url : each.id === data.connector,
  );
  const id = connector?.id ?? data.connector;
  const attempts = useAttempts();
  const asking =
    attempts[id]?.asking || attempts[data.connector]?.asking || false;
  const busy = hold ?? (asking ? "Waiting for the server to respond…" : null);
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
              hold={busy}
              onClick={() => {
                if (status === "connecting") void cancel(id);
                answer("later");
              }}
              quiet
            >
              Not now
            </CardAction>
            <CardAction
              deciding={deciding}
              hold={busy ?? (all ? null : "Loading connectors…")}
              onClick={() =>
                status === "connected"
                  ? answer("connected")
                  : void connect(data.connector, url ? data.name : undefined)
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
        logo={logoOf(id)}
        name={data.name}
        status={
          !waiting
            ? { text: choice === "later" ? "Not connected" : "Connected" }
            : connector
              ? standing(connector, asking)
              : asking
                ? { text: "Connecting" }
                : null
        }
      />
      {url ? (
        <div
          className="mt-1 text-muted-foreground text-sm wrap-anywhere"
          dir="ltr"
        >
          {url}
        </div>
      ) : null}
      {waiting && connector ? <FinishSignIn connector={connector} /> : null}
    </CardFrame>
  );
};
