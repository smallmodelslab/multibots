import { useId, useState, type FormEvent } from "react";

import { cardHold, type Bot, type Host } from "@wrkrsh/multibots-runtime";
import { useStillOpen } from "@wrkrsh/wizard";
import { call, messageOf } from "../data";
import type { SettingsProps } from "../feature";
import { SettingField } from "../settings/SettingField";
import { SettingRow } from "../settings/SettingRow";
import { CopyMessage } from "../shell/CopyMessage";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";

// What the user asks the other assistant.
const ask =
  "List everything you know about me, from your memory and our past chats, for another assistant to remember. Put one thing on each line, in my own words where you have them, under these headings: About me, such as my name, time zone and work; Preferences, how I like you to work and write; Rules, what I told you to always or never do; Work, what we did and when. Leave out guesses, passwords, card numbers, addresses and phone numbers. Answer with the list alone.";

// Brings what another assistant knows of the user to one of their bots, which
// saves what is worth keeping and says so in its conversation.
const ImportForm = ({
  bots,
  hosts,
  onClose,
  onSelect,
}: {
  bots: Bot[];
  hosts: Host[];
  onClose: () => void;
  onSelect: SettingsProps["onSelect"];
}) => {
  const ids = { answer: useId(), bot: useId(), problem: useId() };
  const [answer, setAnswer] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stillOpen = useStillOpen();
  const bot =
    bots.find(({ id }) => id === chosen) ??
    bots.find(({ pinnedAt }) => pinnedAt !== null) ??
    bots[0]!;
  const hold =
    cardHold("memory", bot, hosts) ??
    (answer.trim() ? null : "Paste the other assistant's answer first.");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || hold) return;
    setBusy(true);
    setProblem(null);
    call({
      botId: bot.id,
      text: `Add this to your memory. It's what another AI assistant knows about me:\n\n${answer.trim()}`,
      type: "bot.send",
      uploads: [],
    }).then(
      // Settings closed meanwhile, the user is left where they are.
      () => stillOpen.current && onSelect(bot),
      (error: unknown) => {
        setProblem(messageOf(error));
        setBusy(false);
      },
    );
  };
  return (
    <form
      aria-describedby={problem ? ids.problem : undefined}
      // Parted from the row it opens under, edge to edge of the card.
      className="-mx-3.5 animate-in border-t px-3.5 pt-1.5 pb-3 fade-in-0 motion-reduce:animate-none [&_.setting-label]:pt-1.5 [&_.setting-row]:items-start! md:[&_.setting-detail]:col-span-2"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onClose();
      }}
      onSubmit={submit}
    >
      <SettingRow
        detail={
          <div className="flex items-start gap-2 rounded-lg border py-1.5 pr-1 pl-2.5">
            <span className="flex-1 text-muted-foreground select-text">
              {ask}
            </span>
            <div className="-mt-0.5">
              <CopyMessage message={ask} />
            </div>
          </div>
        }
        label="Ask it this"
      />
      <SettingField id={ids.answer} label="Its answer">
        <textarea
          autoFocus
          className="block max-h-80 min-h-28 w-full resize-none rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-[13px] leading-normal text-foreground outline-none field-sizing-content placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
          disabled={busy}
          id={ids.answer}
          onChange={(event) => {
            setAnswer(event.currentTarget.value);
            setProblem(null);
          }}
          placeholder="Paste it here"
          value={answer}
        />
      </SettingField>
      {bots.length > 1 ? (
        <SettingField id={ids.bot} label="Bot">
          <Select
            disabled={busy}
            items={bots.map(({ id, name }) => ({ label: name, value: id }))}
            onValueChange={(next) => next && setChosen(next)}
            value={bot.id}
          >
            <SelectTrigger
              className="border border-input"
              id={ids.bot}
              size="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {bots.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingField>
      ) : null}
      {problem ? (
        <p className="m-0 pb-2 text-destructive" id={ids.problem} role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-1.5 pt-1.5">
        <Hint label={busy ? `Sending it to ${bot.name}.` : null}>
          <Button
            className="border border-input"
            disabled={busy}
            focusableWhenDisabled
            onClick={onClose}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </Hint>
        <Hint label={busy ? null : hold}>
          <Button
            disabled={busy || hold !== null}
            focusableWhenDisabled
            size="sm"
            type="submit"
          >
            <Spinner spinning={busy} />
            Add to memory
          </Button>
        </Hint>
      </div>
    </form>
  );
};

export default ImportForm;
