import { useRef, useState } from "react";

import type { AccountState } from "@wrkrsh/multibots-runtime";
import { messageOf } from "../data";
import { CopyMessage } from "../shell/CopyMessage";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingRow } from "./SettingRow";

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
  const [leaving, setLeaving] = useState<"cancel" | "signOut" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wasSignedIn, setWasSignedIn] = useState(account.signedIn);
  // Clear stale errors when sign-in status changes (e.g. from another client
  // or the sidebar), while keeping a failed sign-out error visible while
  // `account.signedIn` stays true.
  if (account.signedIn !== wasSignedIn) {
    setWasSignedIn(account.signedIn);
    setError(null);
  }
  // Each sign-in begun or cancelled, so an earlier one settles unseen.
  const attempt = useRef(0);
  const waiting = starting || Boolean(account.pending);
  const busy = leaving !== null;
  const isSignOut = leaving
    ? leaving === "signOut"
    : account.signedIn && !waiting;
  const showLeave = account.signedIn || waiting || busy;
  const signIn = () => {
    const mine = (attempt.current += 1);
    setError(null);
    setLeaving(null);
    setStarting(true);
    onSignIn()
      .then(
        () => {
          if (mine === attempt.current) setError(null);
        },
        (failure: unknown) => {
          if (mine === attempt.current) setError(messageOf(failure));
        },
      )
      .finally(() => {
        if (mine === attempt.current) setStarting(false);
      });
  };
  const signOut = () => {
    if (busy) return;
    const mine = (attempt.current += 1);
    const kind = account.signedIn && !waiting ? "signOut" : "cancel";
    setStarting(false);
    setLeaving(kind);
    setError(null);
    void onSignOut()
      .catch((failure: unknown) => {
        if (mine === attempt.current) setError(messageOf(failure));
      })
      .finally(() => {
        if (mine === attempt.current) setLeaving(null);
      });
  };
  return (
    <SettingRow
      action={
        <>
          {error ? <CopyMessage message={error} /> : null}
          {showLeave ? (
            <Hint
              label={
                busy
                  ? leaving === "signOut"
                    ? "Signing out…"
                    : "Cancelling…"
                  : null
              }
            >
              <Button
                disabled={busy}
                focusableWhenDisabled
                onClick={signOut}
                size="sm"
                type="button"
                variant={isSignOut ? "destructive" : "ghost"}
              >
                <Spinner spinning={busy} />
                {isSignOut ? "Sign out" : "Cancel"}
              </Button>
            </Hint>
          ) : (
            <Button onClick={signIn} size="sm" type="button">
              {error ? "Try again" : "Sign in"}
            </Button>
          )}
        </>
      }
      detail={
        error ? (
          <span className="text-destructive select-text" role="alert">
            {error}
          </span>
        ) : account.signedIn ? (
          (account.email ?? "Signed in")
        ) : (
          note
        )
      }
      label="Account"
    >
      {waiting && account.pending ? (
        <div className="flex flex-col gap-1 pb-1">
          <span className="text-muted-foreground">
            Enter this code at{" "}
            <a
              className="text-[var(--link)] no-underline hover:underline"
              href={account.pending.url}
              rel="noreferrer"
              target="_blank"
            >
              {account.pending.url.replace(/^https:\/\//, "")}
            </a>
          </span>
          <div className="flex items-center gap-2">
            <span className="device-code select-all">
              {account.pending.code}
            </span>
            <CopyMessage message={account.pending.code} />
          </div>
        </div>
      ) : null}
      <span className="login-wait pb-3 empty:hidden">
        <Spinner className="size-3" spinning={waiting} />
        {waiting
          ? account.pending
            ? "Waiting for the code"
            : "Getting a code"
          : null}
      </span>
    </SettingRow>
  );
};
