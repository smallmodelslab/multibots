import { Dialog } from "@base-ui/react/dialog";
import { useRef } from "react";

import { focusComposer } from "../bots/composing";
import { keysLabel } from "../shell/shortcuts";
import { WizardTop } from "../shell/WizardTop";
import { actions } from "../slots";
import { listing } from "./open";
import "./shortcuts.css";

// Every keyboard shortcut the window has, its features' included.
const Shortcuts = () => {
  // Itself, to scroll with the keyboard.
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root onOpenChange={listing.set} open={listing.use()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="wizard-backdrop" />
        <Dialog.Viewport className="wizard-viewport">
          <Dialog.Popup
            className="wizard shortcuts"
            finalFocus={focusComposer}
            initialFocus={popup}
            ref={popup}
          >
            <WizardTop />
            <Dialog.Title className="shortcuts-title">
              Keyboard shortcuts
            </Dialog.Title>
            <dl className="shortcuts-list">
              {actions.flatMap(({ id, keys, label, shown }) =>
                keys
                  ? [
                      <div className="shortcut" key={id}>
                        <dt>{label}</dt>
                        <dd>
                          {(shown ? [shown] : keys.map(keysLabel)).map(
                            (each) => (
                              <kbd key={each}>{each}</kbd>
                            ),
                          )}
                        </dd>
                      </div>,
                    ]
                  : [],
              )}
            </dl>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default Shortcuts;
