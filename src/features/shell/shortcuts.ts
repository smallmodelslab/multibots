import { useEffect, useRef } from "react";

import { bridge } from "../data";
import type { Action, ActionAt } from "../feature";

const mac = bridge.platform === "darwin";

type Keys = {
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  key: string;
};

const parse = (keys: string): Keys => {
  // The key itself may be a +.
  const [, names, key] = /^(.*\+)?(.+)$/.exec(keys)!;
  const held = new Set(names?.split("+"));
  return {
    alt: held.has("alt"),
    ctrl: held.has("ctrl") || (!mac && held.has("mod")),
    key: key!,
    meta: mac && held.has("mod"),
    shift: held.has("shift"),
  };
};

// Where each key is, for those that write something else with Shift or
// Option held, or on a keyboard of another alphabet.
const codes: { [key: string]: string } = {
  ",": "Comma",
  "/": "Slash",
  "[": "BracketLeft",
  "]": "BracketRight",
  down: "ArrowDown",
  enter: "Enter",
  tab: "Tab",
  up: "ArrowUp",
};
const codeOf = (key: string) =>
  codes[key] ??
  (/^[a-z]$/.test(key)
    ? `Key${key.toUpperCase()}`
    : /^\d$/.test(key)
      ? `Digit${key}`
      : undefined);

const pressed = (event: KeyboardEvent, keys: Keys) => {
  if (
    event.altKey !== keys.alt ||
    event.ctrlKey !== keys.ctrl ||
    event.metaKey !== keys.meta ||
    event.shiftKey !== keys.shift
  )
    return false;
  if (event.key.toLowerCase() === keys.key) return true;
  // A letter typed as another Latin one is where that keyboard has it.
  const elsewhere = /^[a-z]$/.test(keys.key) && /^[ -~]$/.test(event.key);
  return !elsewhere && event.code === codeOf(keys.key);
};

const macNames: { [key: string]: string } = {
  alt: "⌥",
  ctrl: "⌃",
  mod: "⌘",
  shift: "⇧",
};
const otherNames: { [key: string]: string } = {
  alt: "Alt",
  ctrl: "Ctrl",
  mod: "Ctrl",
  shift: "Shift",
};
const keyNames: { [key: string]: string } = {
  down: "↓",
  enter: mac ? "↩" : "Enter",
  tab: "Tab",
  up: "↑",
};

// A keystroke as this system writes it: ⇧⌘F, or Ctrl+Shift+F.
export const keysLabel = (keys: string) => {
  const [, names, key] = /^(.*\+)?(.+)$/.exec(keys)!;
  const held = (names?.split("+") ?? []).filter(Boolean);
  const last =
    keyNames[key!] ?? (key!.length === 1 ? key!.toUpperCase() : key!);
  if (!mac) return [...held.map((each) => otherNames[each]), last].join("+");
  // The order macOS writes them in.
  const order = ["ctrl", "alt", "shift", "mod"];
  return (
    held
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map((each) => macNames[each])
      .join("") + last
  );
};

// A dialog has the keys to itself.
const covered = () =>
  document.querySelector(
    ":is([role=dialog], [role=alertdialog])[data-open]",
  ) !== null;

// Does the window's actions at their keystrokes.
export const useShortcuts = (actions: Action[], at: ActionAt) => {
  const now = useRef(at);
  useEffect(() => {
    now.current = at;
  });
  useEffect(() => {
    const bound = actions.flatMap((action) =>
      action.run
        ? (action.keys ?? []).map((keys, nth) => ({
            action,
            keys: parse(keys),
            nth,
          }))
        : [],
    );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const found = bound.find(({ keys }) => pressed(event, keys));
      if (!found || covered()) return;
      event.preventDefault();
      const { action, nth } = found;
      if (event.repeat && !action.repeats) return;
      if (!action.hold?.(now.current)) action.run!(now.current, nth);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions]);
};
