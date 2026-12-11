import { Plus } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { can, type Host } from "@wrkrsh/multibots-runtime";
import type { NewConnector } from "../../shared/features/connectors";
import { messageOf, useAppState } from "../data";
import { SettingField } from "../settings/SettingField";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Tabs } from "../ui/tabs";
import { connectors, disconnect, openSignIn } from "./connectors";
import "./connectors.css";

// The computer a command added here runs on: the one that takes what this
// window asks of no bot (src/runtime/route.ts). Multibots Cloud runs none.
const runsOn = (hosts: Host[]) => {
  const servers = hosts.filter(
    (host) => host.server && host.online && can(host, "connectors"),
  );
  return (
    servers.find(({ self }) => self) ?? servers.find(({ cloud }) => !cloud)
  );
};

const types = [
  ["remote", "Remote server"],
  ["command", "Command"],
] as const;

type Header = { name: string; value: string };

const ConnectorForm = ({
  onAdded,
  onClose,
}: {
  onAdded: () => void;
  onClose: () => void;
}) => {
  const ids = {
    args: useId(),
    command: useId(),
    id: useId(),
    name: useId(),
    secret: useId(),
    url: useId(),
  };
  const problemId = useId();
  const server = runsOn(useAppState()?.hosts ?? []);
  const [type, setType] = useState<NewConnector["type"]>("remote");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState<Header[]>([]);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The check under way. Cancel can't stop it, so what comes of it is
  // removed again.
  const attempt = useRef<object | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  const missing = [
    name.trim() ? null : "a name",
    type === "remote"
      ? url.trim()
        ? null
        : "a server URL"
      : command.trim()
        ? null
        : "a command",
  ].filter((each) => each !== null);
  const blocked =
    type === "command" && !server
      ? "Turn on a computer that runs your bots: Multibots Cloud can't run commands"
      : missing.length
        ? `Enter ${missing.join(" and ")} first`
        : null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || blocked) return;
    const checking = {};
    attempt.current = checking;
    setBusy(true);
    setProblem(null);
    cancelButton.current?.focus();
    try {
      const added = await connectors.call(
        "add",
        type === "remote"
          ? {
              clientId: clientId.trim(),
              clientSecret: clientId.trim() ? clientSecret.trim() : "",
              headers: headers
                .map((header) => ({
                  name: header.name.trim(),
                  value: header.value.trim(),
                }))
                .filter((header) => header.name || header.value),
              name: name.trim(),
              type,
              url: url.trim(),
            }
          : {
              args: args.split(/\r?\n/).filter((each) => each.trim()),
              command: command.trim(),
              name: name.trim(),
              type,
            },
      );
      if (attempt.current !== checking) return void disconnect(added.id);
      void openSignIn(added.id, added.signIn);
      onAdded();
    } catch (error) {
      if (attempt.current !== checking) return;
      setBusy(false);
      setProblem(messageOf(error));
    }
  };
  const cancel = () => {
    attempt.current = null;
    onClose();
  };
  // A field's value, with what went wrong before gone once it changes.
  const field = (value: string, change: (value: string) => void) => ({
    autoComplete: "off",
    disabled: busy,
    onChange: (event: { currentTarget: { value: string } }) => {
      change(event.currentTarget.value);
      setProblem(null);
    },
    spellCheck: false,
    value,
  });
  const changeHeader = (index: number, change: Partial<Header>) =>
    setHeaders((last) =>
      last.map((each, at) => (at === index ? { ...each, ...change } : each)),
    );
  return (
    <form
      aria-describedby={problem ? problemId : undefined}
      aria-label="Add a custom connector"
      className="settings-card connector-form"
      onKeyDown={(event) => {
        if (event.key === "Escape") cancel();
      }}
      onSubmit={(event) => void submit(event)}
    >
      <div>
        <SettingField id={ids.name} label="Name">
          <Input autoFocus id={ids.name} {...field(name, setName)} />
        </SettingField>
        <div className="setting-row">
          <div className="setting-label">Type</div>
          <div className="setting-detail">
            <Tabs
              onChange={(next) => {
                if (busy) return;
                setType(next);
                setProblem(null);
              }}
              tabs={types}
              value={type}
            />
          </div>
        </div>
        {type === "remote" ? (
          <>
            <SettingField id={ids.url} label="Server URL">
              <Input
                id={ids.url}
                placeholder="https://example.com/mcp"
                {...field(url, setUrl)}
              />
            </SettingField>
            <div className="setting-row connector-lines">
              <div className="setting-label">Headers</div>
              <div className="setting-detail">
                {headers.map((header, index) => (
                  <div className="connector-header" key={index}>
                    <Input
                      aria-label="Header name"
                      autoFocus
                      placeholder="Name"
                      {...field(header.name, (next) =>
                        changeHeader(index, { name: next }),
                      )}
                    />
                    <Input
                      aria-label="Header value"
                      placeholder="Value"
                      type="password"
                      {...field(header.value, (next) =>
                        changeHeader(index, { value: next }),
                      )}
                    />
                    <Hint label="Remove">
                      <button
                        aria-label="Remove header"
                        className="icon-button"
                        disabled={busy}
                        onClick={() =>
                          setHeaders((last) =>
                            last.filter((_, at) => at !== index),
                          )
                        }
                        type="button"
                      >
                        <CloseIcon />
                      </button>
                    </Hint>
                  </div>
                ))}
                <Button
                  className="-ml-2.5 text-muted-foreground"
                  disabled={busy}
                  onClick={() =>
                    setHeaders((last) => [...last, { name: "", value: "" }])
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Plus aria-hidden />
                  Add header
                </Button>
              </div>
            </div>
            <SettingField id={ids.id} label="Client ID">
              <Input
                id={ids.id}
                placeholder="Optional"
                {...field(clientId, setClientId)}
              />
            </SettingField>
            {clientId.trim() ? (
              <SettingField id={ids.secret} label="Client secret">
                <Input
                  id={ids.secret}
                  placeholder="Optional"
                  type="password"
                  {...field(clientSecret, setClientSecret)}
                />
              </SettingField>
            ) : null}
          </>
        ) : (
          <>
            <SettingField id={ids.command} label="Command">
              <Input
                id={ids.command}
                placeholder="npx"
                {...field(command, setCommand)}
              />
            </SettingField>
            <div className="setting-row connector-lines">
              <label className="setting-label" htmlFor={ids.args}>
                Arguments
              </label>
              <div className="setting-detail">
                <textarea
                  className="connector-args"
                  id={ids.args}
                  placeholder="One per line"
                  rows={2}
                  {...field(args, setArgs)}
                />
              </div>
            </div>
          </>
        )}
        <div className="connector-foot">
          {problem ? (
            <p className="m-0 text-destructive" id={problemId} role="alert">
              {problem}
            </p>
          ) : type === "command" && server ? (
            <p className="m-0 text-muted-foreground">Runs on {server.name}</p>
          ) : null}
          <div className="connector-actions">
            <Button
              onClick={cancel}
              ref={cancelButton}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <Hint label={blocked}>
              <Button
                disabled={busy || blocked !== null}
                focusableWhenDisabled
                size="sm"
                type="submit"
              >
                <Spinner spinning={busy} />
                Add
              </Button>
            </Hint>
          </div>
        </div>
      </div>
    </form>
  );
};

// The last row of the Plugins page, which stays in reach as the apps scroll:
// it opens a form in its place.
export const AddConnector = ({ onAdded }: { onAdded: () => void }) => {
  const [adding, setAdding] = useState(false);
  return (
    <div className="connector-add">
      {adding ? (
        <ConnectorForm
          onAdded={() => {
            setAdding(false);
            onAdded();
          }}
          onClose={() => setAdding(false)}
        />
      ) : (
        <Button
          className="w-full text-muted-foreground"
          onClick={() => setAdding(true)}
          variant="ghost"
        >
          <Plus aria-hidden />
          Add a custom connector
        </Button>
      )}
    </div>
  );
};
