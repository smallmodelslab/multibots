import { useState } from "react";

import type { MultiworkState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingRow } from "./SettingRow";

// This computer's link to the user's Multiwork, which wakes the bots it
// serves about mail and shows their answers in Mail. Linking opens
// Multiwork in the browser to allow it, and finishes by itself once it is
// allowed and Multiwork has taken this computer's bots.
export const MultiworkSetting = ({
  multiwork,
}: {
  multiwork: MultiworkState;
}) => {
  const [error, setError] = useState<string | null>(null);
  const shown = error ?? multiwork.error;
  const link = () => {
    setError(null);
    bridge
      .linkMultiwork()
      .catch((failure: unknown) => setError(messageOf(failure)));
  };
  const unlink = () => {
    setError(null);
    bridge
      .unlinkMultiwork()
      .catch((failure: unknown) => setError(messageOf(failure)));
  };
  const waiting = multiwork.unlinking
    ? "Taking your bots off Multiwork"
    : multiwork.linking === "browser"
      ? "Allow Multibots in the browser"
      : multiwork.linking === "publishing" && !shown
        ? "Adding your bots to Multiwork"
        : null;
  return (
    <SettingRow
      action={
        multiwork.linked || multiwork.linking || multiwork.unlinking ? (
          <Button
            disabled={multiwork.unlinking}
            onClick={unlink}
            size="sm"
            variant="destructive"
          >
            {multiwork.linking ? "Cancel" : "Unlink"}
          </Button>
        ) : (
          <Button onClick={link} size="sm">
            {shown ? "Try again" : "Link"}
          </Button>
        )
      }
      detail={
        waiting ? (
          <span className="login-wait">
            <Spinner className="size-3" />
            {waiting}
          </span>
        ) : shown ? (
          <span className="text-destructive">{shown}</span>
        ) : multiwork.linked ? (
          (multiwork.linked.email ??
          `Linked to ${new URL(multiwork.linked.url).host}`)
        ) : (
          "Your bots answer what you ask them under an email, and the mail they watch, in Multiwork."
        )
      }
      label="Account"
    />
  );
};
