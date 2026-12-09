import { useState } from "react";

import type { MultiworkState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingRow } from "./SettingRow";

// This computer's link to the user's Multiwork, which wakes the bots it
// serves about mail and shows their answers in Mail. Linking opens
// Multiwork in the browser to allow it, and finishes by itself once it is
// allowed.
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
  return (
    <SettingRow
      action={
        multiwork.linked || multiwork.linking ? (
          <Button onClick={unlink} size="sm" variant="ghost">
            {multiwork.linking ? "Cancel" : "Unlink"}
          </Button>
        ) : (
          <Button onClick={link} size="sm">
            {shown ? "Try again" : "Link"}
          </Button>
        )
      }
      detail={
        multiwork.linking ? (
          <span className="login-wait">
            <Spinner className="size-3" />
            Allow Multibots in the browser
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
