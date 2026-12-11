import { Keyboard } from "lucide-react";
import { lazy, useState } from "react";

import type { WindowFeature } from "../feature";
import { listing } from "./open";

const Shortcuts = lazy(() => import("./Shortcuts"));

// Nothing until it is first opened.
const ShortcutsOverlay = () => {
  const open = listing.use();
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened ? <Shortcuts /> : null;
};

// The list of every keyboard shortcut.
export const shortcutsWindow: WindowFeature = {
  actions: [
    {
      Icon: Keyboard,
      id: "shortcuts",
      keys: ["mod+/"],
      label: "Keyboard shortcuts",
      menu: true,
      palette: true,
      run: () => listing.set(true),
    },
  ],
  name: "shortcuts",
  Always: ShortcutsOverlay,
};
