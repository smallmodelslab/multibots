import { useState } from "react";

import type { Bot, BotDetail } from "@wrkrsh/multibots-runtime";
import type { Team, TeamLesson } from "../../shared/features/team";
import { AppearanceSection } from "../avatars/AppearanceSection";
import { BotWhiteboard } from "../bots/BotWhiteboard";
import { Commands, DetailsPanel, LibraryTab, useField } from "../bots/Details";
import { Section } from "../bots/Section";
import { useBotDetail } from "../data";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import Routines from "../triggers/Routines";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import {
  askTeam,
  awayHold,
  change,
  report,
  sharedWith,
  toReview,
  useTeam,
} from "./teams";
import "./team.css";

type Tab = "details" | "library" | "knowledge";

// Another key for everyone's chats to run on.
const KeySection = ({ id }: { id: string }) => {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = Boolean(key.trim()) && !busy;
  return (
    <Section title="Anthropic API key">
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          setBusy(true);
          askTeam(id, "/owner/key", { key: key.trim() })
            .then(() => setKey(""), report)
            .finally(() => setBusy(false));
        }}
      >
        <Input
          aria-label="Anthropic API key"
          autoComplete="off"
          onChange={(event) => setKey(event.currentTarget.value)}
          placeholder="Paste another to change it"
          type="password"
          value={key}
        />
        <Button disabled={!ready} type="submit" variant="outline">
          <Spinner spinning={busy} />
          Save
        </Button>
      </form>
    </Section>
  );
};

const Owned = ({ bot, team }: { bot: Bot; team: Team }) => {
  const instructions = useField(team.instructions ?? "", (value) =>
    change(team.id, { instructions: value }),
  );
  const hold = awayHold(team);
  return (
    <Hint label={hold} side="left">
      <fieldset className="team-owned" disabled={hold !== null}>
        <Section title="Instructions">
          <textarea
            {...instructions}
            aria-label="Instructions"
            className="details-instructions"
            maxLength={2000}
            placeholder={hold ?? "What's it for?"}
            rows={4}
          />
        </Section>
        <AppearanceSection bot={bot} onChange={(to) => change(team.id, to)} />
        <KeySection id={team.id} />
      </fieldset>
    </Hint>
  );
};

const DetailsTab = ({
  bot,
  detail,
  team,
}: {
  bot: Bot;
  detail: BotDetail | null | undefined;
  team: Team;
}) => (
  <>
    <Section title="Whiteboard">
      <BotWhiteboard bot={bot} />
    </Section>
    {team.role === "owner" ? <Owned bot={bot} team={team} /> : null}
    {detail ? (
      <Routines bot={bot} detail={detail} hold={awayHold(team)} />
    ) : null}
    {detail ? <Commands detail={detail} /> : null}
  </>
);

// What a member taught it, for its owner to let everyone's chats have or not.
const Suggestion = ({ lesson, team }: { lesson: TeamLesson; team: Team }) => {
  const [busy, setBusy] = useState(false);
  const replaced = team.lessons?.find(({ id }) => id === lesson.replaces);
  const decide = (keep: boolean) => {
    setBusy(true);
    askTeam(team.id, "/owner/review", { id: lesson.id, keep })
      .catch(report)
      .finally(() => setBusy(false));
  };
  return (
    <li className="team-lesson">
      <span className="select-text">{lesson.text}</span>
      {replaced ? (
        <span className="text-muted-foreground select-text">
          In place of: {replaced.text}
        </span>
      ) : null}
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {lesson.by}
        </span>
        <Button
          disabled={busy}
          onClick={() => decide(false)}
          size="sm"
          variant="outline"
        >
          Reject
        </Button>
        <Button disabled={busy} onClick={() => decide(true)} size="sm">
          Approve
        </Button>
      </span>
    </li>
  );
};

const Learned = ({ lesson, team }: { lesson: TeamLesson; team: Team }) => {
  const forget = async () => {
    if (
      await confirm({
        action: "Forget",
        detail: lesson.text,
        title: `Should ${team.name} forget this?`,
      })
    )
      await askTeam(team.id, "/owner/review", {
        id: lesson.id,
        keep: false,
      }).catch(report);
  };
  return (
    <li className="team-learned hover-actions">
      <span className="min-w-0 flex-1 select-text">{lesson.text}</span>
      <Hint label="Forget">
        <button
          aria-label={`Forget: ${lesson.text}`}
          className="icon-button hover-action"
          onClick={() => void forget()}
          type="button"
        >
          <CloseIcon />
        </button>
      </Hint>
    </li>
  );
};

const KnowledgeTab = ({ team }: { team: Team }) => {
  const hold = awayHold(team);
  if (hold) return <p className="m-0 text-muted-foreground">{hold}</p>;
  const waiting = toReview(team);
  const known = (team.lessons ?? [])
    .filter((lesson) => !lesson.waiting)
    .toReversed();
  return (
    <>
      {waiting.length ? (
        <Section title="To review">
          <ul className="team-box">
            {waiting.map((lesson) => (
              <Suggestion key={lesson.id} lesson={lesson} team={team} />
            ))}
          </ul>
        </Section>
      ) : null}
      {known.length ? (
        <Section title="Recently learned">
          <ul className="team-box">
            {known.map((lesson) => (
              <Learned key={lesson.id} lesson={lesson} team={team} />
            ))}
          </ul>
        </Section>
      ) : waiting.length ? null : (
        <p className="m-0 text-muted-foreground">
          Nothing learned yet. Tell it what everyone should know.
        </p>
      )}
    </>
  );
};

// Beside a team bot's chat: what is the user's own of it, its whiteboard,
// routines and files, and for its owner what it is and what it learned.
export const TeamDetails = ({
  bot,
  onClose,
}: {
  bot: Bot;
  onClose: () => void;
}) => {
  const team = useTeam(bot);
  const detail = useBotDetail(bot.id);
  const [tab, setTab] = useState<Tab>("details");
  if (!team) return null;
  const owns = team.role === "owner" && !team.gone;
  const waiting = toReview(team).length;
  return (
    <DetailsPanel
      bot={bot}
      note={sharedWith(team)}
      onClose={onClose}
      onName={owns ? (name) => change(team.id, { name }) : null}
      onTab={setTab}
      tab={tab}
      tabs={
        team.gone
          ? []
          : [
              ["details", "Details"],
              ["library", "Library"],
              ...(owns
                ? [
                    [
                      "knowledge",
                      waiting ? `Knowledge (${waiting})` : "Knowledge",
                    ] as const,
                  ]
                : []),
            ]
      }
    >
      {team.gone ? null : tab === "library" ? (
        detail ? (
          <LibraryTab bot={bot} detail={detail} />
        ) : null
      ) : tab === "knowledge" ? (
        <KnowledgeTab team={team} />
      ) : (
        <DetailsTab bot={bot} detail={detail} team={team} />
      )}
    </DetailsPanel>
  );
};
