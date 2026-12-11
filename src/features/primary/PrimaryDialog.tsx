import { useRef, useState } from "react";

import { useStillOpen, WizardDialog, WizardStep } from "@wrkrsh/wizard";
import type { Bot } from "@wrkrsh/multibots-runtime";
import { defaultAccessories } from "../avatars/appearance";
import { SquircleAvatar, useAvatar } from "../avatars/SquircleAvatar";
import { BotAvatar } from "../bots/BotAvatar";
import { nextHue } from "../bots/colors";
import { call, messageOf } from "../data";
import { Hint } from "../shell/Hint";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { close, primary, type Asking } from "./asking";

// Introduces the primary bot, which the user then makes or picks among theirs;
// or picks another in its place.
const Primary = ({
  bots: given,
  onPicked,
  replacing,
}: {
  // Those it can be.
  bots: Bot[];
  onPicked: (botId: string) => void;
  // The one picked takes another's place.
  replacing: boolean;
}) => {
  // As the dialog opened: the one picked stays among them as it closes.
  const [bots] = useState(given);
  const [choosing, setChoosing] = useState(replacing);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The bot it would make, as the dialog shows it, and once made, its id, so
  // trying again makes no other.
  const [look] = useState(() => ({
    ...defaultAccessories(crypto.randomUUID()),
    hue: nextHue(bots.map(({ hue }) => hue)),
  }));
  const avatar = useAvatar(look);
  const made = useRef<string | null>(null);
  const shown = useStillOpen();

  const pick = async (find: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const botId = await find();
      await primary.call("pick", null, botId);
      if (shown.current) onPicked(botId);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };
  const create = async () => {
    const { hue, ...accessories } = look;
    made.current ??= (
      await call({
        accessories,
        hue,
        instructions: "",
        name: "Primary",
        type: "bot.create",
      })
    ).id;
    return made.current;
  };

  return (
    <form
      className="wizard-form primary-dialog"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen && !busy) void pick(async () => chosen);
      }}
    >
      {choosing ? (
        <WizardStep direction={replacing ? undefined : 1} key="choose">
          <h2>Choose your primary bot</h2>
          <fieldset className="wizard-choices" disabled={busy}>
            <legend className="sr-only">Your bots</legend>
            {bots.map((bot, index) => (
              <label className="wizard-choice glow" key={bot.id}>
                <input
                  aria-label={bot.name}
                  autoFocus={index === 0}
                  checked={chosen === bot.id}
                  className="sr-only"
                  name="primary-bot"
                  onChange={() => setChosen(bot.id)}
                  type="radio"
                />
                <BotAvatar bot={bot} size={40} />
                <span className="wizard-choice-name">{bot.name}</span>
              </label>
            ))}
          </fieldset>
          <div className="wizard-foot">
            <Hint label={chosen ? null : "Choose a bot first"}>
              <Button
                className="wizard-next"
                disabled={!chosen || busy}
                focusableWhenDisabled
                type="submit"
              >
                Confirm
              </Button>
            </Hint>
          </div>
        </WizardStep>
      ) : (
        <WizardStep direction={-1} key="introduce">
          <SquircleAvatar
            className="bot-avatar mb-4"
            controller={avatar}
            size={88}
          />
          <h2>Introducing your primary bot</h2>
          <p>
            Your main point of contact. It passes work to your other bots, and
            looks through your apps now and then for work it could take on.
          </p>
          <div className="primary-introduce">
            <Button
              autoFocus
              disabled={busy}
              onClick={() => void pick(create)}
              type="button"
            >
              Create primary bot
            </Button>
            <Hint label={bots.length ? null : "You have no bots yet"}>
              <Button
                disabled={busy || !bots.length}
                focusableWhenDisabled
                onClick={() => {
                  setError(null);
                  setChoosing(true);
                }}
                type="button"
                variant="outline"
              >
                Choose an existing bot
              </Button>
            </Hint>
          </div>
        </WizardStep>
      )}
      {error ? (
        <p className="wizard-error" role="alert">
          {error}
        </p>
      ) : null}
      <WizardTop
        onBack={
          choosing && !replacing && !busy
            ? () => {
                setError(null);
                setChoosing(false);
              }
            : null
        }
      />
    </form>
  );
};

const PrimaryDialog = ({
  asking: { kind, open },
  bots,
  onSelect,
  primaryId,
}: {
  asking: Asking;
  bots: Bot[];
  onSelect: (bot: Pick<Bot, "id">) => void;
  primaryId: string | null;
}) => (
  <WizardDialog
    onOpenChange={(next) => {
      if (!next) close();
    }}
    open={open}
    title={kind === "replace" ? "Replace your primary bot" : "Your primary bot"}
    // Opened from the sidebar's row and a bot's menu.
    trigger={() => <></>}
  >
    <Primary
      bots={bots.filter(({ id }) => id !== primaryId)}
      onPicked={(id) => {
        close();
        onSelect({ id });
      }}
      replacing={kind === "replace"}
    />
  </WizardDialog>
);

export default PrimaryDialog;
