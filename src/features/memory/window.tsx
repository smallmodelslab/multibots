import { lazy, Suspense, useEffect, useState } from "react";

import { useBots, useBotsFailure } from "../data";
import type { SettingsProps, WindowFeature } from "../feature";
import { SettingRow } from "../settings/SettingRow";
import { SettingsSection } from "../settings/SettingsSection";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";

const loadForm = () => import("./ImportForm");
const ImportForm = lazy(loadForm);

// What the user's bots remember is seen, corrected and removed by asking one
// in chat; here, what another assistant knows of the user comes over.
const MemorySetting = ({ onSelect, state }: SettingsProps) => {
  const bots = useBots();
  const failure = useBotsFailure();
  const [open, setOpen] = useState(false);
  // Had before it is asked for, so it opens at once.
  useEffect(() => void loadForm().catch(() => {}), []);
  const hold = bots?.length
    ? null
    : bots
      ? "Create a bot first, for it to remember what you import."
      : (failure ?? "Your bots are still loading.");
  return (
    <SettingsSection title="Import">
      <SettingRow
        action={
          open ? null : (
            <Hint label={hold}>
              <Button
                disabled={hold !== null}
                focusableWhenDisabled
                onClick={() => setOpen(true)}
                size="sm"
              >
                Start import
              </Button>
            </Hint>
          )
        }
        detail="Bring over what another AI assistant knows about you."
        label="Memory"
      >
        {open && bots?.length ? (
          <Suspense>
            <ImportForm
              bots={bots}
              hosts={state.hosts}
              onClose={() => setOpen(false)}
              onSelect={onSelect}
            />
          </Suspense>
        ) : null}
      </SettingRow>
    </SettingsSection>
  );
};

export const memoryWindow: WindowFeature = {
  name: "memory",
  settings: MemorySetting,
};
