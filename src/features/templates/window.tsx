import { lazy, useSyncExternalStore } from "react";

import type { WindowFeature } from "../feature";
import { openBot } from "../open";

const AddDialog = lazy(() => import("./AddDialog"));

// The shared bot a link opened, until its dialog closes; each opening a new
// one, so a link followed twice asks twice.
let opened: { key: string; id: string } | null = null;
const listeners = new Set<() => void>();
const show = (next: typeof opened) => {
  opened = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

// Sharing a bot as a copy (src/runtime/features/templates.ts): a section in its
// details, the card it is shared from, and the dialog that adds one someone
// shared, from its page on multibots.ca.
export const templatesWindow: WindowFeature = {
  Always: () => {
    const shown = useSyncExternalStore(subscribe, () => opened);
    return shown ? (
      <AddDialog
        botId={shown.key}
        id={shown.id}
        key={shown.key}
        onClosed={() => show(null)}
        onMultibot={openBot}
      />
    ) : null;
  },
  cards: { template: lazy(() => import("./TemplateCard")) },
  details: [{ Section: lazy(() => import("./ShareSection")), tab: "details" }],
  links: {
    template: (params) =>
      show({ id: params.get("id") ?? "", key: crypto.randomUUID() }),
  },
  name: "templates",
};
