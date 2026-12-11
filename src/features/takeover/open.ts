import { useSyncExternalStore } from "react";

import type { Host } from "@wrkrsh/multibots-runtime";

// The screen open over the window, of a computer a bot uses: opened from the
// bot's card or its details, and open until the user is done or closes it,
// wherever they came from goes meanwhile.
export type OpenScreen = {
  // Which opening it is.
  id: number;
  botId: string;
  // As it was then: one that goes away is no longer among the hosts.
  host: Host;
  // The card whose step it was opened for, else null.
  cardId: string | null;
  // The user has it, or is getting it, rather than watching.
  taking: boolean;
};

let open: OpenScreen | null = null;
let opened = 0;
const listeners = new Set<() => void>();
const show = (next: OpenScreen | null) => {
  open = next;
  for (const listener of listeners) listener();
};

export const openScreen = (screen: Omit<OpenScreen, "id">) =>
  show({ ...screen, id: (opened += 1) });
export const takeOpenScreen = () => open && show({ ...open, taking: true });
export const closeScreen = () => show(null);

export const useOpenScreen = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
