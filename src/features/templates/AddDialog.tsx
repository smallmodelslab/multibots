import { Dialog } from "@base-ui/react/dialog";
import { featuresHold } from "@wrkrsh/multibots-runtime";
import { useStillOpen } from "@wrkrsh/wizard";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  Template,
  TemplatesCommands,
} from "../../shared/features/templates";
import {
  botsKey,
  featureClient,
  messageOf,
  refresh,
  useAppState,
} from "../data";
import { Hint } from "../shell/Hint";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Contents } from "./Contents";

const templates = featureClient<TemplatesCommands>("templates");

// A bot someone shared, as its link has it: all it holds, and adding it.
const Add = ({
  botId,
  id,
  onMultibot,
}: {
  botId: string;
  id: string;
  onMultibot: (botId: string) => void;
}) => {
  const hold = featuresHold(useAppState()?.hosts ?? []);
  // Undefined until it is read; null once it is shared no more.
  const [template, setTemplate] = useState<Template | null>();
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const still = useStillOpen();
  const fail = useCallback(
    (error: unknown) => {
      if (still.current) setFailed(messageOf(error));
    },
    [still],
  );
  const read = useCallback(() => {
    setFailed(null);
    templates.call("read", { id }).then((found) => {
      if (still.current) setTemplate(found);
    }, fail);
  }, [fail, id, still]);
  useEffect(read, [read]);
  const add = (shown: Template) => {
    setFailed(null);
    setAdding(true);
    // Asked again after failing, it makes no second bot.
    templates
      .call("add", { id: botId, template: shown })
      .then(async (bot) => {
        // Opened once the list has it, as no other is meanwhile.
        await refresh(botsKey);
        onMultibot(bot.id);
      })
      .catch(fail)
      .finally(() => {
        if (still.current) setAdding(false);
      });
  };
  return (
    <>
      <div className="template-body">
        {template ? (
          <>
            <p className="template-note">
              Someone shared this bot. Read what it's told before you add it.
            </p>
            <Contents template={template} />
          </>
        ) : template === null ? (
          <p className="template-missing">
            This bot isn't shared anymore. Ask whoever sent you the link for a
            new one.
          </p>
        ) : failed ? null : (
          <Spinner className="mx-auto my-8" />
        )}
        {failed ? (
          <p className="template-failed" role="alert">
            {failed}
          </p>
        ) : null}
      </div>
      {template || failed ? (
        <footer className="template-foot">
          {template?.routines.length ? (
            <p className="template-note">
              Its routines stay off until you turn them on in its details.
            </p>
          ) : null}
          {template ? (
            <Hint label={hold}>
              <Button
                disabled={adding || hold !== null}
                focusableWhenDisabled
                onClick={() => add(template)}
                size="sm"
              >
                {adding ? "Adding…" : "Add to my bots"}
              </Button>
            </Hint>
          ) : (
            <Button onClick={read} size="sm">
              Try again
            </Button>
          )}
        </footer>
      ) : null}
    </>
  );
};

export default function AddDialog({
  onClosed,
  onMultibot,
  ...shared
}: {
  // The bot's id once it is added.
  botId: string;
  id: string;
  onClosed: () => void;
  onMultibot: (botId: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root
      onOpenChange={setOpen}
      onOpenChangeComplete={(open) => {
        if (!open) onClosed();
      }}
      open={open}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="wizard-backdrop" />
        <Dialog.Viewport className="wizard-viewport">
          {/* Opened by a link, it has no button of its own to focus first. */}
          <Dialog.Popup
            className="wizard template-dialog"
            initialFocus={popup}
            ref={popup}
          >
            <WizardTop />
            <Dialog.Title>Add a shared bot</Dialog.Title>
            <Add
              {...shared}
              onMultibot={(botId) => {
                setOpen(false);
                onMultibot(botId);
              }}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
