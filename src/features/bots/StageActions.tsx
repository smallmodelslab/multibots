import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { Button } from "../ui/button";

// Only Done confirms a pending step. Exit and the corner button dismiss it.
export const StageActions = ({
  children,
  onDone,
  doneHold,
}: {
  children?: ReactNode;
  onDone?: () => void;
  doneHold?: string;
}) => (
  <>
    <Dialog.Close aria-label="Close" className="icon-button stage-close">
      <CloseIcon />
    </Dialog.Close>
    <div
      className={children ? "whiteboard-bar takeover-bar" : "whiteboard-bar"}
    >
      {children}
      <Dialog.Close render={<Button size="sm" variant="ghost" />}>
        Exit
      </Dialog.Close>
      {doneHold ? (
        <Hint label={doneHold}>
          <Button disabled focusableWhenDisabled size="sm">
            Done
          </Button>
        </Hint>
      ) : (
        <Dialog.Close render={<Button size="sm" />} onClick={onDone}>
          Done
        </Dialog.Close>
      )}
    </div>
  </>
);
