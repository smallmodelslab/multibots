import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import type { Plugin } from "@wrkrsh/multibots-runtime";
import type { AppState } from "../../shared/bridge";
import { AddConnector } from "../connectors/AddConnector";
import { connectors, useConnectors } from "../connectors/connectors";
import { ConnectorTile } from "../connectors/ConnectorTile";
import { bridge, messageOf } from "../data";
import { SettingRow } from "../settings/SettingRow";
import { SettingsSection } from "../settings/SettingsSection";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { PlaceholderBar } from "../ui/placeholder";
import { Spinner } from "../ui/spinner";
import { AppTile } from "./AppTile";
import "./plugins.css";

// The apps the user's bots reach: the connectors (../connectors), then, once
// there is a Composio key, the apps this computer's bots reach through it,
// those connected first. Each connects with a sign-in in the browser.

type Catalog = { query: string; plugins: Plugin[]; cursor: string | null };

// What the page last showed, so opening it again shows that at once while
// it asks Composio again.
let shown: { connected: Plugin[]; catalog: Catalog } | null = null;

// The key is kept by the computer whose bots use it, a server.
const ComposioKey = ({ server }: { server: boolean }) => {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !key.trim()) return;
    setBusy(true);
    setProblem(null);
    bridge.setComposioKey(key).catch((error: unknown) => {
      setBusy(false);
      setProblem(messageOf(error));
    });
  };
  return (
    <SettingsSection title="Composio">
      <form className="setting" onSubmit={submit}>
        <div className="setting-row">
          <label className="setting-label" htmlFor={id}>
            API key
          </label>
          <div className="setting-detail">
            <Input
              autoComplete="off"
              disabled={busy || !server}
              id={id}
              onChange={(event) => {
                setKey(event.currentTarget.value);
                setProblem(null);
              }}
              type="password"
              value={key}
            />
          </div>
          <div className="setting-action">
            <Hint
              label={
                server
                  ? null
                  : "Turn on server mode in Settings to use Composio here"
              }
            >
              <Button
                disabled={busy || !key.trim()}
                focusableWhenDisabled={!server}
                size="sm"
                type="submit"
              >
                <Spinner spinning={busy} />
                Save
              </Button>
            </Hint>
          </div>
        </div>
        <p className="m-0 pb-2.5 text-muted-foreground">
          {problem ? (
            <span className="text-destructive" role="alert">
              {problem}
            </span>
          ) : (
            <>
              Connects your bots to apps like Gmail, Slack and GitHub.{" "}
              <a
                className="text-[var(--link)] no-underline hover:underline"
                href="https://platform.composio.dev"
                rel="noreferrer"
                target="_blank"
              >
                Get a key
              </a>
            </>
          )}
        </p>
      </form>
    </SettingsSection>
  );
};

const statusText = {
  connected: "Connected",
  needsReconnecting: "Sign in again",
  notConnected: null,
};

const PlaceholderTiles = ({ count }: { count: number }) => (
  <>
    {Array.from({ length: count }, (_, index) => (
      <div className="plugin" key={index}>
        <div className="plugin-body">
          <span className="plugin-line">
            <PlaceholderBar height={28} round row={index} width={28} />
            <PlaceholderBar height={12} row={index} width="60%" />
          </span>
        </div>
      </div>
    ))}
  </>
);

const NoApps = () => (
  <p className="plugins-note text-muted-foreground">No apps found</p>
);

// Whether an app is one the search names.
const named = (query: string, ...names: string[]) =>
  names.join(" ").toLowerCase().includes(query.trim().toLowerCase());

// Composio's apps, after the connectors in the same grid. One Multibots
// connects itself (`own`) is left to it, unless Composio has it connected.
const ComposioTiles = ({
  alone,
  connecting,
  own,
  search,
}: {
  // No connector is above them.
  alone: boolean;
  connecting: string[];
  own: Set<string>;
  search: string;
}) => {
  const [query, setQuery] = useState("");
  const [connected, setConnected] = useState(shown?.connected ?? null);
  const [catalog, setCatalog] = useState(shown?.catalog ?? null);
  // What went wrong loading each, until it loads.
  const [connectedError, setConnectedError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const loadingMore = useRef(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  // Those connected, again whenever a sign-in starts or ends.
  const signIns = connecting.join(" ");
  useEffect(() => {
    let current = true;
    bridge.plugins({ connected: true, cursor: null, search: "" }).then(
      ({ plugins }) => {
        if (!current) return;
        setConnected(plugins);
        setConnectedError(null);
      },
      (failure: unknown) => current && setConnectedError(messageOf(failure)),
    );
    return () => {
      current = false;
    };
  }, [signIns]);

  useEffect(() => {
    let current = true;
    bridge.plugins({ connected: false, cursor: null, search: query }).then(
      ({ cursor, plugins }) => {
        if (!current) return;
        setCatalog({ cursor, plugins, query });
        setCatalogError(null);
      },
      (failure: unknown) => current && setCatalogError(messageOf(failure)),
    );
    return () => {
      current = false;
    };
  }, [query]);

  useEffect(() => {
    if (connected && catalog && !catalog.query) shown = { catalog, connected };
  }, [catalog, connected]);

  // More load on their own as the end comes near.
  useEffect(() => {
    const node = end.current;
    if (!node || !catalog?.cursor) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || loadingMore.current) return;
        loadingMore.current = true;
        bridge
          .plugins({ connected: false, cursor: catalog.cursor, search: query })
          .then(
            ({ cursor, plugins }) =>
              setCatalog((last) =>
                last === catalog
                  ? { ...last, cursor, plugins: [...last.plugins, ...plugins] }
                  : last,
              ),
            (failure: unknown) => toastError(messageOf(failure)),
          )
          .finally(() => {
            loadingMore.current = false;
          });
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [catalog, query]);

  const connect = (plugin: Plugin) =>
    void bridge
      .connectPlugin(plugin.slug)
      .catch((failure: unknown) => toastError(messageOf(failure)));
  const disconnect = (plugin: Plugin) => {
    setConnected((last) =>
      last ? last.filter((each) => each.slug !== plugin.slug) : last,
    );
    bridge.disconnectPlugin(plugin.slug).catch((failure: unknown) => {
      toastError(messageOf(failure));
      setConnected((last) => (last ? [plugin, ...last] : last));
    });
  };

  const ready = connected && catalog?.query === query;
  const error = connectedError ?? catalogError;
  const slugs = new Set(connected?.map((plugin) => plugin.slug));
  const listed = ready
    ? [
        ...connected.filter(({ name, slug }) => named(query, name, slug)),
        ...catalog.plugins
          .filter(({ slug }) => !slugs.has(slug) && !own.has(slug))
          .map((plugin) => ({ ...plugin, status: "notConnected" as const })),
      ]
    : [];
  return (
    <>
      {error && !ready ? (
        <p className="plugins-note text-destructive">{error}</p>
      ) : !ready ? (
        <PlaceholderTiles count={12} />
      ) : !listed.length && alone ? (
        <NoApps />
      ) : (
        listed.map((plugin) => {
          const text =
            connecting.includes(plugin.slug) && plugin.status !== "connected"
              ? "Finish in your browser"
              : statusText[plugin.status];
          return (
            <AppTile
              key={plugin.slug}
              logo={plugin.logo}
              name={plugin.name}
              onClick={
                plugin.status === "connected" ? null : () => connect(plugin)
              }
              remove={
                slugs.has(plugin.slug)
                  ? { label: "Disconnect", onClick: () => disconnect(plugin) }
                  : null
              }
              status={text ? { text } : null}
            />
          );
        })
      )}
      <div className="plugins-end" ref={end} />
    </>
  );
};

export const Plugins = ({ state }: { state: AppState }) => {
  const { hosts, plugins } = state;
  const list = useConnectors();
  const failure = connectors.useFailure("list", null);
  const [search, setSearch] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const found = list?.filter(({ id, name }) => named(search, name, id));
  const server = Boolean(hosts.find(({ self }) => self)?.server);
  return (
    <div className="pane settings-pane">
      <div className="settings-scroll" ref={scroller}>
        <div className="settings plugins">
          <input
            aria-label="Search apps"
            className="plugins-search"
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Search apps"
            value={search}
          />
          <div className="plugins-grid">
            {found ? (
              found.map((connector) => (
                <ConnectorTile connector={connector} key={connector.id} />
              ))
            ) : failure ? (
              <p className="plugins-note text-destructive">{failure}</p>
            ) : (
              <PlaceholderTiles count={4} />
            )}
            {plugins.composio ? (
              <ComposioTiles
                alone={!found?.length}
                connecting={plugins.connecting}
                own={
                  new Set(
                    list?.filter(({ catalog }) => catalog).map(({ id }) => id),
                  )
                }
                search={search}
              />
            ) : found && !found.length ? (
              <NoApps />
            ) : null}
          </div>
          {plugins.composio ? (
            <SettingsSection title="Composio">
              <SettingRow
                action={
                  <Button
                    onClick={() => {
                      shown = null;
                      void bridge
                        .setComposioKey("")
                        .catch((failure: unknown) =>
                          toastError(messageOf(failure)),
                        );
                    }}
                    size="sm"
                    variant="destructive"
                  >
                    Remove
                  </Button>
                }
                detail="Kept on this computer"
                label="API key"
              />
            </SettingsSection>
          ) : (
            <ComposioKey server={server} />
          )}
          <AddConnector
            onAdded={() => {
              // Where the one added shows.
              setSearch("");
              scroller.current?.scrollTo({ behavior: "smooth", top: 0 });
            }}
          />
        </div>
      </div>
    </div>
  );
};
