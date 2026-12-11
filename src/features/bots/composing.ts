import { useEffect } from "react";

// The composer of the conversation on screen, for what is elsewhere in the
// window to write in: none while a page shows in its place.
export type Composing = {
  focus: () => void;
  // Adds to what is written, apart from what is there, and puts the caret
  // after it.
  add: (text: string) => void;
  send: () => void;
};

let open: Composing | null = null;
export const composing = () => open;

// Where the focus goes once a dialog opened by a keystroke closes: to the
// composer, unless something else has it by then or another dialog opens.
export const focusComposer = () => {
  const on = document.activeElement;
  const free =
    !on || on === document.body || on.closest("[role=dialog]:not([data-open])");
  if (free && !document.querySelector("[role=dialog][data-open]"))
    composing()?.focus();
  return false;
};

export const useComposing = (composer: Composing) =>
  useEffect(() => {
    open = composer;
    return () => {
      if (open === composer) open = null;
    };
  });
