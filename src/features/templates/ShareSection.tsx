import { useState } from "react";

import { cardHold, type Bot } from "@wrkrsh/multibots-runtime";
import type { TemplatesCommands } from "../../shared/features/templates";
import { Section } from "../bots/Section";
import { featureClient, messageOf, useAppState } from "../data";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { LinkRow } from "./LinkRow";

const templates = featureClient<TemplatesCommands>("templates");

// In a bot's details: sharing it as a copy, which a card in its conversation
// shows first, and once it is, its link, updating what it holds and ending it.
export default function ShareSection({ bot }: { bot: Bot }) {
  const hosts = useAppState()?.hosts ?? [];
  const hold = cardHold("templates", bot, hosts);
  const shared = templates.use("shared", null, bot.id);
  const [asking, setAsking] = useState(false);
  const ask = async (name: "build" | "remove") => {
    setAsking(true);
    try {
      await templates.call(name, null, bot.id);
    } catch (error) {
      toastError(messageOf(error));
    } finally {
      setAsking(false);
    }
  };
  const stop = async () => {
    if (
      await confirm({
        action: "Stop sharing",
        detail: "Its link stops working. Copies others made stay theirs.",
        title: `Stop sharing ${bot.name}?`,
      })
    )
      await ask("remove");
  };
  return (
    <Section title="Share">
      {shared ? <LinkRow link={shared.link} /> : null}
      <div className="-ml-2.5 flex gap-1">
        <Hint label={hold}>
          <Button
            disabled={asking || hold !== null || shared === undefined}
            focusableWhenDisabled
            onClick={() => void ask("build")}
            size="sm"
            variant="ghost"
          >
            {shared ? "Update the copy" : "Share a copy"}
          </Button>
        </Hint>
        {shared ? (
          <Hint label={hold}>
            <Button
              disabled={asking || hold !== null}
              focusableWhenDisabled
              onClick={() => void stop()}
              size="sm"
              variant="destructive"
            >
              Stop sharing
            </Button>
          </Hint>
        ) : null}
      </div>
    </Section>
  );
}
