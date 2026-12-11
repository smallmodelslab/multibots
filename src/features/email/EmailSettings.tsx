import { useId, useState, type FormEvent } from "react";

import {
  longestName,
  nameFault,
  type EmailCommands,
} from "../../shared/features/email";
import { featureClient, messageOf } from "../data";
import { SettingRow } from "../settings/SettingRow";
import { SettingsSection } from "../settings/SettingsSection";
import { CopyMessage } from "../shell/CopyMessage";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

const email = featureClient<EmailCommands>("email");

// Claims the address, which is for good.
const ClaimForm = ({
  closed,
  domain,
  unreached,
}: {
  // There is no domain for addresses yet.
  closed: boolean;
  domain: string | null;
  unreached: string | null;
}) => {
  const ids = { name: useId(), problem: useId() };
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const fault = nameFault(name);
  const hold = closed ? "Email addresses aren't open yet" : fault;
  const problem = failure ?? (name && fault) ?? unreached;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (hold || busy) return;
    setBusy(true);
    setFailure(null);
    email
      .call("claim", { name })
      .catch((error: unknown) => setFailure(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <form className="setting" onSubmit={submit}>
      <div className="setting-row">
        <label className="setting-label" htmlFor={ids.name}>
          Choose a name
        </label>
        <div className="setting-detail flex items-center gap-1.5">
          <Input
            aria-describedby={problem ? ids.problem : undefined}
            autoCapitalize="none"
            autoComplete="off"
            className="max-w-48"
            disabled={busy || closed}
            id={ids.name}
            maxLength={longestName}
            onChange={(event) => {
              setName(event.currentTarget.value.trim().toLowerCase());
              setFailure(null);
            }}
            spellCheck={false}
            value={name}
          />
          {domain ? <span className="truncate">@{domain}</span> : null}
        </div>
        <div className="setting-action">
          <Hint label={hold}>
            <Button
              disabled={hold !== null || busy}
              focusableWhenDisabled
              size="sm"
              type="submit"
            >
              <Spinner spinning={busy} />
              Create address
            </Button>
          </Hint>
        </div>
      </div>
      {problem ? (
        <p className="m-0 pb-3 text-destructive" id={ids.problem} role="alert">
          {problem}
        </p>
      ) : null}
    </form>
  );
};

// The email address of the user's bots, once they claimed one.
export default function EmailSettings() {
  const state = email.use("state", null);
  const address = state?.address;
  return (
    <SettingsSection
      note={
        address
          ? `Your bots receive, read, search and send mail here, and at its aliases, such as ${address.replace("@", "+receipts@")}.`
          : "One address for all your bots to receive and send mail at. It can't be changed later."
      }
      title="Email"
    >
      {address ? (
        <SettingRow
          action={<CopyMessage message={address} />}
          detail={<span className="select-all">{address}</span>}
          label="Address"
        />
      ) : (
        <ClaimForm
          closed={Boolean(state && !state.domain && !state.error)}
          domain={state?.domain ?? null}
          unreached={state?.error ?? null}
        />
      )}
    </SettingsSection>
  );
}
