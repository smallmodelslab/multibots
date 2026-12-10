import { useId, useState, type FormEvent } from "react";

import type { RuntimeState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SettingField } from "./SettingField";
import { SettingRow } from "./SettingRow";

// An invite and the Anthropic API key bots run on there: what turns the
// user's cloud on, or gives the one they have another key.
const CloudForm = ({ onDone }: { onDone?: () => void }) => {
  const ids = { invite: useId(), key: useId(), problem: useId() };
  const [invite, setInvite] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !invite.trim() || !key.trim()) return;
    setBusy(true);
    setProblem(null);
    bridge
      .turnOnCloud(invite.trim(), key.trim())
      .then(
        () => onDone?.(),
        (error: unknown) => setProblem(messageOf(error)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <form
      aria-describedby={problem ? ids.problem : undefined}
      className="setting pb-2"
      onSubmit={submit}
    >
      <SettingField id={ids.invite} label="Invite code">
        <Input
          autoComplete="off"
          disabled={busy}
          id={ids.invite}
          onChange={(event) => {
            setInvite(event.currentTarget.value);
            setProblem(null);
          }}
          spellCheck={false}
          value={invite}
        />
      </SettingField>
      <SettingField id={ids.key} label="Anthropic API key">
        <Input
          autoComplete="off"
          disabled={busy}
          id={ids.key}
          onChange={(event) => {
            setKey(event.currentTarget.value);
            setProblem(null);
          }}
          placeholder="sk-ant-…"
          type="password"
          value={key}
        />
      </SettingField>
      {problem ? (
        <p className="m-0 pb-2 text-destructive" id={ids.problem} role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        {onDone ? (
          <Button
            disabled={busy}
            onClick={onDone}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        ) : null}
        <Button
          disabled={busy || !invite.trim() || !key.trim()}
          size="sm"
          type="submit"
        >
          <Spinner spinning={busy} />
          {onDone ? "Save" : "Turn on"}
        </Button>
      </div>
    </form>
  );
};

// The user's Multibots Cloud, a server of theirs on the internet
// (relay/src/cloud.ts), for all the computers that share their pairing code.
export const CloudSetting = ({ cloud }: { cloud: RuntimeState["cloud"] }) => {
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (cloud === "off") return <CloudForm />;
  const turnOff = async () => {
    if (
      !(await confirm({
        action: "Turn off",
        detail:
          "Your bots run only on your computers again. Once one of them has every bot, the cloud deletes its copies, and the files over 10 MB its bots made there.",
        title: "Turn off Multibots Cloud?",
      }))
    )
      return;
    setBusy(true);
    setProblem(null);
    bridge
      .turnOffCloud()
      .catch((error: unknown) => setProblem(messageOf(error)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <SettingRow
        action={
          <>
            {changing ? null : (
              <Button
                disabled={busy}
                onClick={() => setChanging(true)}
                size="sm"
                variant="ghost"
              >
                Change key
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={() => void turnOff()}
              size="sm"
              variant="ghost"
            >
              <Spinner spinning={busy} />
              Turn off
            </Button>
          </>
        }
        detail={
          problem ? (
            <span className="text-destructive" role="alert">
              {problem}
            </span>
          ) : cloud === "online" ? (
            "On, for every computer with your pairing code"
          ) : (
            "Can't be reached now. Trying again."
          )
        }
        label="Status"
      />
      {changing ? <CloudForm onDone={() => setChanging(false)} /> : null}
    </>
  );
};
