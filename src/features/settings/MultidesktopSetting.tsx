import { useId, useState } from "react";

import type { MultidesktopState } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingRow } from "./SettingRow";

// The user's other computers, whose screens and shells this server's bots
// use once the Multidesktop its runtime carries is signed in to
// Multidesktop's cloud.
export const MultidesktopSetting = ({
  multidesktop: { computers, signingIn, version },
}: {
  multidesktop: MultidesktopState;
}) => {
  const [error, setError] = useState<string | null>(null);
  const signIn = () => {
    setError(null);
    bridge
      .signInMultidesktop()
      .catch((failure: unknown) => setError(messageOf(failure)));
  };
  const detailId = useId();
  return (
    <SettingRow
      action={
        signingIn ? (
          <span className="login-wait">
            <Spinner className="size-3" />
            Signing in
          </span>
        ) : computers === null ? (
          <Button
            aria-describedby={version ? undefined : detailId}
            disabled={!version}
            focusableWhenDisabled
            onClick={signIn}
            size="sm"
          >
            Sign in
          </Button>
        ) : null
      }
      detail={
        error ? (
          <span className="text-destructive">{error}</span>
        ) : !version ? (
          "Multibots' runtime on this computer carries no Multidesktop, which bots use screens through. It gets one as it updates itself, except on an Intel Mac."
        ) : computers === null ? (
          "Sign in to Multidesktop so bots can use your other computers."
        ) : computers.length ? (
          computers.join(", ")
        ) : (
          "None of your other computers is on Multidesktop."
        )
      }
      detailId={detailId}
      label="Other computers"
    />
  );
};
