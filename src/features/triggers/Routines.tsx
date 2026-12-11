import { WizardDialog } from "@wrkrsh/wizard";
import { senders, type Sender } from "@wrkrsh/webhooks";
import { Check, Copy, Eye, EyeOff, Trash2 } from "lucide-react";
import { useState } from "react";

import {
  describeOne,
  describeSource,
  triggersOf,
  webhookWait,
} from "../../shared/routines";
import type { TriggersCommands } from "../../shared/features/triggers";
import {
  cardHold,
  type Bot,
  type BotDetail,
  type Routine,
  type RoutineRun,
  type Webhook,
} from "@wrkrsh/multibots-runtime";
import { Section } from "../bots/Section";
import { compose } from "../compose";
import {
  botKey,
  call,
  featureClient,
  messageOf,
  patch,
  refresh,
  useAppState,
} from "../data";
import { when } from "../messages/MessageGroup";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
} from "../ui/menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

const feature = featureClient<TriggersCommands>("triggers");

const enable = (bot: Bot, { id }: Routine, enabled: boolean) => {
  patch<BotDetail | null>(botKey(bot.id), (current) =>
    current
      ? {
          ...current,
          routines: current.routines.map((each) =>
            each.id === id ? { ...each, enabled } : each,
          ),
        }
      : current,
  );
  call({
    botId: bot.id,
    enabled,
    routineId: id,
    type: "routine.enable",
  }).catch((error: unknown) => {
    refresh(botKey(bot.id));
    toastError(messageOf(error));
  });
};

// The change is written to the bot, which makes it.
const edit = (bot: Bot, { title }: Routine) =>
  compose(bot.id, `Edit your routine: ${title}. `);

const remove = async (bot: Bot, { id, title }: Routine) => {
  const sure = await confirm({
    action: "Delete",
    detail: "It won't run again.",
    title: `Delete “${title}”?`,
  });
  if (!sure) return;
  await feature
    .call("delete", { routineId: id }, bot.id)
    .catch((error: unknown) => toastError(messageOf(error)));
};

const running = ({ endedAt }: RoutineRun) => endedAt === undefined;

// Runs one now. It is on its way until the bot's server has begun it, and
// then runs until it ends.
const useTest = (bot: Bot, { id }: Routine, runs: RoutineRun[]) => {
  const [asking, setAsking] = useState(false);
  return {
    start: () => {
      setAsking(true);
      void feature
        .call("test", { routineId: id }, bot.id)
        .then(() => refresh(botKey(bot.id)))
        .catch((error: unknown) =>
          toastError(`Couldn't start a test run. ${messageOf(error)}`),
        )
        .finally(() => setAsking(false));
    },
    testing: asking || runs.some((run) => run.by === "test" && running(run)),
  };
};

// What the bot set itself to do, each with what wakes it. The bot writes
// them; the user switches each off and on here, and opens one to manage it.
const Routines = ({ bot, detail }: { bot: Bot; detail: BotDetail }) => {
  const hold = cardHold("triggers", bot, useAppState()?.hosts ?? []);
  return (
    <Section title="Routines">
      {detail.routines.length ? (
        <ul className="m-0 -ml-2 flex list-none flex-col gap-1 p-0">
          {detail.routines.map((routine) => (
            <RoutineRow
              bot={bot}
              hold={hold}
              key={routine.id}
              routine={routine}
              runs={detail.runs?.[routine.id] ?? []}
              webhook={detail.webhooks[routine.id]}
            />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-muted-foreground">
          Ask in chat to set a routine
        </p>
      )}
    </Section>
  );
};
export default Routines;

type RoutineProps = {
  bot: Bot;
  // Why its server can neither test nor delete one, as one of before this.
  hold: string | null;
  routine: Routine;
  runs: RoutineRun[];
  webhook: Webhook | undefined;
};

const RoutineRow = (props: RoutineProps) => {
  const { bot, hold, routine, runs } = props;
  const { start, testing } = useTest(bot, routine, runs);
  const pause = routine.enabled ? "Pause" : "Resume";
  return (
    <li className="flex items-center gap-2">
      <ContextMenu>
        <ContextMenuTrigger className="flex min-w-0 flex-1">
          <RoutineDialog {...props} onTest={start} testing={testing} />
        </ContextMenuTrigger>
        <ContextMenuContent>
          <MenuItem onClick={() => enable(bot, routine, !routine.enabled)}>
            {pause}
          </MenuItem>
          <Hint label={hold} side="right">
            <MenuItem disabled={hold !== null || testing} onClick={start}>
              {testing ? "Running…" : "Test"}
            </MenuItem>
          </Hint>
          <MenuItem onClick={() => edit(bot, routine)}>Edit</MenuItem>
          <Hint label={hold} side="right">
            <MenuItem
              disabled={hold !== null}
              onClick={() => void remove(bot, routine)}
              variant="destructive"
            >
              Delete
            </MenuItem>
          </Hint>
        </ContextMenuContent>
      </ContextMenu>
      <Switch
        aria-label={`${routine.title}: ${routine.enabled ? "on" : "off"}`}
        checked={routine.enabled}
        onCheckedChange={(enabled) => enable(bot, routine, enabled)}
      />
    </li>
  );
};

// A routine's row, which opens it: what it does, what starts it, for one a
// webhook starts, who calls it, where, and with what secret, and how its
// latest runs went.
const RoutineDialog = ({
  bot,
  hold,
  onTest,
  routine,
  runs,
  testing,
  webhook,
}: RoutineProps & { onTest: () => void; testing: boolean }) => {
  const [open, setOpen] = useState(false);
  const wait = webhookWait(routine, webhook);
  return (
    <WizardDialog
      onOpenChange={setOpen}
      open={open}
      title={routine.title}
      trigger={
        <button className="details-row glow min-w-0 flex-1" type="button">
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{routine.title}</span>
            {/* What it waits for stays whole; a long trigger is cut short. */}
            <span className="flex min-w-0 text-muted-foreground">
              <span className="truncate">
                {routine.enabled ? describeSource(routine, webhook) : "Paused"}
              </span>
              {wait && routine.enabled ? (
                <span className="shrink-0 whitespace-pre"> · {wait}</span>
              ) : null}
            </span>
          </span>
        </button>
      }
    >
      <div className="relative flex max-h-[calc(100vh-64px)] flex-col gap-5 overflow-y-auto p-5">
        <WizardTop />
        <h2 className="m-0 pr-8 text-[15px] font-semibold wrap-anywhere">
          {routine.title}
        </h2>
        <Section title="Instruction">
          <p className="m-0 whitespace-pre-wrap wrap-anywhere select-text">
            {routine.instructions}
          </p>
        </Section>
        <Section title="When to run">
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {triggersOf(routine).map((trigger, index) => {
              const { narrowed, text } = describeOne(
                trigger,
                routine.nextRunAt,
                webhook,
              );
              return (
                <li className="wrap-anywhere select-text" key={index}>
                  {text}
                  {trigger.kind === "webhook" && wait ? ` · ${wait}` : null}
                  {narrowed.map((line) => (
                    <p className="m-0 text-muted-foreground" key={line}>
                      {line}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
        </Section>
        {webhook ? (
          <Section title="Webhook">
            <WebhookFields bot={bot} routineId={routine.id} webhook={webhook} />
          </Section>
        ) : null}
        {runs.length ? <RunHistory runs={runs} /> : null}
        <footer className="flex items-center gap-2">
          <Hint label={hold ?? "Delete routine"}>
            <button
              aria-disabled={hold !== null}
              aria-label="Delete routine"
              className="icon-button mr-auto aria-disabled:opacity-50"
              onClick={() => {
                if (hold === null) void remove(bot, routine);
              }}
              type="button"
            >
              <Trash2 aria-hidden size={16} strokeWidth={1.5} />
            </button>
          </Hint>
          <Button
            onClick={() => {
              setOpen(false);
              edit(bot, routine);
            }}
            size="sm"
            variant="ghost"
          >
            Edit
          </Button>
          <Hint label={hold ?? (testing ? null : "Runs it now, for real")}>
            <Button
              disabled={hold !== null || testing}
              focusableWhenDisabled
              onClick={onTest}
              size="sm"
              variant="ghost"
            >
              {testing ? "Running…" : "Test"}
            </Button>
          </Hint>
          <Button
            onClick={() => enable(bot, routine, !routine.enabled)}
            size="sm"
            variant="secondary"
          >
            {routine.enabled ? "Pause" : "Resume"}
          </Button>
        </footer>
      </div>
    </WizardDialog>
  );
};

// How many of its runs show before the user asks for the rest.
const newest = 5;

const RunHistory = ({ runs }: { runs: RoutineRun[] }) => {
  const [whole, setWhole] = useState(false);
  return (
    <Section title="Run history">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {(whole ? runs : runs.slice(0, newest)).map((run) => (
          <li key={run.id}>
            <span className="flex justify-between gap-3">
              {running(run)
                ? "Running"
                : run.error === undefined
                  ? "Succeeded"
                  : "Failed"}
              <span className="text-muted-foreground">
                {run.by === "test" ? "Test · " : ""}
                {when(run.at)}
              </span>
            </span>
            {run.error === undefined ? null : (
              <p className="m-0 wrap-anywhere text-muted-foreground select-text">
                {run.error}
              </p>
            )}
          </li>
        ))}
      </ul>
      {!whole && runs.length > newest ? (
        <Button
          className="-ml-2.5 self-start"
          onClick={() => setWhole(true)}
          size="sm"
          variant="ghost"
        >
          Show all
        </Button>
      ) : null}
    </Section>
  );
};

// Who calls a webhook, where, and the secret they prove themselves with:
// ours to copy, or theirs to paste, with how to set the sender up.
const WebhookFields = ({
  bot,
  routineId,
  webhook,
}: {
  bot: Bot;
  routineId: string;
  webhook: Webhook;
}) => {
  const sender = senders[webhook.sender];
  const set = (next: Sender, secret?: string) =>
    call({
      botId: bot.id,
      routineId,
      secret,
      sender: next,
      type: "routine.webhook",
    }).catch((error: unknown) => toastError(messageOf(error)));
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-3">
        <span className="text-muted-foreground">Sender</span>
        <Select
          onValueChange={(next) => next !== null && void set(next)}
          value={webhook.sender}
        >
          <SelectTrigger aria-label="Sender" className="-ml-2.5" size="sm">
            <SelectValue>
              {(current: Sender) => senders[current].label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            {Object.entries(senders).map(([value, { label }]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span />
        <WebhookValue label="POST to" name="URL" value={webhook.url} />
        {sender.ours ? (
          <WebhookValue
            label={sender.secret}
            name={sender.secret.toLowerCase()}
            secret
            value={webhook.secret ?? ""}
          />
        ) : (
          <PastedSecret
            key={webhook.sender}
            label={sender.secret}
            onSave={(secret) => set(webhook.sender, secret)}
            saved={webhook.secret}
          />
        )}
      </div>
      <p className="m-0 text-muted-foreground">{sender.setup}</p>
    </div>
  );
};

// A value of a webhook's to copy, `name`d for assistive technology, in a
// row of the webhook's grid; a secret one shows only when asked.
const WebhookValue = ({
  label,
  name,
  secret = false,
  value,
}: {
  label: string;
  name: string;
  secret?: boolean;
  value: string;
}) => {
  const [shown, setShown] = useState(!secret);
  // What was copied, so a value changed since, as by a new sender, isn't
  // shown as copied.
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <span
        className="truncate font-mono text-xs select-text"
        title={shown ? value : undefined}
      >
        {shown ? value : "•".repeat(20)}
      </span>
      <span className="flex items-center justify-end gap-1">
        {secret ? (
          <Hint label={shown ? "Hide" : "Show"}>
            <button
              aria-label={`${shown ? "Hide" : "Show"} the ${name}`}
              className="icon-button"
              onClick={() => setShown(!shown)}
              type="button"
            >
              {shown ? (
                <EyeOff aria-hidden size={16} strokeWidth={1.5} />
              ) : (
                <Eye aria-hidden size={16} strokeWidth={1.5} />
              )}
            </button>
          </Hint>
        ) : null}
        <Hint label={copied === value ? "Copied" : "Copy"}>
          <button
            aria-label={`Copy the ${name}`}
            className="icon-button"
            onClick={() =>
              void navigator.clipboard
                .writeText(value)
                .then(() => setCopied(value))
            }
            type="button"
          >
            {copied === value ? (
              <Check aria-hidden size={16} strokeWidth={1.5} />
            ) : (
              <Copy aria-hidden size={16} strokeWidth={1.5} />
            )}
          </button>
        </Hint>
      </span>
    </>
  );
};

// A sender's own secret, pasted and saved, in a row of the webhook's grid.
const PastedSecret = ({
  label,
  onSave,
  saved,
}: {
  label: string;
  onSave: (secret: string) => void;
  saved: string | null;
}) => {
  const [draft, setDraft] = useState(saved ?? "");
  // One saved elsewhere since, as on another computer, takes the place of
  // a draft not edited here, so Save can't put back the one before.
  const [shownSaved, setShownSaved] = useState(saved);
  if (saved !== shownSaved) {
    setShownSaved(saved);
    if (draft.trim() === (shownSaved ?? "")) setDraft(saved ?? "");
  }
  const pasted = draft.trim();
  const why = !pasted
    ? `Paste the ${label.toLowerCase()} to save it`
    : pasted === saved
      ? "Saved"
      : null;
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <Input
        aria-label={label}
        className="h-7 font-mono text-xs md:text-xs"
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && why === null) onSave(pasted);
        }}
        placeholder="Paste it here"
        spellCheck={false}
        type="password"
        value={draft}
      />
      {/* Why it can't save, only while it can't: one tooltip throughout,
          so the button keeps its focus as that changes. */}
      <Tooltip disabled={why === null}>
        <TooltipTrigger
          render={
            <Button
              disabled={why !== null}
              focusableWhenDisabled
              onClick={() => onSave(pasted)}
              size="sm"
              variant="secondary"
            >
              Save
            </Button>
          }
        />
        <TooltipContent>{why}</TooltipContent>
      </Tooltip>
    </>
  );
};
