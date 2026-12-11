import { lazy, Suspense, useState, type ReactNode } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { bridge } from "../data";
import type { PreviewFile } from "./formats/Preview";

const Viewer = lazy(() => import("./Viewer"));

// A file or a tool's result as the viewer shows it, with what can be done
// with it there.
export type Viewed = PreviewFile & {
  save: () => Promise<unknown>;
  // Opens it in its own app.
  open?: () => Promise<void>;
  copy?: () => Promise<void>;
};

// A file in a bot's folder; `changed` is when it last did.
export const botFile = (
  { id }: Bot,
  file: { name: string; path: string; size: number; type?: string },
  changed?: number,
): Viewed => ({
  name: file.name,
  open: () => bridge.openFile(id, file.path),
  read: async () => (await bridge.readFile(id, file.path)).buffer,
  save: () => bridge.saveFiles(id, [file.path]),
  size: file.size,
  type: file.type,
  url: bridge.fileUrl(id, file.path, changed),
});

// Opens files over the window, one at a time; `viewer` goes beside what opens
// them.
export const useViewer = (): {
  view: (file: Viewed) => void;
  viewer: ReactNode;
} => {
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const [open, setOpen] = useState(false);
  return {
    view: (file) => {
      setViewed(file);
      setOpen(true);
    },
    viewer: viewed ? (
      <Suspense>
        <Viewer
          file={viewed}
          onClose={() => setOpen(false)}
          onClosed={() => setViewed(null)}
          open={open}
        />
      </Suspense>
    ) : null,
  };
};
