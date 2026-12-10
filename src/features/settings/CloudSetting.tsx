import { useId, useState, type FormEvent } from "react";

import type { RuntimeState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SettingField } from "./SettingField";
import { SettingRow } from "./SettingRow";

// What turns the user's cloud on: an invite, and the Anthropic API key bots
// run on there. Another key alone for one that is on (`onDone`).
const CloudForm = ({ onDone }: { onDone?: () => void }) => {
  const ids = { invite: useId(), key: useId(), problem: useId() };
  const [invite, setInvite] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = !busy && Boolean(key.trim() && (onDone || invite.trim()));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    (onDone
      ? bridge.changeCloudKey(key.trim())
      : bridge.turnOnCloud(invite.trim(), key.trim())
    )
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
      {onDone ? null : (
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
      )}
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
        <Button disabled={!ready} size="sm" type="submit">
          <Spinner spinning={busy} />
          {onDone ? "Save" : "Turn on"}
        </Button>
      </div>
    </form>
  );
};

// The user's Multibots Cloud, a server of theirs on the internet
// (relay/src/cloud.ts), for all the computers that share their pairing code.
export const CloudSetting = ({
  state: { cloud, hosts },
}: {
  state: Pick<RuntimeState, "cloud" | "hosts">;
}) => {
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (cloud === "off") return <CloudForm />;
  // Why it can't be turned off now.
  const kept =
    cloud === "offline"
      ? "Multibots Cloud can't be reached now"
      : hosts.some((host) => host.server && !host.cloud)
        ? null
        : "Turn on server mode on one of your computers first, so it keeps your bots";
  const turnOff = async () => {
    if (
      kept ||
      busy ||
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
            <Hint label={kept}>
              <Button
                aria-disabled={kept !== null || busy || undefined}
                onClick={() => void turnOff()}
                size="sm"
                variant="destructive"
              >
                <Spinner spinning={busy} />
                Turn off
              </Button>
            </Hint>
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
