import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";

import type { AccountState } from "@wrkrsh/multibots-runtime";
import { messageOf } from "../data";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingRow } from "./SettingRow";

// The device code to enter at the provider, once there is one.
const DeviceCode = ({ pending }: { pending: AccountState["pending"] }) => {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1 pb-3">
      {pending ? (
        <>
          <span className="text-muted-foreground">
            Enter this code at{" "}
            <a
              className="text-[var(--link)] no-underline hover:underline"
              href={pending.url}
              rel="noreferrer"
              target="_blank"
            >
              {pending.url.replace(/^https:\/\//, "")}
            </a>
          </span>
          <div className="flex items-center gap-2">
            <span className="device-code select-all">{pending.code}</span>
            <Button
              aria-label="Copy code to clipboard"
              className="w-20"
              onClick={() =>
                void navigator.clipboard
                  .writeText(pending.code)
                  .then(() => setCopied(pending.code))
              }
              size="sm"
              variant="ghost"
            >
              {copied === pending.code ? (
                <Check aria-hidden />
              ) : (
                <Copy aria-hidden />
              )}
              <span aria-live="polite">
                {copied === pending.code ? "Copied" : "Copy"}
              </span>
            </Button>
          </div>
        </>
      ) : null}
      <span className="login-wait">
        <Spinner className="size-3" />
        {pending ? "Waiting for the code" : "Getting a code"}
      </span>
    </div>
  );
};

// A subscription account (ChatGPT or Grok) on this computer, signed in with a
// device code that finishes by itself once entered.
export const AccountSetting = ({
  account,
  note,
  onSignIn,
  onSignOut,
}: {
  account: AccountState;
  note: string;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
}) => {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each sign-in begun or cancelled, so one cancelled settles unseen.
  const attempt = useRef(0);
  const waiting = starting || Boolean(account.pending);
  const signIn = () => {
    const mine = (attempt.current += 1);
    setError(null);
    setStarting(true);
    onSignIn()
      .catch((failure: unknown) => {
        if (mine === attempt.current) setError(messageOf(failure));
      })
      .finally(() => {
        if (mine === attempt.current) setStarting(false);
      });
  };
  return (
    <SettingRow
      action={
        account.signedIn || waiting ? (
          <Button
            onClick={() => {
              const mine = (attempt.current += 1);
              setStarting(false);
              setError(null);
              void onSignOut().catch((failure: unknown) => {
                if (mine === attempt.current) setError(messageOf(failure));
              });
            }}
            size="sm"
            variant="ghost"
          >
            {account.signedIn && !waiting ? "Sign out" : "Cancel"}
          </Button>
        ) : (
          <Button onClick={signIn} size="sm">
            {error ? "Try again" : "Sign in"}
          </Button>
        )
      }
      detail={
        error ? (
          <span className="text-destructive select-text">{error}</span>
        ) : account.signedIn ? (
          (account.email ?? "Signed in")
        ) : (
          note
        )
      }
      label="Account"
    >
      {waiting ? <DeviceCode pending={account.pending} /> : null}
    </SettingRow>
  );
};
