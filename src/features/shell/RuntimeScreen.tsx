import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/features/ui/button";
import { Spinner } from "@/features/ui/spinner";
import type { RuntimeStatus } from "../../shared/bridge";
import { bridge, messageOf } from "../data";

const doing = (status: RuntimeStatus, again: boolean) => {
  switch (status.step) {
    case "downloading":
      return `Installing Multibots… ${Math.floor((100 * status.received) / Math.max(status.total, 1))}%`;
    case "installing":
      return "Installing Multibots…";
    case "updating":
      return "Updating Multibots…";
    default:
      return again ? "Reconnecting to Multibots…" : "Starting Multibots…";
  }
};

// What failed, to select or copy whole, and trying again.
const Failure = ({ error }: { error: string }) => {
  const [retrying, setRetrying] = useState(false);
  const [copied, setCopied] = useState(false);
  const message = messageOf(error);
  return (
    <>
      <p className="runtime-error">{message}</p>
      <div className="runtime-actions">
        <Button
          onClick={() =>
            void navigator.clipboard
              .writeText(message)
              .then(() => setCopied(true))
          }
          size="sm"
          variant="ghost"
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </Button>
        <Button
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void bridge.retryRuntime().finally(() => setRetrying(false));
          }}
          size="sm"
        >
          Try again
        </Button>
      </div>
    </>
  );
};

// What the window shows until the runtime first answers: what is under
// way, or what failed and how to try again. The first time, Multibots
// installs the runtime that keeps the bots running with the window closed.
export const RuntimeScreen = ({ status }: { status: RuntimeStatus }) => {
  const installing =
    status.step === "downloading" || status.step === "installing";
  return (
    <div className="runtime-screen">
      {status.step === "failed" ? (
        <>
          <h1>Multibots couldn't start</h1>
          <Failure error={status.error} />
        </>
      ) : (
        <>
          <h1>
            <Spinner /> {doing(status, false)}
          </h1>
          {installing && (
            <p>
              Your bots keep running in the background, even with this window
              closed.
            </p>
          )}
        </>
      )}
    </div>
  );
};

// The connection's status over the bots the window has already shown,
// which stay as they were while it reconnects.
export const RuntimeNotice = ({ status }: { status: RuntimeStatus }) =>
  status.step === "connected" ? null : (
    <div className="runtime-notice" role="status">
      {status.step === "failed" ? (
        <>
          <strong>Multibots couldn't reconnect</strong>
          <Failure error={status.error} />
        </>
      ) : (
        <strong>
          <Spinner /> {doing(status, true)}
        </strong>
      )}
    </div>
  );
