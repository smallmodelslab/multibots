import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { Approval, Warning } from "../../shared/features/approvals";
import { CardAction, CardFrame } from "../bots/CardFrame";
import { botKey, messageOf, refresh } from "../data";
import type { CardProps } from "../feature";
import { openSettings } from "../openSettings";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { approvals, ruleAnchor } from "./approvals";
import "./approvals.css";

const warnings: Record<Warning, string> = {
  security: "This changes sign-in or security settings",
  shares: "This shares your data outside this chat",
  undo: "This can't be undone",
};

const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

// The inputs the runtime names so are written to run, not to read.
const isCode = (label: string) => label === "Command" || label === "Code";

// What came of an action, under it.
const outcomeOf = (
  { computer, saved }: Approval,
  choice: string | undefined,
) => {
  if (choice === "expired") return "Expired, the bot didn't do it";
  if (choice === "never")
    return `Denied. Bots never run commands on ${computer?.name}`;
  if (choice === "deny") return "Denied";
  return choice === "always" && computer
    ? `Allowed. Bots may always run commands on ${computer.name}`
    : saved
      ? "Allowed. Saved to your rules"
      : "Allowed";
};

// What an action is done with, all of it there to read before allowing it: a
// command as it is written, and what is long scrolling in its place.
const Inputs = ({ inputs }: Pick<Approval, "inputs">) => (
  <dl className="approval-inputs">
    {inputs.map(({ label, value }, index) =>
      isCode(label) ? (
        <div className="approval-code" key={index}>
          <dt className={inputs.length === 1 ? "sr-only" : undefined}>
            {label}
          </dt>
          <dd>{value}</dd>
        </div>
      ) : (
        <div className="approval-input" key={index}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ),
    )}
  </dl>
);

// An action a bot asks leave for: what it is and is done with, why it is
// asked, and the user's answers; then, in short, what came of it.
export const ApprovalCard = ({
  bot,
  card: { choice, data, id, state },
  decide,
  deciding,
  hold,
}: CardProps<Approval>) => {
  const { action, allow, computer, inputs, rule, saved, until, warning, why } =
    data;
  const [saving, setSaving] = useState(false);
  const allowNext = async () => {
    setSaving(true);
    try {
      await approvals.call("allowNext", { cardId: id }, bot.id);
    } catch (error) {
      toastError(messageOf(error));
    }
    await refresh(botKey(bot.id));
    setSaving(false);
  };
  const ruleHint = allow ? `Saves the rule “${allow}”` : null;

  if (state === "done") {
    const expired = choice === "expired";
    return (
      <CardFrame
        actions={
          expired && allow && !rule && !saved ? (
            <CardAction
              deciding={saving}
              hint={ruleHint}
              hold={hold}
              onClick={() => void allowNext()}
              quiet
            >
              Always allow next time
            </CardAction>
          ) : null
        }
      >
        {action}
        <div className="approval-note">
          {outcomeOf(data, choice)}
          {expired && saved ? ". Saved to your rules" : null}
        </div>
      </CardFrame>
    );
  }

  const answer = (
    name: string,
    choose: string,
    { hint, quiet = true }: { hint?: string | null; quiet?: boolean } = {},
  ) => (
    <CardAction
      deciding={deciding}
      hint={hint}
      hold={hold}
      onClick={() => decide(choose)}
      quiet={quiet}
    >
      {name}
    </CardAction>
  );
  return (
    <CardFrame
      actions={
        computer ? (
          <>
            {answer("Never", "never", {
              hint: `Stops all commands on ${computer.name}`,
            })}
            {answer("Deny once", "deny")}
            {answer("Always allow", "always", {
              hint: `Stops asking before every command on ${computer.name}`,
            })}
            {answer("Allow once", "once", { quiet: false })}
          </>
        ) : rule ? (
          <>
            {answer("Not now", "deny")}
            {answer("Allow", "once", { quiet: false })}
          </>
        ) : (
          <>
            {answer("Deny", "deny")}
            {allow
              ? answer("Always allow", "always", { hint: ruleHint })
              : null}
            {answer(allow ? "Allow once" : "Allow", "once", { quiet: false })}
          </>
        )
      }
    >
      <div className="approval-action">{action}</div>
      {inputs.length ? <Inputs inputs={inputs} /> : null}
      {why ? <p className="approval-why">{why}</p> : null}
      {computer ? (
        <p className="approval-why">
          You're asked before every command on {computer.name}.
        </p>
      ) : null}
      {rule ? (
        <div className="approval-rule">
          <p className="approval-why">Your rule asks first: “{rule.text}”</p>
          <Button
            onClick={() => openSettings(ruleAnchor(rule.id))}
            size="xs"
            variant="outline"
          >
            Edit rule
          </Button>
        </div>
      ) : null}
      {warning ? (
        <p className="approval-warning">
          <TriangleAlert aria-hidden size={14} strokeWidth={1.75} />
          {warnings[warning]}
        </p>
      ) : null}
      {until ? (
        <p className="approval-note">Closes at {timeOf(until)}</p>
      ) : null}
    </CardFrame>
  );
};
