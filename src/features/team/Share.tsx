import { WizardDialog } from "@wrkrsh/wizard";
import { useRef, useState, type FormEvent } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import type { Team, TeamMember } from "../../shared/features/team";
import { messageOf } from "../data";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { UserAvatar } from "../shell/UserAvatar";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { askTeam, awayHold, useTeam } from "./teams";
import "./team.css";

const Person = ({
  id,
  member,
  onProblem,
}: {
  id: string;
  member: TeamMember;
  onProblem: (error: unknown) => void;
}) => {
  const [copied, setCopied] = useState(false);
  const { link, name } = member;
  const remove = async () => {
    if (
      await confirm({
        action: "Remove",
        detail: link
          ? "Their invitation stops working."
          : "Their chat with it is deleted.",
        title: `Remove ${name}?`,
      })
    )
      await askTeam(id, "/owner/remove", { id: member.id }).catch(onProblem);
  };
  return (
    <li className="team-person hover-actions">
      <UserAvatar person={{ name, picture: null }} size={24} />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {link ? (
        <Button
          onBlur={() => setCopied(false)}
          onClick={() =>
            void navigator.clipboard
              .writeText(link)
              .then(() => setCopied(true), onProblem)
          }
          size="sm"
          variant="outline"
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      ) : null}
      <Hint label={`Remove ${name}`}>
        <button
          aria-label={`Remove ${name}`}
          className="icon-button hover-action"
          onClick={() => void remove()}
          type="button"
        >
          <CloseIcon />
        </button>
      </Hint>
    </li>
  );
};

// Everyone in it, each invited by name with a link of their own, good once.
const Access = ({ team }: { team: Team }) => {
  const { id, members, you } = team;
  // Who else is in it isn't known then.
  const hold = awayHold(team);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // Said here, as a toast would be behind the dialog.
  const [problem, setProblem] = useState<string | null>(null);
  const fail = (error: unknown) => setProblem(messageOf(error));
  const ready = Boolean(name.trim()) && !busy && !hold;
  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    askTeam(id, "/owner/invite", { name: name.trim() })
      // The next one may be being written by then.
      .then(() => setName((now) => (now === name ? "" : now)), fail)
      .finally(() => setBusy(false));
  };
  return (
    <div className="team-dialog">
      <WizardTop />
      <h2>Who has access</h2>
      <ul className="team-box team-people">
        <li className="team-person">
          <UserAvatar person={{ name: you, picture: null }} size={24} />
          <span className="min-w-0 flex-1 truncate">{you}</span>
          <span className="text-muted-foreground">Owner</span>
        </li>
        {members?.map((member) => (
          <Person id={id} key={member.id} member={member} onProblem={fail} />
        ))}
      </ul>
      <form className="flex gap-1.5" onSubmit={invite}>
        <Input
          aria-label="Name"
          autoComplete="off"
          autoFocus
          maxLength={40}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setProblem(null);
          }}
          placeholder="Name"
          value={name}
        />
        <Button disabled={!ready} type="submit">
          <Spinner spinning={busy} />
          Invite
        </Button>
      </form>
      {(hold ?? problem) ? (
        <p className="m-0 text-destructive" role="alert">
          {hold ?? problem}
        </p>
      ) : null}
    </div>
  );
};

// The button at the top right of a team bot's chat, with who is in it.
export const Share = ({ bot }: { bot: Bot }) => {
  const team = useTeam(bot);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!team) return null;
  const hold =
    team.role === "member"
      ? `Only ${team.owner} shares ${team.name}`
      : team.gone
        ? `${team.name} was deleted`
        : awayHold(team);
  return (
    <div className="team-corner">
      <Hint label={hold} side="bottom">
        <Button
          aria-disabled={hold !== null || undefined}
          onClick={() => !hold && setOpen(true)}
          ref={button}
          size="sm"
          variant="outline"
        >
          Share
        </Button>
      </Hint>
      <WizardDialog
        finalFocus={button}
        onOpenChange={setOpen}
        open={open}
        title={`Share ${team.name}`}
        trigger={<button hidden type="button" />}
      >
        <Access team={team} />
      </WizardDialog>
    </div>
  );
};
