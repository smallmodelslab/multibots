import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { Button } from "../ui/button";

// Only Done confirms a pending step. Exit and the corner button dismiss it.
export const StageActions = ({
  children,
  onDone,
}: {
  children?: ReactNode;
  onDone?: () => void;
}) => (
  <>
    <Hint label="Close">
      <Dialog.Close aria-label="Close" className="icon-button stage-close">
        <CloseIcon />
      </Dialog.Close>
    </Hint>
    <div
      className={children ? "whiteboard-bar takeover-bar" : "whiteboard-bar"}
      // A double-click on Take over can land on the controls that replace it.
      onMouseDownCapture={(event) => {
        if (event.detail > 1) event.preventDefault();
      }}
      onClickCapture={(event) => {
        if (event.detail > 1) event.stopPropagation();
      }}
    >
      {children}
      <Dialog.Close render={<Button size="sm" variant="ghost" />}>
        Exit
      </Dialog.Close>
      <Dialog.Close render={<Button size="sm" />} onClick={onDone}>
        Done
      </Dialog.Close>
    </div>
  </>
);
