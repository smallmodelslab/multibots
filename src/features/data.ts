import { useCallback, useSyncExternalStore } from "react";

import type {
  Bot,
  BotDetail,
  Commands,
  CommandName,
  ResultOf,
} from "@wrkrsh/multibots-runtime";
import type { AppState, Bridge, RuntimeStatus } from "../shared/bridge";
import {
  botKey,
  botsKey,
  createStore,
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

export const call = <K extends CommandName>(
  command: { type: K } & Commands[K]["args"],
) => bridge.call(command);

// What every view reads, loaded from the servers.
const store = createStore((key) => {
  const [kind, botId] = keyParts(key);
  return kind === "bots"
    ? call({ type: "bots.list" })
    : kind === "whiteboard"
      ? call({ botId, type: "whiteboard.get" })
      : call({ botId, type: "bot.get" });
});
export const { patch, refresh } = store;
export { botKey, botsKey };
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

// Every bot, oldest first; null until they are known.
export const useBots = () => useEntry<Bot[]>(botsKey) ?? null;

// Why the bots could not be read, while none are known yet.
const watchBots = (listener: () => void) => store.watch(botsKey, listener);
export const useBotsFailure = () =>
  useSyncExternalStore(watchBots, () => {
    const failure = store.failure(botsKey);
    return failure ? messageOf(failure.error) : null;
  });

export const useBotDetail = (botId: string | null) =>
  useEntry<BotDetail | null>(botId ? botKey(botId) : null);

export const useWhiteboard = (botId: string) =>
  useEntry<ResultOf<"whiteboard.get">>(whiteboardKey(botId));
