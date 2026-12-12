import { lazy } from "react";

import type { WindowFeature } from "../feature";
import { openPane } from "../open";
import { useFoundGroups } from "./found";

// Group chats (src/shared/features/groups.ts): the user's groups above their
// bots in the sidebar, each a page, with its details beside it; the page with
// no place starts one.
export const groupsWindow: WindowFeature = {
  actions: [
    {
      id: "group.new",
      keys: ["mod+shift+n"],
      label: "New group chat",
      palette: true,
      run: () => openPane("feature:groups"),
    },
  ],
  create: "New group chat",
  found: useFoundGroups,
  name: "groups",
  pane: {
    Details: lazy(() => import("./GroupDetails")),
    label: "Group chats",
    Pane: lazy(() => import("./GroupPage")),
  },
  sidebar: lazy(() => import("./GroupList")),
  working: lazy(() => import("./GroupWorking")),
};
