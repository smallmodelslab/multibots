import { useEffect, useRef } from "react";

import type {
  SignedOut,
  SuggestedRoutine,
} from "../../shared/features/primary";
import { describeOne } from "../../shared/routines";
import { CardAction, CardFrame } from "../bots/CardFrame";
import { bridge, messageOf, useAppState } from "../data";
import type { CardProps } from "../feature";
import { toastError } from "../shell/Toasts";

// A routine the primary bot thought of, for the user to add or not.
export const SuggestedRoutineCard = ({
  card: { choice, data, state },
  decide,
  deciding,
  hold,
}: CardProps<SuggestedRoutine>) => (
  <CardFrame
    actions={
      state === "waiting" ? (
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
    head={`Suggested routine${state === "waiting" ? "" : choice === "add" ? " · Added" : " · Dismissed"}`}
    muted={state === "done" && choice !== "add"}
  >
    <div className="suggested-routine">
      <strong>{data.title}</strong>
      {data.triggers.map((trigger, index) => {
        const { narrowed, text } = describeOne(trigger, null, undefined);
        return <span key={index}>{[text, ...narrowed].join(" · ")}</span>;
      })}
      <p>{data.instructions}</p>
    </div>
  </CardFrame>
);

// An app that signed the user out, for them to sign in to again. The card asks
// its server whether the app is back once the sign-in ends, and as it shows
// when this computer has the app connected, as from Plugins.
export const SignedOutCard = ({
  card: { data, state },
  decide,
  deciding,
  hold,
}: CardProps<SignedOut>) => {
  const plugins = useAppState()?.plugins;
  const waiting = state === "waiting";
  const connecting = plugins?.connecting.includes(data.slug) ?? false;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !connecting && waiting && hold === null)
      decide("reconnect");
    was.current = connecting;
  }, [connecting, decide, hold, waiting]);
  const asking = waiting && hold === null && Boolean(plugins?.composio);
  const looked = useRef(false);
  useEffect(() => {
    if (!asking || looked.current) return;
    looked.current = true;
    void bridge
      .plugins({ connected: true, cursor: null, search: data.name })
      .then(({ plugins }) => {
        if (
          plugins.some(
            ({ slug, status }) => slug === data.slug && status === "connected",
          )
        )
          decide("reconnect");
      })
      // It is asked again the next time it shows.
      .catch(() => {});
  }, [asking, data, decide]);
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
              hold={
                hold ??
                (!plugins?.composio
                  ? "Add your Composio key to this computer in Plugins first"
                  : connecting
                    ? "Finish in your browser"
                    : null)
              }
              onClick={() =>
                void bridge
                  .connectPlugin(data.slug)
                  .catch((error: unknown) => toastError(messageOf(error)))
              }
            >
              Reconnect
            </CardAction>
          </>
        ) : null
      }
      head={
        data.back ? `${data.name} · Connected again` : `${data.name} signed out`
      }
      muted={!waiting}
    >
      {data.back
        ? `Your bots can use ${data.name} again.`
        : `Your bots can't use ${data.name} until you sign in again.`}
    </CardFrame>
  );
};
