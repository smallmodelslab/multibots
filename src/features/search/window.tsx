import { Search } from "lucide-react";
import { lazy, useState } from "react";

import type { ActionAt, WindowFeature } from "../feature";
import { Finder } from "./Finder";
import { finding, searching } from "./open";
import "./search.css";

const Palette = lazy(() => import("./Palette"));

// Nothing until it is first opened.
const PaletteOverlay = ({ at }: { at: ActionAt }) => {
  const open = searching.use();
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened ? <Palette at={at} /> : null;
};

// Search across every chat, and within one.
export const searchWindow: WindowFeature = {
  actions: [
    {
      Icon: Search,
      id: "search",
      keys: ["mod+k"],
      label: "Search",
      run: () => searching.set(true),
      top: true,
    },
    {
      hold: ({ bot }) => (bot ? null : "Open a bot first"),
      id: "search.chat",
      keys: ["mod+f"],
      label: "Find in this chat",
      run: ({ bot }) => {
        finding.set(bot!.id);
        document.querySelector<HTMLInputElement>(".finder-field")?.select();
      },
    },
  ],
  conversation: Finder,
  name: "search",
  Always: PaletteOverlay,
};
