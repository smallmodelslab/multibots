import { useState } from "react";

import {
  draftHolds,
  draftOutcome,
  undecided,
  withDecided,
  type Bot,
  type BotDetail,
  type Draft,
  type Message,
} from "@wrkrsh/multibots-runtime";
import { botKey, call, messageOf, patch, refresh, useAppState } from "../data";
import { toastError } from "../shell/Toasts";
import { CardAction, CardFrame } from "./CardFrame";

// A text the bot wrote for the user to send from their Messages: to whom,
// what it says, and whether to send it, then what came of that.
export const DraftCard = ({
  bot,
  message,
  draft,
}: {
  bot: Bot;
  message: Message;
  draft: Draft;
}) => {
  const hosts = useAppState()?.hosts ?? [];
  const [deciding, setDeciding] = useState(false);
  // The card says what the user chose only once a server has it.
  const decide = async (send: boolean) => {
    const key = botKey(bot.id);
    setDeciding(true);
    try {
      await call({
        botId: bot.id,
        messageId: message.id,
        send,
        type: "draft.decide",
      });
      patch<BotDetail | null>(
        key,
        (detail) => detail && withDecided(detail, message.id, draft, send),
      );
    } catch (error) {
      void refresh(key);
      toastError(messageOf(error));
    } finally {
      setDeciding(false);
    }
  };
  const outcome = draftOutcome(draft);
  const { decline, send } = draftHolds(draft, bot, hosts);
  const waiting = undecided(draft);
  return (
    <CardFrame
      actions={
        waiting ? (
          <>
            <CardAction
              deciding={deciding}
              hold={decline}
              onClick={() => void decide(false)}
              quiet
            >
              Don't send
            </CardAction>
            <CardAction
              deciding={deciding}
              hold={send}
              onClick={() => void decide(true)}
            >
              {draft.error ? "Send again" : "Send"}
            </CardAction>
          </>
        ) : null
      }
      error={waiting && draft.error ? `Not sent: ${draft.error}` : null}
      head={`iMessage to ${draft.to}${outcome ? ` · ${outcome}` : ""}`}
      muted={draft.state === "notSent"}
      title={
        draft.address && draft.address !== draft.to ? draft.address : undefined
      }
    >
      {draft.text}
    </CardFrame>
  );
};
