import { useState, type FormEvent } from "react";

import type { Connector } from "../../shared/features/connectors";
import { messageOf, useAppState } from "../data";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { connectors, useAttempts } from "./connectors";
import "./connectors.css";

// Finishes a sign-in begun on another computer, where the browser here can't
// come back to: the user pastes the address it ended on. Nothing for one
// that finishes by itself.
export const FinishSignIn = ({ connector }: { connector: Connector }) => {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const server = useAttempts()[connector.id]?.server;
  const self = useAppState()?.hosts.find((host) => host.self);
  if (connector.status !== "connecting" || !server || server === self?.id)
    return null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !address.trim()) return;
    setBusy(true);
    try {
      await connectors.call(
        "finish",
        { address: address.trim(), id: connector.id },
        undefined,
        server,
      );
    } catch (error) {
      toastError(messageOf(error));
    }
    setBusy(false);
  };
  return (
    <form className="finish-sign-in" onSubmit={(event) => void submit(event)}>
      <Hint label="The browser ends on a page that doesn't load. Copy its address here.">
        <Input
          aria-label={`The address your browser ended on for ${connector.name}`}
          autoComplete="off"
          className="h-7"
          onChange={(event) => setAddress(event.currentTarget.value)}
          placeholder="Paste its address"
          spellCheck={false}
          value={address}
        />
      </Hint>
      <Hint label={address.trim() ? null : "Paste the address first"}>
        <Button
          disabled={busy || !address.trim()}
          focusableWhenDisabled
          size="sm"
          type="submit"
        >
          Finish
        </Button>
      </Hint>
    </form>
  );
};
