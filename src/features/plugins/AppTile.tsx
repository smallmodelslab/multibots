import type { ComponentProps, ReactNode } from "react";

import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { AppLine } from "./AppLine";

// An app on the Plugins page: a click connects it, unless it already is, and
// the × on hover lets it go. `children` go under it.
export const AppTile = ({
  children,
  onClick,
  remove,
  ...line
}: ComponentProps<typeof AppLine> & {
  children?: ReactNode;
  onClick: (() => void) | null;
  remove: { label: string; onClick: () => void } | null;
}) => (
  <div className="plugin hover-actions">
    <div className="plugin-top">
      {onClick ? (
        <button className="plugin-body glow" onClick={onClick} type="button">
          <AppLine {...line} />
        </button>
      ) : (
        <div className="plugin-body">
          <AppLine {...line} />
        </div>
      )}
      {remove ? (
        <Hint label={remove.label}>
          <button
            aria-label={`${remove.label} ${line.name}`}
            className="icon-button hover-action plugin-remove"
            onClick={remove.onClick}
            type="button"
          >
            <CloseIcon />
          </button>
        </Hint>
      ) : null}
    </div>
    {children}
  </div>
);
