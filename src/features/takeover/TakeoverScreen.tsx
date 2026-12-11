import type { Bot, Host } from "@wrkrsh/multibots-runtime";
import { useAppState } from "../data";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import { openScreen } from "./open";
import { takeHold } from "./step";
import "./takeover.css";

// Under a bot's live screen: opening it large, to watch, and taking it over.
export const TakeoverScreen = ({ bot, host }: { bot: Bot; host: Host }) => {
  const hold = takeHold(host, useAppState()?.hosts ?? []);
  const show = (taking: boolean) =>
    openScreen({ botId: bot.id, cardId: null, host, taking });
  return (
    <>
      <button
        aria-label={`Open ${host.name}'s screen`}
        className="takeover-open glow"
        onClick={() => show(false)}
        type="button"
      />
      <Hint label={hold}>
        <Button
          className="justify-self-start"
          disabled={hold !== null}
          focusableWhenDisabled
          onClick={() => show(true)}
          size="sm"
          variant="secondary"
        >
          Take over
        </Button>
      </Hint>
    </>
  );
};
