import { useSyncExternalStore } from "react";

// A value the window keeps for as long as it is open, read and set from
// anywhere in it.
export const cell = <T>(value: T) => {
  const listeners = new Set<() => void>();
  const get = () => value;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    get,
    set: (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
};

// One kept across launches too, under `key`.
export const rememberedCell = <T>(key: string, fallback: T) => {
  let value = fallback;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) value = JSON.parse(saved) as T;
  } catch {
    // What was kept can't be read: start over.
  }
  const kept = cell(value);
  return {
    ...kept,
    set: (next: T) => {
      localStorage.setItem(key, JSON.stringify(next));
      kept.set(next);
    },
  };
};
