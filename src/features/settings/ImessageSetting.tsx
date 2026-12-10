import { useId, useState } from "react";

import type { ImessageState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { SettingRow } from "./SettingRow";

// The user's Messages on this Mac, which its bots read and send from once the
// user allows it here and macOS is told to: to let Multibots Messages read
// them, then use Messages.
export const ImessageSetting = ({ imessage }: { imessage: ImessageState }) => {
  const [error, setError] = useState<string | null>(null);
  const allow = () => {
    setError(null);
    bridge
      .allowImessage()
      .catch((failure: unknown) => setError(messageOf(failure)));
  };
  const none = imessage === "none";
  const detailId = useId();
  return (
    <SettingRow
      action={
        imessage === "ready" ? null : (
          <Button
            aria-describedby={none ? detailId : undefined}
            disabled={none}
            focusableWhenDisabled
            onClick={allow}
            size="sm"
          >
            Allow
          </Button>
        )
      }
      detail={
        error && imessage !== "ready" ? (
          <span className="text-destructive">{error}</span>
        ) : (
          {
            needsDisk:
              "In System Settings, turn on Multibots Messages under Full Disk Access. If it isn't listed, drag it there from the Finder.",
            needsMessages:
              "Bots can read your texts. Let Multibots Messages use Messages so they can write ones for you to send.",
            none:
              bridge.platform === "darwin"
                ? "This build of Multibots can't read your texts."
                : "Only on a Mac. Allow it on a Mac server to let its bots read your texts.",
            off: "Lets bots on this Mac read all your texts, and write ones that go out only when you press Send.",
            ready:
              "Bots read your texts. One they write goes out only when you press Send.",
          }[imessage]
        )
      }
      detailId={detailId}
      label="iMessage"
    />
  );
};
