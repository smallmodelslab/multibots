import { Plus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { can, featuresHold, type Host } from "@wrkrsh/multibots-runtime";
import type { AppState } from "../../shared/bridge";
import {
  chosenFor,
  computersOf,
  mayOn,
  ruleLimits,
  screenHold,
  type ApprovalSettings as Settings,
  type May,
  type Rule,
} from "../../shared/features/approvals";
import { featureKey } from "../../shared/store";
import { messageOf, patch, refresh } from "../data";
import { SettingField } from "../settings/SettingField";
import { SettingRow } from "../settings/SettingRow";
import { SettingsSection } from "../settings/SettingsSection";
import { Hint } from "../shell/Hint";
import { PencilIcon, TrashIcon } from "../shell/icons";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { approvals, ruleAnchor } from "./approvals";
import "./approvals.css";

const settingsKey = featureKey("approvals", "settings", null);

// Shows a change at once, while its server keeps it.
const change = (
  next: (settings: Settings) => Settings,
  kept: Promise<null>,
) => {
  patch(settingsKey, next);
  kept.catch((error: unknown) => {
    void refresh(settingsKey);
    toastError(messageOf(error));
  });
};

// Why the settings can't be had or changed now; null when they can: a server
// of a release with approvals keeps them.
const settingsHold = (hosts: Host[]) => {
  const held = featuresHold(hosts);
  if (held) return held;
  const servers = hosts.filter(({ online, server }) => online && server);
  const [first] = servers;
  if (!first) return "None of your Multibots servers is online.";
  return servers.some((server) => can(server, "approvals"))
    ? null
    : `Update Multibots on ${first.name} first.`;
};

const doings = [
  { ask: true, label: "Ask first" },
  { ask: false, label: "Allow automatically" },
];
const doingOf = (ask: boolean) =>
  doings.find((each) => each.ask === ask)!.label;

// A rule's words and what it has bots do, in place of its row, or of the row
// that adds one.
const RuleForm = ({
  onClose,
  rule,
  rules,
}: {
  onClose: () => void;
  // The one changed; none for a new one.
  rule?: Rule;
  rules: Rule[];
}) => {
  const [ask, setAsk] = useState(rule?.ask ?? true);
  const [text, setText] = useState(rule?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ids = { ask: useId(), problem: useId(), text: useId() };
  const full =
    rules.filter((each) => each.ask === ask && each.id !== rule?.id).length >=
    ruleLimits.each;
  const why = !text.trim()
    ? "Say what a bot wants to do"
    : full
      ? `You have ${ruleLimits.each} “${doingOf(ask)}” rules. Delete one to make room.`
      : null;
  const save = async () => {
    if (busy || why) return;
    setBusy(true);
    setProblem(null);
    try {
      await approvals.call("saveRule", {
        ask,
        id: rule?.id,
        text: text.trim(),
      });
      await refresh(settingsKey);
      onClose();
    } catch (error) {
      setBusy(false);
      setProblem(messageOf(error));
    }
  };
  return (
    <form
      aria-describedby={problem ? ids.problem : undefined}
      className="pb-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save();
      }}
    >
      <SettingField id={ids.text} label="When a bot wants to">
        <textarea
          autoFocus
          className="rule-text"
          id={ids.text}
          maxLength={ruleLimits.chars}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }}
          placeholder="send an email outside my company"
          readOnly={busy}
          rows={1}
          value={text}
        />
      </SettingField>
      <SettingField id={ids.ask} label="It should">
        <Select
          items={doings.map(({ ask: value, label }) => ({ label, value }))}
          onValueChange={(next) => next !== null && setAsk(next)}
          readOnly={busy}
          value={ask}
        >
          <SelectTrigger
            className="border border-(--border-strong)"
            id={ids.ask}
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {doings.map(({ ask: value, label }) => (
              <SelectItem key={label} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingField>
      {problem ? (
        <p className="m-0 pb-2 text-destructive" id={ids.problem} role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        <Button onClick={onClose} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        {/* One tooltip throughout, so the button keeps its focus as what
            disables it changes. */}
        <Tooltip disabled={why === null}>
          <TooltipTrigger
            render={
              <Button
                disabled={busy || why !== null}
                focusableWhenDisabled
                size="sm"
                type="submit"
              >
                <Spinner spinning={busy} />
                {rule ? "Save rule" : "Add rule"}
              </Button>
            }
          />
          <TooltipContent>{why}</TooltipContent>
        </Tooltip>
      </div>
    </form>
  );
};

const RuleRow = ({
  hold,
  onEdit,
  rule,
}: {
  hold: string | null;
  onEdit: () => void;
  rule: Rule;
}) => {
  const remove = () =>
    change(
      (settings) => ({
        ...settings,
        rules: settings.rules.filter(({ id }) => id !== rule.id),
      }),
      approvals.call("deleteRule", { id: rule.id }),
    );
  return (
    <div
      className="setting rule hover-actions"
      data-held={hold !== null || undefined}
      id={ruleAnchor(rule.id)}
    >
      <div className="setting-row">
        <div className="setting-label">{doingOf(rule.ask)}</div>
        <div className="setting-detail">{rule.text}</div>
        <div className="setting-action">
          {[
            { act: onEdit, Icon: PencilIcon, name: "Edit" },
            { act: remove, Icon: TrashIcon, name: "Delete" },
          ].map(({ act, Icon, name }) => (
            <Hint key={name} label={hold ?? name}>
              <button
                aria-disabled={hold !== null || undefined}
                aria-label={`${name} the rule: ${rule.text}`}
                className="icon-button hover-action"
                onClick={() => {
                  if (!hold) act();
                }}
                type="button"
              >
                <Icon />
              </button>
            </Hint>
          ))}
        </div>
      </div>
    </div>
  );
};

// The user's rules, one of them changed or a new one written at a time.
const Rules = ({ hold, rules }: { hold: string | null; rules: Rule[] }) => {
  const [open, setOpen] = useState<string | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      {rules.map((rule) =>
        open === rule.id ? (
          <div className="setting" key={rule.id}>
            <RuleForm onClose={close} rule={rule} rules={rules} />
          </div>
        ) : (
          <RuleRow
            hold={hold}
            key={rule.id}
            onEdit={() => setOpen(rule.id)}
            rule={rule}
          />
        ),
      )}
      <div className="setting">
        {open === "new" ? (
          <RuleForm onClose={close} rules={rules} />
        ) : (
          <div className="setting-row">
            <Hint label={hold}>
              <Button
                className="-ml-2.5 justify-self-start text-muted-foreground"
                disabled={hold !== null}
                focusableWhenDisabled
                onClick={() => setOpen("new")}
                size="sm"
                variant="ghost"
              >
                <Plus aria-hidden />
                Add rule
              </Button>
            </Hint>
          </div>
        )}
      </div>
    </>
  );
};

const mays: { value: May; label: string }[] = [
  { label: "Ask every time", value: "ask" },
  { label: "Always allow", value: "always" },
  { label: "Never allow", value: "never" },
];

const withMay = (
  computers: Settings["computers"],
  computer: { id: string; name: string },
  may: May,
): Settings["computers"] => ({
  ...computers,
  ...Object.fromEntries(
    chosenFor(computers, computer).map(([id, chosen]) => [
      id,
      { ...chosen, may },
    ]),
  ),
  [computer.id]: { may, name: computer.name },
});

// When bots ask before they act: whether what they do is reviewed and the
// user's rules for that, and how bots use each screen and shell.
const ApprovalSettings = ({ state }: { state: AppState }) => {
  const settings = approvals.use("settings", null);
  const failure = approvals.useFailure("settings", null);
  const hold = settingsHold(state.hosts);
  // Why they can't be had, once that is known.
  const missing = settings ? null : (hold ?? failure);
  // Until they are known, their controls keep their places.
  const look = settings
    ? "aria-disabled:cursor-default aria-disabled:opacity-50"
    : "invisible";
  const review = settings?.review ?? false;
  // In a control's place when what it is set to can't be had.
  const unknown = missing ? (
    <Hint label={missing}>
      <span className="text-muted-foreground" tabIndex={0}>
        Unavailable
      </span>
    </Hint>
  ) : null;
  const computers = computersOf(state);
  return (
    <>
      <SettingsSection title="Approvals">
        <SettingRow
          action={
            unknown ?? (
              <Hint label={hold}>
                <Switch
                  aria-disabled={hold !== null || undefined}
                  aria-label="Auto-review"
                  checked={review}
                  className={look}
                  onCheckedChange={(on) =>
                    change(
                      (current) => ({ ...current, review: on }),
                      approvals.call("setReview", { on }),
                    )
                  }
                  readOnly={hold !== null}
                />
              </Hint>
            )
          }
          detail="Checks each action, and has the bot ask you when it should."
          label="Auto-review"
        />
        {settings ? (
          <Rules
            hold={hold ?? (review ? null : "Turn on Auto-review to use rules")}
            rules={settings.rules}
          />
        ) : null}
      </SettingsSection>
      {computers.length
        ? (["screens", "computers"] as const).map((kind) => {
            const screen = kind === "screens";
            const targets = screen ? computersOf(state, true) : computers;
            if (!targets.length) return null;
            const title = screen ? "Computer use" : "Commands";
            const unavailable =
              hold ??
              (screen ? screenHold(state) : null) ??
              (screen && settings && !settings.screens
                ? "Update Multibots on your server to configure computer use."
                : null);
            return (
              <SettingsSection
                key={kind}
                title={title}
                note={
                  screen
                    ? "When bots can see and control each screen."
                    : undefined
                }
              >
                {targets.map((computer) => {
                  const { id, name } = computer;
                  const may = mayOn(settings?.[kind] ?? {}, computer);
                  return (
                    <SettingRow
                      action={
                        unknown ?? (
                          <Select
                            items={mays}
                            onValueChange={(next) =>
                              next &&
                              change(
                                (current) => ({
                                  ...current,
                                  [kind]: withMay(
                                    current[kind],
                                    computer,
                                    next,
                                  ),
                                }),
                                approvals.call(
                                  screen ? "setScreen" : "setComputer",
                                  {
                                    id,
                                    may: next,
                                    name,
                                  },
                                ),
                              )
                            }
                            readOnly={unavailable !== null}
                            value={may}
                          >
                            <Hint label={unavailable}>
                              <SelectTrigger
                                aria-disabled={
                                  unavailable !== null || undefined
                                }
                                aria-label={`${title} on ${name}`}
                                className={look}
                                size="sm"
                              >
                                <SelectValue />
                              </SelectTrigger>
                            </Hint>
                            <SelectContent>
                              {mays.map(({ label, value }) => (
                                <SelectItem key={value} value={value}>
                                  {label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )
                      }
                      detail={
                        review && may === "always"
                          ? "Auto-review still checks each one."
                          : null
                      }
                      key={id}
                      label={name}
                    />
                  );
                })}
              </SettingsSection>
            );
          })
        : null}
    </>
  );
};

export default ApprovalSettings;
