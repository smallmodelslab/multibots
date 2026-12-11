import { ArrowDown, RefreshCw } from "lucide-react";

import type { UpdateState } from "@wrkrsh/electron-update/state";
import { Hint } from "./Hint";

const icon = {
  "aria-hidden": true,
  className: "icon",
  size: 16,
  strokeWidth: 1.5,
} as const;

// What an update needs from the user or is doing on its way, if anything.
export const SidebarUpdate = ({ state }: { state: UpdateState }) => {
  switch (state.status) {
    case "available":
    case "downloading":
      return (
        <Hint label={`Downloading Multibots ${state.version}`}>
          <div className="sidebar-update">
            <ArrowDown {...icon} />
            <span className="sidebar-update-text truncate">
              Downloading update
            </span>
            {state.status === "downloading" ? (
              <span className="sidebar-update-detail">{state.percent}%</span>
            ) : null}
          </div>
        </Hint>
      );
    case "downloaded":
      return (
        <Hint label={`Install Multibots ${state.version}`}>
          <button
            className="sidebar-update glow"
            onClick={() => void window.multibots.installUpdate()}
            type="button"
          >
            <RefreshCw {...icon} />
            <span className="sidebar-update-text">
              {state.restart ? "Restart to update" : "Update"}
            </span>
          </button>
        </Hint>
      );
    case "error":
      return state.download ? (
        <Hint label={state.message}>
          <button
            className="sidebar-update glow"
            onClick={() => void window.multibots.checkForUpdate()}
            type="button"
          >
            <RefreshCw {...icon} />
            <span className="sidebar-update-text">Update failed</span>
            <span className="sidebar-update-detail">Retry</span>
          </button>
        </Hint>
      ) : null;
    default:
      return null;
  }
};
