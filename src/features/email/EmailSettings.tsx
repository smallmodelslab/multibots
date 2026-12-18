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
  loading,
  unreached,
}: {
  // Why they can't claim one now.
  closed: string | null;
  domain: string | null;
  // It isn't known yet whether they have an address.
  loading: boolean;
  unreached: string | null;
}) => {
  const ids = { name: useId(), problem: useId() };
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The name was left as it is, so what is wrong with it is said.
  const [left, setLeft] = useState(false);
  const fault = nameFault(name);
  const hold = loading ? "Loading…" : (closed ?? fault);
  const problem = failure ?? (left && name && fault ? fault : unreached);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLeft(true);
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
            disabled={busy || closed !== null || loading}
            id={ids.name}
            maxLength={longestName}
            onBlur={() => setLeft(true)}
            onChange={(event) => {
              setName(event.currentTarget.value.trim().toLowerCase());
              setFailure(null);
              setLeft(false);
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

// Links an address at a domain of the user's own that Resend receives and
// sends for, in place of claiming one.
// Links an address at Resend, or gives the one linked (`linked`) a new key.
const ResendForm = ({ linked }: { linked?: string }) => {
  const ids = { address: useId(), key: useId(), problem: useId() };
  const [typed, setAddress] = useState("");
  const address = linked ?? typed;
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const hold = !address.includes("@")
    ? "Type an address at your Resend domain"
    : !key.trim()
      ? "Paste a Resend API key with full access"
      : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (hold || busy) return;
    setBusy(true);
    setProblem(null);
    email
      .call("linkResend", { address, key })
      .then(() => setKey(""))
      .catch((error: unknown) => setProblem(messageOf(error)))
      .finally(() => setBusy(false));
  };
  const changed = () => setProblem(null);
  return (
    <SettingsSection
      note={
        linked
          ? "If you replace its API key in Resend, paste the new one here."
          : "Or use an address at your own domain: Resend receives and sends its mail, on your API key."
      }
      title="Resend"
    >
      <form className="setting" onSubmit={submit}>
        {linked ? null : (
          <div className="setting-row">
            <label className="setting-label" htmlFor={ids.address}>
              Address
            </label>
            <div className="setting-detail">
              <Input
                autoCapitalize="none"
                autoComplete="off"
                className="max-w-64"
                disabled={busy}
                id={ids.address}
                onChange={(event) => {
                  setAddress(event.currentTarget.value.trim().toLowerCase());
                  changed();
                }}
                placeholder="bots@example.com"
                spellCheck={false}
                value={address}
              />
            </div>
          </div>
        )}
        <div className="setting-row">
          <label className="setting-label" htmlFor={ids.key}>
            API key
          </label>
          <div className="setting-detail">
            <Input
              aria-describedby={problem ? ids.problem : undefined}
              autoComplete="off"
              className="max-w-64"
              disabled={busy}
              id={ids.key}
              onChange={(event) => {
                setKey(event.currentTarget.value);
                changed();
              }}
              type="password"
              value={key}
            />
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
                {linked ? "Replace" : "Link"}
              </Button>
            </Hint>
          </div>
        </div>
        {problem ? (
          <p
            className="m-0 pb-3 text-destructive"
            id={ids.problem}
            role="alert"
          >
            {problem}
          </p>
        ) : null}
      </form>
    </SettingsSection>
  );
};

// The email address of the user's bots, once they claimed one.
export default function EmailSettings() {
  const state = email.use("state", null);
  const failure = email.useFailure("state", null);
  const address = state?.address;
  return (
    <>
      <SettingsSection
        note={
          address
            ? `Your bots receive, read, search and send mail here${state.resend ? ", through your Resend account," : ""} and at its aliases, such as ${address.replace("@", "+receipts@")}.`
            : "One address for all your bots to receive and send mail at. It can't be changed later."
        }
        title="Email"
      >
        {address ? (
          <SettingRow
            action={<CopyMessage message={address} variant="outline" />}
            detail={<span className="select-all">{address}</span>}
            label="Address"
          />
        ) : (
          <ClaimForm
            closed={state?.closed ?? null}
            domain={state?.domain ?? null}
            loading={!state && !failure}
            unreached={state?.error ?? (state ? null : failure)}
          />
        )}
      </SettingsSection>
      {state && !address ? <ResendForm /> : null}
      {address && state.resend ? <ResendForm linked={address} /> : null}
    </>
  );
}
