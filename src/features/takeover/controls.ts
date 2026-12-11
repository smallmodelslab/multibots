import type { ScreenInput, ScreenView } from "../bots/screen";

// The user's mouse and keyboard on another computer's screen, as
// Multidesktop's own web app has them: physical keys, so that computer's
// keyboard layout applies, and points in its own pixels.

// What KeyboardEvent.code's keys are named there, those that aren't letters,
// digits or function keys.
const keys: { [code: string]: string } = {
  AltLeft: "alt",
  AltRight: "alt",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  Backquote: "`",
  Backslash: "\\",
  Backspace: "backspace",
  BracketLeft: "[",
  BracketRight: "]",
  CapsLock: "capslock",
  Comma: ",",
  ControlLeft: "control",
  ControlRight: "control",
  Delete: "delete",
  End: "end",
  Enter: "enter",
  Equal: "=",
  Escape: "escape",
  Home: "home",
  MetaLeft: "meta",
  MetaRight: "meta",
  Minus: "-",
  NumpadAdd: "kp+",
  NumpadDecimal: "kp.",
  NumpadDivide: "kp/",
  NumpadEnter: "kpenter",
  NumpadEqual: "kp=",
  NumpadMultiply: "kp*",
  NumpadSubtract: "kp-",
  PageDown: "pagedown",
  PageUp: "pageup",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  ShiftLeft: "shift",
  ShiftRight: "shift",
  Slash: "/",
  Space: "space",
  Tab: "tab",
};
const keyOf = (code: string) =>
  keys[code] ??
  /^Key([A-Z])$/.exec(code)?.[1]!.toLowerCase() ??
  /^Digit(\d)$/.exec(code)?.[1] ??
  /^Numpad(\d)$/.exec(code)?.[0].replace("Numpad", "kp") ??
  (/^F([1-9]|1[0-2])$/.test(code) ? code.toLowerCase() : null);

// Their bits in MouseEvent.buttons.
const buttons = { left: 1, middle: 4, right: 2 } as const;
type Button = keyof typeof buttons;

// The longest text typed there; a longer one, or one of several lines, whose
// ends would press Return, is pasted from that computer's clipboard.
const longest = 1000;
const mac = /Mac/.test(navigator.platform);

// Hands what the user does on `stage`, which shows the screen's `video` as
// large as fits, to that screen, until `stop`. `copied` hears that something
// was copied there.
export const controlScreen = (
  stage: HTMLElement,
  video: HTMLVideoElement,
  view: ScreenView,
) => {
  const off = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    act: (event: HTMLElementEventMap[K]) => void,
  ) =>
    stage.addEventListener(type, act, { passive: false, signal: off.signal });

  // What is down there, by the key here that holds it.
  const pressed = new Map<string, string>();
  const held = new Set<Button>();
  let at: { x: number; y: number } | null = null;

  // Where the pointer is in the screen's own pixels: the video is as large
  // as fits, in the middle of its box.
  const pointOf = (event: MouseEvent) => {
    const size = view.size();
    if (!size) return null;
    const box = video.getBoundingClientRect();
    const zoom = Math.min(box.width / size.width, box.height / size.height);
    const inside = (from: number, length: number, shown: number, all: number) =>
      Math.min(
        Math.max(Math.floor((from - (length - shown) / 2) / zoom), 0),
        all - 1,
      );
    return {
      x: inside(
        event.clientX - box.left,
        box.width,
        size.width * zoom,
        size.width,
      ),
      y: inside(
        event.clientY - box.top,
        box.height,
        size.height * zoom,
        size.height,
      ),
    };
  };
  // Moves there, then has the buttons as they are here, which covers a
  // second one pressed while dragging.
  const point = (event: MouseEvent) => {
    const events: ScreenInput[] = [];
    const next = pointOf(event);
    if (next && (next.x !== at?.x || next.y !== at.y)) {
      at = next;
      events.push({ type: "move", ...next });
    }
    for (const [button, bit] of Object.entries(buttons) as [Button, number][]) {
      const down = (event.buttons & bit) !== 0;
      if (down === held.has(button)) continue;
      if (down) held.add(button);
      else held.delete(button);
      events.push({ button, down, type: "button" });
    }
    if (events.length) view.send(...events);
  };
  // Moves go once a frame, and wait while the screen is behind, rather than
  // queue up behind it.
  let moved: MouseEvent | null = null;
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (!moved) return;
    if (view.behind()) {
      frame = requestAnimationFrame(flush);
      return;
    }
    point(moved);
    moved = null;
  };
  const now = (event: MouseEvent) => {
    cancelAnimationFrame(frame);
    frame = 0;
    moved = null;
    point(event);
  };
  on("pointermove", (event) => {
    moved = event;
    frame ||= requestAnimationFrame(flush);
  });
  on("pointerdown", (event) => {
    stage.focus();
    stage.setPointerCapture(event.pointerId);
    now(event);
  });
  on("pointerup", now);
  on("pointercancel", now);
  // Neither selects, scrolls nor opens a menu here.
  on("mousedown", (event) => event.preventDefault());
  on("contextmenu", (event) => event.preventDefault());

  // What was scrolled of a line, until it is a whole one.
  const wheel = { x: 0, y: 0 };
  on("wheel", (event) => {
    event.preventDefault();
    // Lines in a pixel, a line and a page.
    const unit = [1 / 40, 1, stage.clientHeight / 40][event.deltaMode]!;
    wheel.x += event.deltaX * unit;
    wheel.y += event.deltaY * unit;
    const dx = Math.trunc(wheel.x);
    const dy = Math.trunc(wheel.y);
    if (!dx && !dy) return;
    wheel.x -= dx;
    wheel.y -= dy;
    view.send({ dx, dy, type: "scroll" });
  });

  const key = (name: string, down: boolean): ScreenInput => ({
    down,
    key: name,
    type: "key",
  });
  const release = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    moved = null;
    const events = [
      ...[...new Set(pressed.values())].map((name) => key(name, false)),
      ...[...held].map((button): ScreenInput => ({
        button,
        down: false,
        type: "button",
      })),
    ];
    pressed.clear();
    held.clear();
    at = null;
    if (events.length) view.send(...events);
  };

  // Pasting is what was copied last: there, since the user has it, pasted
  // there; else here, typed there, so that a password neither stays on that
  // computer's clipboard nor reaches a bot from it.
  let copiedThere = false;
  const paste = async (code: string) => {
    const text = copiedThere
      ? ""
      : await navigator.clipboard.readText().catch(() => "");
    if (off.signal.aborted) return;
    if (text && text.length <= longest && !/[\r\n]/.test(text)) {
      // Typed without the shortcut's keys, which stay down here.
      const down = [...new Set(pressed.values())];
      // GNOME opens Activities when Super goes up with nothing pressed since
      // it went down.
      const also = down.includes("meta")
        ? [key("control", true), key("control", false)]
        : [];
      view.send(
        ...also,
        ...down.map((name) => key(name, false)),
        { text, type: "text" },
        ...down.map((name) => key(name, true)),
        ...also,
      );
      return;
    }
    if (text) view.copy(text);
    const name = keyOf(code)!;
    view.send(key(name, true), key(name, false));
  };
  // What is copied here next is copied in another window.
  window.addEventListener("blur", () => (copiedThere = false), {
    signal: off.signal,
  });

  on("keydown", (event) => {
    const name = keyOf(event.code);
    if (!name) return;
    event.preventDefault();
    event.stopPropagation();
    // That computer repeats the keys held down there itself.
    if (event.repeat) return;
    if (name === "v" && (event.metaKey || event.ctrlKey) && !event.altKey) {
      void paste(event.code);
      return;
    }
    if (name === "capslock") {
      view.send(key(name, true), key(name, false));
      return;
    }
    pressed.set(event.code, name);
    view.send(key(name, true));
  });
  on("keyup", (event) => {
    event.stopPropagation();
    // macOS says Caps Lock went on as it goes down, and off as it goes up.
    if (event.code === "CapsLock" && mac) {
      view.send(key("capslock", true), key("capslock", false));
      return;
    }
    const name = pressed.get(event.code);
    if (!name) return;
    event.preventDefault();
    pressed.delete(event.code);
    // Two keys here that are one there, as both Shifts are, hold it together.
    if ([...pressed.values()].includes(name)) return;
    view.send(key(name, false));
    // macOS never says a key went up while Command was down.
    if (name === "meta") release();
  });
  on("blur", release);

  return {
    copied: () => {
      copiedThere = true;
    },
    stop: () => {
      release();
      off.abort();
    },
  };
};
