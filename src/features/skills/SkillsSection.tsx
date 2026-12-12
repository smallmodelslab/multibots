import { WizardDialog } from "@wrkrsh/wizard";
import { cardHold, type Bot } from "@wrkrsh/multibots-runtime";
import { useState } from "react";

import {
  hasSkill,
  type Skill,
  type SkillChoices,
  type SkillsCommands,
} from "../../shared/features/skills";
import { featureKey } from "../../shared/store";
import { Section } from "../bots/Section";
import { featureClient, messageOf, patch, refresh, useAppState } from "../data";
import { Markdown } from "../messages/Markdown";
import { Failure } from "../shell/Failure";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { WizardTop } from "../shell/WizardTop";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { PlaceholderBar } from "../ui/placeholder";
import { Switch } from "../ui/switch";
import "./skills.css";

const skills = featureClient<SkillsCommands>("skills");

// Shows a change at once, while the bots' servers make it; one that fails is
// taken back.
const change = async <T,>(
  key: string,
  ahead: (value: T) => T,
  made: Promise<unknown>,
) => {
  patch(key, ahead);
  await made.catch((error: unknown) => {
    void refresh(key);
    toastError(messageOf(error));
  });
};

const turn = (bot: Bot, { id }: Skill, on: boolean) =>
  change<SkillChoices>(
    featureKey("skills", "choices", bot.id),
    (choices) => ({ ...choices, [id]: on }),
    skills.call("turn", { id, on }, bot.id),
  );

const remove = ({ id }: Skill) =>
  change<Skill[]>(
    featureKey("skills", "library", null),
    (library) => library.filter((skill) => skill.id !== id),
    skills.call("delete", { id }),
  );

// How long a wizard takes to close.
const closing = 160;

// What a skill says, once it is opened.
const Says = ({ skill }: { skill: Skill }) => {
  const says = skills.use("read", { id: skill.id });
  const failure = skills.useFailure("read", { id: skill.id });
  return says === undefined && failure ? (
    <Failure
      message={failure}
      onRetry={() => skills.refresh("read", { id: skill.id })}
    />
  ) : says === undefined ? (
    <div className="flex flex-col gap-2.5">
      {["100%", "86%", "94%", "60%"].map((width, row) => (
        <PlaceholderBar height={12} key={width} row={row} width={width} />
      ))}
    </div>
  ) : (
    <div className="select-text">
      <Markdown text={says ?? ""} />
    </div>
  );
};

// A skill's row, which opens it.
const SkillDialog = ({ skill }: { skill: Skill }) => {
  const [open, setOpen] = useState(false);
  const askToDelete = async () => {
    const yes = await confirm({
      action: "Delete",
      detail: "All your bots lose it.",
      title: `Delete ${skill.name}?`,
    });
    if (!yes) return;
    // The row goes, and the dialog with it, once that has closed.
    setOpen(false);
    await new Promise((closed) => setTimeout(closed, closing));
    await remove(skill);
  };
  return (
    <WizardDialog
      onOpenChange={setOpen}
      open={open}
      title={skill.name}
      trigger={
        <button className="details-row glow min-w-0 flex-1" type="button">
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{skill.name}</span>
            <span className="truncate text-muted-foreground">
              {skill.description}
            </span>
          </span>
        </button>
      }
    >
      <div className="relative flex max-h-[calc(100vh-64px)] flex-col">
        <WizardTop />
        <header className="flex flex-col gap-0.5 p-5 pr-13 pb-3">
          <h2 className="m-0 text-[15px] font-semibold wrap-anywhere">
            {skill.name}
          </h2>
          <p className="m-0 text-muted-foreground wrap-anywhere">
            {skill.description}
          </p>
        </header>
        <div className="skill-says">
          <Says skill={skill} />
        </div>
        <div className="flex justify-end px-5 pb-4">
          <Button
            onClick={() => void askToDelete()}
            size="sm"
            variant="destructive"
          >
            Delete
          </Button>
        </div>
      </div>
    </WizardDialog>
  );
};

// The skills all the user's bots share, each on or off for this one. Bots
// save them from chat.
const SkillsSection = ({ bot }: { bot: Bot }) => {
  const library = skills.use("library", null);
  const choices = skills.use("choices", null, bot.id);
  // Why they can't be turned on or off, as what the server writing the bot
  // has can't be read either then.
  const hold = cardHold("skills", bot, useAppState()?.hosts ?? []);
  if (!library?.length || !(choices || hold)) return null;
  return (
    <Section title="Skills">
      <ul className="boxed boxed-switches">
        {library.map((skill) => {
          const on = hasSkill(skill, choices ?? {});
          return (
            <li key={skill.id}>
              <SkillDialog skill={skill} />
              <Hint label={hold}>
                <Switch
                  aria-disabled={hold !== null}
                  aria-label={`${skill.name}: ${on ? "on" : "off"}`}
                  checked={on}
                  className="aria-disabled:opacity-50"
                  onCheckedChange={(next) => void turn(bot, skill, next)}
                  readOnly={hold !== null}
                />
              </Hint>
            </li>
          );
        })}
      </ul>
    </Section>
  );
};

export default SkillsSection;
