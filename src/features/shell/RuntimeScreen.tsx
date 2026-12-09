import { useState } from "react";

import { Button } from "@/features/ui/button";
import { Spinner } from "@/features/ui/spinner";
import type { RuntimeStatus } from "../../shared/bridge";
import { bridge, messageOf } from "../data";

const doing = (status: RuntimeStatus) => {
  switch (status.step) {
    case "downloading":
      return `Installing Multibots… ${Math.floor((100 * status.received) / Math.max(status.total, 1))}%`;
    case "installing":
      return "Installing Multibots…";
    case "updating":
      return "Updating Multibots…";
    default:
      return "Starting Multibots…";
  }
};

// What the window shows until the runtime answers: what is under way, or
// what failed and how to try again. The first time, Multibots installs the
// runtime that keeps the bots running with the window closed.
export const RuntimeScreen = ({ status }: { status: RuntimeStatus }) => {
  const [retrying, setRetrying] = useState(false);
  const installing =
    status.step === "downloading" || status.step === "installing";
  return (
    <div className="runtime-screen">
      {status.step === "failed" ? (
        <>
          <h1>Multibots couldn't start</h1>
          <p>{messageOf(status.error)}</p>
          <Button
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              void bridge.retryRuntime().finally(() => setRetrying(false));
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <>
          <h1>
            <Spinner /> {doing(status)}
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
