import { lazy } from "react";

import type { WindowFeature } from "../feature";

const look = () => import("./Media");

// Images and videos in a message, the bot's or the user's, and the viewer
// that shows them full screen.
export const mediaWindow: WindowFeature = {
  files: {
    Files: lazy(look),
    Menu: lazy(() => look().then(({ CopyItem }) => ({ default: CopyItem }))),
    open: (...args) =>
      void import("./viewer").then(({ openViewer }) => openViewer(...args)),
    // One still on its way to the bot's folder has nowhere to show from yet.
    takes: ({ path, type }) => Boolean(path) && /^(image|video)\//.test(type),
  },
  name: "media",
};
