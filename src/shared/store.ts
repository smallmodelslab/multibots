import { sharedId, type Change } from "@wrkrsh/multibots-runtime";

// What a window reads of the bots, cached for the window's life so moving
// between views never shows a reload. Each entry loads once it is first
// watched and again whenever a server says it changed. The desktop's window
// and the phone share it, each loading over its own way to the servers.

export const botsKey = "bots";
export const botKey = (botId: string) => `bot:${botId}`;
export const whiteboardKey = (botId: string) => `whiteboard:${botId}`;

// What a feature answers a command of its own: about a bot, or with none
// about them all, as it keeps in the folder they share.
export const featureKey = (
  feature: string,
  name: string,
  botId: string | null,
  input?: unknown,
) =>
  `feature:${botId ?? sharedId}:${feature}:${name}:${JSON.stringify(input ?? null)}`;

// A key's kind and bot, and for a feature's its name.
export const keyParts = (key: string) =>
  key.split(":", 3) as [
    "bots" | "bot" | "whiteboard" | "feature",
    string,
    string,
  ];

// What a feature's key asks.
export const featureAsk = (key: string) => {
  const [, botId, feature, name] = key.split(":", 4) as string[];
  const asked = `feature:${botId}:${feature}:${name}:`.length;
  return {
    feature: feature!,
    input: JSON.parse(key.slice(asked)) as unknown,
    name: name!,
    ...(botId !== sharedId && { botId }),
  };
};

type Entry = {
  value: unknown;
  loaded: boolean;
  // Why the last load failed, until one succeeds or the servers change.
  failure: { error: unknown } | null;
  loading: Promise<void> | null;
  // The load asked for while one was under way, once that one ends.
  again: Promise<void> | null;
  listeners: Set<() => void>;
};

export const createStore = (load: (key: string) => Promise<unknown>) => {
  const entries = new Map<string, Entry>();

  const notify = (entry: Entry) => {
    for (const listener of entry.listeners) listener();
  };

  // Loads an entry again from the servers, such as after a change it showed
  // ahead of them failed. Settles once that load has.
  const refresh = (key: string): Promise<void> => {
    const entry = entries.get(key);
    if (!entry) return Promise.resolve();
    if (entry.loading) {
      entry.again ??= entry.loading.then(() => {
        entry.again = null;
        return refresh(key);
      });
      return entry.again;
    }
    entry.loading = load(key)
      .then(
        (value) => {
          entry.value = value;
          entry.loaded = true;
          entry.failure = null;
        },
        (error: unknown) => {
          entry.failure = { error };
          console.error(`Loading ${key} failed:`, error);
        },
      )
      .finally(() => {
        entry.loading = null;
        notify(entry);
      });
    return entry.loading;
  };

  const watch = (key: string, listener: () => void) => {
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        again: null,
        failure: null,
        listeners: new Set(),
        loaded: false,
        loading: null,
        value: undefined,
      };
      entries.set(key, entry);
    }
    entry.listeners.add(listener);
    if (!entry.loaded && !entry.loading) void refresh(key);
    return () => void entry.listeners.delete(listener);
  };

  const get = (key: string) => entries.get(key)?.value;

  // Why an entry's last load failed, what it showed before kept.
  const failure = (key: string) => entries.get(key)?.failure ?? null;

  // Whether an entry has loaded, or failed to.
  const settled = (key: string) => {
    const entry = entries.get(key);
    return Boolean(entry && (entry.loaded || entry.failure));
  };

  // Changes a cached value at once, ahead of what the servers will say.
  const patch = <T>(key: string, change: (value: T) => T) => {
    const entry = entries.get(key);
    if (!entry?.loaded) return;
    entry.value = change(entry.value as T);
    notify(entry);
  };

  // A bot's whiteboard changing reloads only it, and what a feature answers
  // about it, or about them all, only that, and only what a view shows now:
  // the rest of it is let go, to load when next shown. Anything else of a
  // bot's reloads it and the list of bots, and of which there are,
  // everything, whose failures, as with no server online, no longer hold.
  const changed = ({ botId, feature, whiteboard }: Change) => {
    if (!botId)
      for (const entry of entries.values())
        if (entry.failure) {
          entry.failure = null;
          notify(entry);
        }
    const featured = feature !== undefined || botId === sharedId;
    if (!whiteboard && !featured) void refresh(botsKey);
    for (const key of entries.keys()) {
      const [kind, bot, named] = keyParts(key);
      if (kind === "bots") continue;
      if (
        botId &&
        (bot !== botId ||
          (kind === "feature"
            ? !featured || (feature !== undefined && named !== feature)
            : featured || (kind === "whiteboard") !== !!whiteboard))
      )
        continue;
      if (kind === "feature" && !entries.get(key)!.listeners.size)
        entries.delete(key);
      else void refresh(key);
    }
  };

  return { changed, failure, get, patch, refresh, settled, watch };
};
