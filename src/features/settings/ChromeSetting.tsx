import { useId, useState } from "react";

import type { ChromeState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { SettingRow } from "./SettingRow";

// This server's Chrome, where its bots use tabs of their own, signed in
// where the user is: set up here, then the Multibots extension is loaded
// from the folder it shows.
export const ChromeSetting = ({ chrome }: { chrome: ChromeState }) => {
  const [error, setError] = useState<string | null>(null);
  const setUp = () => {
    setError(null);
    bridge
      .setUpChrome()
      .catch((failure: unknown) => setError(messageOf(failure)));
  };
  const windows = bridge.platform === "win32";
  const detailId = useId();
  return (
    <SettingRow
      action={
        chrome.connected ? null : (
          <Button
            aria-describedby={windows ? detailId : undefined}
            disabled={windows}
            focusableWhenDisabled
            onClick={setUp}
            size="sm"
          >
            {chrome.setUp ? "Set up again" : "Set up"}
          </Button>
        )
      }
      detail={
        windows ? (
          "Not on Windows yet. Set it up on a Mac or Linux server to let its bots use Chrome."
        ) : error ? (
          <span className="text-destructive">{error}</span>
        ) : chrome.connected ? (
          "Connected. Bots use tabs of their own, signed in where you are."
        ) : chrome.setUp ? (
          "In Chrome's extensions page, turn on Developer mode, choose Load unpacked and pick the folder Multibots showed, then choose Allow on the page the extension opens."
        ) : (
          "Lets bots on this server use tabs of their own in your Chrome."
        )
      }
      detailId={detailId}
      label="Chrome"
    />
  );
};
