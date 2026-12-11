import { useSyncExternalStore } from "react";

import type { PrimaryCommands } from "../../shared/features/primary";
import { featureClient } from "../data";

export const primary = featureClient<PrimaryCommands>("primary");

// Which dialog about the primary bot is open, or was last, so it keeps what it
// shows while it closes: the one that introduces it, or the one that replaces
// it. Opened from the sidebar's row and from a bot's menu, which is gone by
// the time it shows.
export type Asking = { kind: "introduce" | "replace"; open: boolean };
let asking: Asking | null = null;
const listeners = new Set<() => void>();
const set = (next: Asking | null) => {
  asking = next;
  for (const listener of listeners) listener();
};
export const ask = (kind: Asking["kind"]) => set({ kind, open: true });
export const close = () => asking && set({ ...asking, open: false });
export const useAsking = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asking,
  );
