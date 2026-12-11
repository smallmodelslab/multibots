import { WizardDialog } from "@wrkrsh/wizard";
import { useState } from "react";

import { messageOf } from "../data";
import type { DialogProps } from "../feature";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { listed, team } from "./teams";
import "./team.css";

// Joins a team bot someone shares, by the link they sent.
const Join = ({ onJoined }: { onJoined: (id: string) => void }) => {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = Boolean(link.trim()) && !busy;
  return (
    <form
      className="team-dialog"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        setBusy(true);
        setProblem(null);
        team
          .call("join", { link: link.trim() })
          .then(listed)
          .then(onJoined, (error: unknown) => setProblem(messageOf(error)))
          .finally(() => setBusy(false));
      }}
    >
      <WizardTop />
      <h2>Join a team bot</h2>
      <Input
        aria-label="Invitation link"
        autoComplete="off"
        autoFocus
        disabled={busy}
        onChange={(event) => {
          setLink(event.currentTarget.value);
          setProblem(null);
        }}
        placeholder="Paste the link you were sent"
        spellCheck={false}
        value={link}
      />
      {problem ? (
        <p className="m-0 text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
      <footer className="team-foot">
        <Button disabled={!ready} type="submit">
          <Spinner spinning={busy} />
          Join
        </Button>
      </footer>
    </form>
  );
};

export const JoinTeamBot = ({
  finalFocus,
  onOpenChange,
  onSelect,
  open,
}: DialogProps) => (
  <WizardDialog
    finalFocus={finalFocus}
    onOpenChange={onOpenChange}
    open={open}
    title="Join a team bot"
    trigger={<button hidden type="button" />}
  >
    <Join
      onJoined={(id) => {
        onOpenChange(false);
        onSelect({ id });
      }}
    />
  </WizardDialog>
);
