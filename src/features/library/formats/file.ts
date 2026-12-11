import { useEffect, useEffectEvent, useState } from "react";

import { Unreadable } from "./bytes";

export type PreviewFile = {
  name: string;
  type?: string;
  size: number;
  url: string;
  /** Its first `most` bytes, or all of them. */
  read: (most?: number) => Promise<ArrayBuffer>;
};

export type ViewProps = {
  file: PreviewFile;
  /** Called once there is something to see. */
  onReady: () => void;
};

/** Reads the file, once, and gives it to `open`. What `open` made is kept
    until the preview goes, which aborts its signal. What it throws is thrown
    again from the render, for the preview to say. */
export function useFile<T>(
  { file, onReady }: ViewProps,
  open: (bytes: ArrayBuffer, signal: AbortSignal) => T | Promise<T>,
  most?: number,
): T | null {
  const [opened, setOpened] = useState<{ value: T } | { error: unknown }>();
  const start = useEffectEvent(async (signal: AbortSignal) => {
    try {
      const bytes = await file.read(most).catch((cause) => {
        throw new Unreadable("This file can’t be read.", { cause });
      });
      if (signal.aborted) return;
      const value = await open(bytes, signal);
      if (signal.aborted) return;
      setOpened({ value });
      onReady();
    } catch (error) {
      if (!signal.aborted) setOpened({ error });
    }
  });
  useEffect(() => {
    const stop = new AbortController();
    void start(stop.signal);
    return () => stop.abort();
  }, []);
  if (!opened) return null;
  if ("error" in opened) throw opened.error;
  return opened.value;
}
