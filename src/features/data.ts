import { useCallback, useSyncExternalStore } from "react";

import {
  can,
  featuresHold,
  type Bot,
  type BotDetail,
  type Commands,
  type CommandName,
  type FeatureCommands,
  type ResultOf,
} from "@wrkrsh/multibots-runtime";
import type { AppState, Bridge, RuntimeStatus } from "../shared/bridge";
import {
  botKey,
  botsKey,
  createStore,
  featureAsk,
  featureKey,
  keyParts,
  whiteboardKey,
} from "../shared/store";

declare global {
  interface Window {
    multibots: Bridge;
  }
}

export const bridge = window.multibots;

// What went wrong, without what Electron says around it.
export const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );

// What a feature is asked goes only through a runtime that knows features.
export const call = <K extends CommandName>(
  command: { type: K } & Commands[K]["args"],
) => {
  const hold =
    command.type === "feature" ? featuresHold(state?.hosts ?? []) : null;
  return hold
    ? Promise.reject<ResultOf<K>>(new Error(hold))
    : bridge.call(command);
};

// What every view reads, loaded from the servers.
const store = createStore((key) => {
  const [kind, botId] = keyParts(key);
  return kind === "bots"
    ? call({ type: "bots.list" })
    : kind === "whiteboard"
      ? call({ botId, type: "whiteboard.get" })
      : kind === "feature"
        ? call({ ...featureAsk(key), type: "feature" })
        : call({ botId, type: "bot.get" });
});
export const { patch, refresh } = store;
export { botKey, botsKey, featureKey };
bridge.onChange(store.changed);

const useEntry = <T>(key: string | null) => {
  const subscribe = useCallback(
    (listener: () => void) => (key ? store.watch(key, listener) : () => {}),
    [key],
  );
  return useSyncExternalStore(subscribe, () =>
    key ? (store.get(key) as T | undefined) : undefined,
  );
};

let state: AppState | null = null;
const stateListeners = new Set<() => void>();
// The servers online, by id: the bots are read anew whenever they change,
// such as when the first comes.
const serversOf = (hosts: AppState["hosts"] = []) =>
  hosts
    .filter((host) => host.server)
    .map((host) => host.id)
    .sort()
    .join(" ");
const setState = (next: AppState) => {
  const changed = serversOf(state?.hosts) !== serversOf(next.hosts);
  state = next;
  if (changed) store.changed({ botId: null });
  for (const listener of stateListeners) listener();
};
bridge.onState(setState);

// How the app is getting the runtime going; the state comes once it is.
let runtime: RuntimeStatus = { step: "connecting" };
const runtimeListeners = new Set<() => void>();
const setRuntime = (next: RuntimeStatus) => {
  runtime = next;
  if (next.step === "connected") {
    store.changed({ botId: null });
    void bridge.state().then(setState);
  }
  for (const listener of runtimeListeners) listener();
};
void bridge.runtime().then(setRuntime);
bridge.onRuntime(setRuntime);

export const useRuntime = () =>
  useSyncExternalStore(
    (listener) => {
      runtimeListeners.add(listener);
      return () => runtimeListeners.delete(listener);
    },
    () => runtime,
  );

export const useAppState = () =>
  useSyncExternalStore(
    (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    () => state,
  );

// Why what a feature keeps for all the bots can't be asked or changed now;
// null when it can. Any server that has the feature answers.
export const useFeatureHold = (feature: string) => {
  const hosts = useAppState()?.hosts ?? [];
  const servers = hosts.filter((host) => host.server && host.online);
  return (
    featuresHold(hosts) ??
    (servers.some((server) => can(server, feature))
      ? null
      : servers[0]
        ? `Update Multibots on ${servers[0].name} first.`
        : "None of your Multibots servers is online.")
  );
};

// Every bot, oldest first; null until they are known.
export const useBots = () => useEntry<Bot[]>(botsKey) ?? null;

// Why an entry could not be read the last time.
const useFailure = (key: string) => {
  const subscribe = useCallback(
    (listener: () => void) => store.watch(key, listener),
    [key],
  );
  return useSyncExternalStore(subscribe, () => {
    const failure = store.failure(key);
    return failure ? messageOf(failure.error) : null;
  });
};
export const useBotsFailure = () => useFailure(botsKey);

export const useBotDetail = (botId: string | null) =>
  useEntry<BotDetail | null>(botId ? botKey(botId) : null);

export const useWhiteboard = (botId: string) =>
  useEntry<ResultOf<"whiteboard.get">>(whiteboardKey(botId));

// A feature's commands, as its window asks them, about a bot or about none:
// `call` asks one now, of the server `hostId` names when given, and `use`
// shows what one answers, asked again whenever its server says that changed;
// undefined until it is known, which `useSettled` says it is, or that it could
// not be had. `useFailure` says why it could not be read the last time, and
// `refresh` asks again.
export const featureClient = <C extends FeatureCommands>(feature: string) => ({
  refresh: <K extends keyof C & string>(
    name: K,
    input: C[K]["input"],
    botId?: string,
  ) => refresh(featureKey(feature, name, botId ?? null, input)),
  call: <K extends keyof C & string>(
    name: K,
    input: C[K]["input"],
    botId?: string,
    hostId?: string,
  ) =>
    call({ botId, feature, hostId, input, name, type: "feature" }) as Promise<
      C[K]["result"]
    >,
  use: <K extends keyof C & string>(
    name: K,
    input: C[K]["input"],
    botId?: string,
  ) =>
    useEntry<C[K]["result"]>(featureKey(feature, name, botId ?? null, input)),
  useFailure: <K extends keyof C & string>(
    name: K,
    input: C[K]["input"],
    botId?: string,
  ) => useFailure(featureKey(feature, name, botId ?? null, input)),
  useSettled: <K extends keyof C & string>(
    name: K,
    input: C[K]["input"],
    botId?: string,
  ) => {
    const key = featureKey(feature, name, botId ?? null, input);
    const subscribe = useCallback(
      (listener: () => void) => store.watch(key, listener),
      [key],
    );
    return useSyncExternalStore(subscribe, () => store.settled(key));
  },
});
