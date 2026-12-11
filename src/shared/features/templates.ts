import {
  routineLimits,
  type Bot,
  type Trigger,
} from "@wrkrsh/multibots-runtime";
import { z } from "zod";

import { appearanceSchema } from "../../features/avatars/appearance";
import { describeOne } from "../routines";

// A bot as its user shares it, for someone else to start from the same: how it
// looks, its instructions, its routines and its skills; never its
// conversation, memories, files, logins or computer. The relay
// (relay/src/template.ts) keeps it at a link while it is shared.

const day = z.number().int().min(0).max(6);
const minuteOfDay = z.number().int().min(0).max(1440);
// When a routine runs, in the time zone of whoever has the copy.
const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({
    days: z.array(day).min(1).max(7),
    hour: z.number().int().min(0).max(23),
    kind: z.literal("weekly"),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    days: z.array(day).min(1).max(7),
    from: minuteOfDay,
    kind: z.literal("every"),
    minutes: z.number().int().min(routineLimits.minutes).max(1440),
    until: minuteOfDay,
  }),
]);
const narrowed = {
  only: z.string().optional(),
  where: z
    .array(
      z.object({
        field: z.string(),
        is: z.enum(["is", "isNot", "contains", "lacks"]),
        values: z.array(z.string()),
      }),
    )
    .optional(),
};
// What starts a routine: for a webhook, one of the copy's own; for what a
// feature has it wait for, what its kind says may go (`TriggerKind.shared`),
// and `words`, how that says it.
const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("schedule"), schedule: scheduleSchema }),
  z.object({ kind: z.literal("webhook"), ...narrowed }),
  z.object({
    kind: z.literal("event"),
    on: z.string(),
    spec: z.unknown(),
    words: z.string(),
    ...narrowed,
  }),
]);

export const templateSchema = z.object({
  appearance: appearanceSchema,
  instructions: z.string(),
  name: z.string().trim().min(1).max(200),
  routines: z
    .array(
      z.object({
        instructions: z.string(),
        title: z.string().min(1).max(200),
        triggers: z.array(triggerSchema).min(1).max(routineLimits.triggers),
      }),
    )
    .max(routineLimits.routines),
  skills: z
    .array(
      z.object({
        content: z.string(),
        description: z.string(),
        name: z.string().min(1).max(200),
      }),
    )
    .max(200),
});
export type Template = z.infer<typeof templateSchema>;

// The most a template takes, as JSON.
export const templateLimit = 256 * 1024;

// A template's id, as its link has it.
export const templateId = /^[0-9a-f]{32}$/;

// A template's trigger in a time zone; and a bot's as a template has it, null
// for what is its user's own, such as a date.
export type SharedTrigger = Template["routines"][number]["triggers"][number];
export const triggerIn = (trigger: SharedTrigger, timeZone: string): Trigger =>
  trigger.kind === "schedule"
    ? { ...trigger, schedule: { ...trigger.schedule, timeZone } }
    : trigger;
export const triggerOf = (trigger: Trigger): SharedTrigger | null =>
  triggerSchema.safeParse(trigger).data ?? null;

// What starts a template's routine, a line each, with what narrows it.
export const startsOf = (
  { triggers }: Template["routines"][number],
  timeZone: string,
) =>
  triggers.flatMap((trigger) => {
    const { narrowed, text } = describeOne(
      triggerIn(trigger, timeZone),
      null,
      undefined,
    );
    return [text, ...narrowed];
  });

// What looks like it should not be shared, where in the template it is, and
// enough of it for the user to find it.
export type Leak = { what: string; where: string; excerpt: string };

// What a card that asks whether to share a bot holds.
export type TemplateCard = {
  name: string;
  // Until it is answered.
  template?: Template;
  leaks?: Leak[];
  // Whether there is a link, whose copy this one replaces.
  update: boolean;
  // Where it is shared, once it is, and whether it still is.
  link?: string;
  off?: boolean;
};

export type TemplatesCommands = {
  // About a bot: its link, while it is shared.
  shared: { input: null; result: { link: string } | null };
  // Shows what sharing the bot would hold, as a card to publish it from.
  build: { input: null; result: null };
  // Turns the bot's link off.
  remove: { input: null; result: null };
  // About none: what a link holds, null when it is off.
  read: { input: { id: string }; result: Template | null };
  // Makes the user a copy, `id` being the new bot's, so that asking again
  // makes no other.
  add: { input: { id: string; template: Template }; result: Bot };
};
