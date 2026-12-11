import { WizardDialog } from "@wrkrsh/wizard";
import type { Bot } from "@wrkrsh/multibots-runtime";
import { useState } from "react";

import {
  hasSkill,
  type Skill,
  type SkillChoices,
  type SkillsCommands,
} from "../../shared/features/skills";
import { featureKey } from "../../shared/store";
import { Section } from "../bots/Section";
import { featureClient, messageOf, patch, refresh } from "../data";
import { Markdown } from "../messages/Markdown";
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

const remove = async ({ id, name }: Skill) => {
  if (
    !(await confirm({
      action: "Delete",
      detail: "All your bots lose it.",
      title: `Delete ${name}?`,
    }))
  )
    return;
  await change<Skill[]>(
    featureKey("skills", "library", null),
    (library) => library.filter((skill) => skill.id !== id),
    skills.call("delete", { id }),
  );
};

// What a skill says, once it is opened.
const Says = ({ skill }: { skill: Skill }) => {
  const says = skills.use("read", { id: skill.id });
  return says === undefined ? (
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
            onClick={() => void remove(skill)}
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
  if (!library?.length || !choices) return null;
  return (
    <Section title="Skills">
      <ul className="m-0 -ml-2 flex list-none flex-col gap-1 p-0">
        {library.map((skill) => {
          const on = hasSkill(skill, choices);
          return (
            <li className="flex items-center gap-2" key={skill.id}>
              <SkillDialog skill={skill} />
              <Switch
                aria-label={`${skill.name}: ${on ? "on" : "off"}`}
                checked={on}
                onCheckedChange={(next) => void turn(bot, skill, next)}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
};

export default SkillsSection;
