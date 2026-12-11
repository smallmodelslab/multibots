import { useRef, useState } from "react";
import { MinusIcon, PlusIcon } from "lucide-react";

import { Hint } from "@/features/shell/Hint";
import { Button } from "@/features/ui/button";
import { useFile, type ViewProps } from "./file";

/** Where the pointer is, from the window's or the frame's corner. */
type Point = { x: number; y: number };

export type Zoom = {
  /** Zooms by a factor, keeping what is at `at` where it is. */
  by: (factor: number, at?: Point) => void;
  /** Back to fitting the width, which it then keeps to. */
  fit: () => void;
};

const step = 1.2;
// The most a page grows to fit a wide window.
const widest = 1.25;
// The space kept around pages, which stays as it is whatever their scale.
const edge = 24;

/** Draws a file into `host`, until the signal aborts. */
export type Open = (
  bytes: ArrayBuffer,
  host: HTMLElement,
  onZoom: (percent: number) => void,
  signal: AbortSignal,
) => Promise<Zoom>;

export const clampScale = (scale: number) => Math.min(5, Math.max(0.25, scale));

const isMac = navigator.userAgent.includes("Mac");

/** The scale at which pages so wide fill what scrolls them, less an edge. */
export const fitting = (scroller: HTMLElement, width: number) =>
  Math.max(0.1, Math.min(widest, (scroller.clientWidth - 2 * edge) / width));

/** Zooms with a trackpad pinch, which arrives as a wheel with ctrl held, and
    with the keys the window itself would zoom with. */
export function listenToZoom(
  target: HTMLElement | Document,
  zoom: Zoom,
  signal: AbortSignal,
) {
  target.addEventListener(
    "wheel",
    (event) => {
      const { clientX: x, clientY: y, ctrlKey, deltaY } = event as WheelEvent;
      if (!ctrlKey) return;
      event.preventDefault();
      // A mouse's notch counts for no more than a step.
      zoom.by(Math.exp(-Math.max(-18, Math.min(18, deltaY)) / 100), { x, y });
    },
    { passive: false, signal },
  );
  const onKey = (event: KeyboardEvent) => {
    if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return;
    if (event.key === "=" || event.key === "+") zoom.by(step);
    else if (event.key === "-" || event.key === "_") zoom.by(1 / step);
    else if (event.key === "0") zoom.fit();
    else return;
    event.preventDefault();
  };
  window.addEventListener("keydown", onKey, { signal });
  // A frame keeps its keys to itself.
  if ("defaultView" in target)
    target.addEventListener("keydown", onKey as EventListener, { signal });
}

/** Zooms `page`, `width` wide unzoomed, inside what scrolls it and keeps the
    edge around it. */
export function zoomable({
  onZoom,
  page,
  scroller,
  signal,
  target = scroller,
  width,
}: {
  onZoom: (percent: number) => void;
  page: HTMLElement;
  scroller: HTMLElement;
  signal: AbortSignal;
  target?: HTMLElement | Document;
  width: number;
}): Zoom {
  let scale = 1;
  let fits = true;

  const set = (next: number, at?: Point) => {
    const box =
      target === scroller
        ? scroller.getBoundingClientRect()
        : { left: 0, top: 0 };
    const x = at ? at.x - box.left : scroller.clientWidth / 2;
    const y = at ? at.y - box.top : 0;
    const left = scroller.scrollLeft + x - edge;
    const top = scroller.scrollTop + y - edge;
    const grown = next / scale;
    scale = next;
    page.style.zoom = String(scale);
    scroller.scrollTo(left * grown + edge - x, top * grown + edge - y);
    onZoom(Math.round(scale * 100));
  };
  const fit = () => {
    fits = true;
    set(fitting(scroller, width));
  };
  const zoom: Zoom = {
    by: (factor, at) => {
      fits = false;
      set(clampScale(scale * factor), at);
    },
    fit,
  };

  fit();
  const observer = new ResizeObserver(() => fits && fit());
  observer.observe(scroller);
  signal.addEventListener("abort", () => observer.disconnect());
  listenToZoom(target, zoom, signal);
  return zoom;
}

/** A document of pages, drawn by `open`, with the controls that zoom it. */
export function Pages({ open, view }: { open: Open; view: ViewProps }) {
  const host = useRef<HTMLDivElement>(null);
  const [percent, setPercent] = useState(100);
  const zoom = useFile(view, (bytes, signal) =>
    open(bytes, host.current!, setPercent, signal),
  );
  return (
    <>
      <div className="preview-host" ref={host} />
      {zoom && <ZoomControls percent={percent} zoom={zoom} />}
    </>
  );
}

function ZoomControls({ percent, zoom }: { percent: number; zoom: Zoom }) {
  return (
    <div className="preview-zoom">
      <Button
        aria-label="Zoom out"
        onClick={() => zoom.by(1 / step)}
        size="icon-sm"
        variant="ghost"
      >
        <MinusIcon />
      </Button>
      <Hint label="Fit the width" shortcut={isMac ? "⌘0" : "Ctrl+0"}>
        <Button
          className="preview-zoom-percent"
          onClick={zoom.fit}
          size="sm"
          variant="ghost"
        >
          {percent}%
        </Button>
      </Hint>
      <Button
        aria-label="Zoom in"
        onClick={() => zoom.by(step)}
        size="icon-sm"
        variant="ghost"
      >
        <PlusIcon />
      </Button>
    </div>
  );
}
