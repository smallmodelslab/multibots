import { cn } from "@/lib/utils";
import {
  draftHolds,
  draftOutcome,
  undecided,
  type Bot,
  type BotDetail,
  type Draft,
  type Message,
} from "@wrkrsh/multibots-runtime";
import { botKey, call, messageOf, patch, refresh, useAppState } from "../data";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";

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
  const decide = (send: boolean) => {
    const key = botKey(bot.id);
    patch<BotDetail | null>(key, (current) =>
      current
        ? {
            ...current,
            messages: current.messages.map((each) =>
              each.id === message.id
                ? {
                    ...each,
                    draft: { ...draft, state: send ? "sending" : "notSent" },
                  }
                : each,
            ),
          }
        : current,
    );
    call({
      botId: bot.id,
      messageId: message.id,
      send,
      type: "draft.decide",
    }).catch((error: unknown) => {
      void refresh(key);
      toastError(messageOf(error));
    });
  };
  const outcome = draftOutcome(draft);
  const { decline, send } = draftHolds(draft, bot, hosts);
  return (
    <div
      className={cn(
        "agent-bubble draft-card",
        draft.state === "notSent" && "is-not-sent",
      )}
    >
      <div
        className="draft-to"
        title={
          draft.address && draft.address !== draft.to
            ? draft.address
            : undefined
        }
      >
        iMessage to {draft.to}
        {outcome ? ` · ${outcome}` : null}
      </div>
      <div className="draft-text">{draft.text}</div>
      {undecided(draft) ? (
        <>
          {draft.error ? (
            <div className="draft-error">Not sent: {draft.error}</div>
          ) : null}
          <div className="draft-actions">
            <Hint label={decline}>
              <Button
                disabled={decline !== null}
                focusableWhenDisabled
                onClick={() => decide(false)}
                size="sm"
                variant="ghost"
              >
                Don't send
              </Button>
            </Hint>
            <Hint label={send}>
              <Button
                disabled={send !== null}
                focusableWhenDisabled
                onClick={() => decide(true)}
                size="sm"
              >
                {draft.error ? "Send again" : "Send"}
              </Button>
            </Hint>
          </div>
        </>
      ) : null}
    </div>
  );
};
