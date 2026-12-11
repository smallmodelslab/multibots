import { senders } from "@wrkrsh/webhooks";
import { tool } from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  routineLimits,
  type Narrowed,
  type Routine,
  type Trigger,
} from "@wrkrsh/multibots-runtime";
import type { TriggersCommands } from "../../shared/features/triggers";
import {
  nextOf,
  schedulesOf,
  startedBy,
  triggersOf,
} from "../../shared/routines";
import { defineFeature, type FeatureHost, type Run } from "../features";
import { sameTimes, scheduleOf, times, type Time } from "./triggers/schedule";
import {
  isPage,
  lookAround,
  nextLook,
  startLooking,
  watch,
  watched,
  watchesOf,
  watchLimits,
} from "./triggers/watch";

// A bot's routines as it sets them, with everything that may start one: times,
// a webhook, and what features have them wait for (`host.routines.kinds`),
// among them this one's own watch of an app or a page.

const narrowed = {
  where: z
    .array(
      z.object({
        field: z
          .string()
          .min(1)
          .describe("The path of a field, as “body.action”"),
        is: z.enum(["is", "isNot", "contains", "lacks"]),
        values: z
          .array(z.string())
          .min(1)
          .max(50)
          .describe("Any of them, in any case"),
      }),
    )
    .min(1)
    .max(10)
    .optional()
    .describe("Conditions on the fields of what happened, every one of them"),
  only: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Which ones count, in words, when no field says it, as “a customer complains”: each is checked against it before a run starts",
    ),
};

// What a bot gives as a trigger: a time, its webhook, or one of the kinds.
type Given =
  | Time
  | ({ kind: "webhook" } & Narrowed)
  | ({ kind: string; spec: unknown } & Narrowed);

export const triggersInput = (kinds: FeatureHost["routines"]["kinds"]) =>
  z.array(triggerInput(kinds)).min(1).max(routineLimits.triggers);
const triggerInput = (kinds: FeatureHost["routines"]["kinds"]) =>
  z.discriminatedUnion("kind", [
    ...times,
    z
      .object({ kind: z.literal("webhook"), ...narrowed })
      .describe(
        "Something POSTs to the routine's webhook, and you get what it sent. Its fields are `body`, parsed when it is JSON, and `headers`",
      ),
    ...[...kinds].map(([on, { about, input }]) =>
      z
        .object({ kind: z.literal(on), spec: input, ...narrowed })
        .describe(about),
    ),
  ]) as unknown as z.ZodType<Given>;

const isTime = (given: Given): given is Time =>
  times.some(({ shape }) => shape.kind.value === given.kind);

// How a routine keeps what a bot gave, its times in `timeZone`.
export const triggerOf = (
  given: Given,
  kinds: FeatureHost["routines"]["kinds"],
  timeZone: string,
): Trigger => {
  if (isTime(given))
    return { kind: "schedule", schedule: scheduleOf(given, timeZone) };
  const { only, where } = given;
  const narrow = { ...(where && { where }), ...(only && { only }) };
  if (!("spec" in given)) return { kind: "webhook", ...narrow };
  return {
    kind: "event",
    on: given.kind,
    spec: given.spec,
    words: kinds.get(given.kind)!.text(given.spec),
    ...narrow,
  };
};

const limit = (over: boolean, what: string) => {
  if (over) throw new Error(what);
};

// What holds a routine's triggers to their limits, a new one's without an id.
export const checkLimits = (
  triggers: Trigger[],
  routineId: string | null,
  host: FeatureHost,
) => {
  limit(
    triggers.filter(({ kind }) => kind === "webhook").length > 1,
    "A routine has one webhook: narrow it, or make another routine.",
  );
  const watches = triggers.filter(
    (trigger) => trigger.kind === "event" && trigger.on === watched,
  );
  limit(
    watches.length > watchLimits.routine,
    `A routine watches at most ${watchLimits.routine} apps or pages.`,
  );
  const pages = watches.filter((trigger) =>
    isPage((trigger as { spec: unknown }).spec),
  ).length;
  const others = host.routines
    .all()
    .flatMap(([, routines]) => routines)
    .filter(({ id }) => id !== routineId)
    .flatMap(watchesOf)
    .filter(({ spec }) => isPage(spec)).length;
  limit(
    pages > 0 && pages + others > watchLimits.pages,
    `The user's routines watch at most ${watchLimits.pages} web pages, and ${others} are watched by others.`,
  );
};

const answer = (routines: Routine[]) =>
  routines.map(({ enabled, id, title }) => ({ enabled, id, title }));

// Sets a routine of a bot's, from its run or turn: the one of its id as it is
// changed, or a new one. It is on unless it says otherwise; one changed stays
// as it was, and keeps its next time while its times stay the same. Settles
// with what trying its new triggers found, for the bot.
export const setRoutine = async (
  host: FeatureHost,
  botId: string,
  {
    enabled,
    id,
    instructions,
    title,
    triggers,
  }: Pick<Routine, "id" | "instructions" | "title"> & {
    enabled?: boolean;
    triggers: Trigger[];
  },
  signal = new AbortController().signal,
) => {
  const current = host.routines.of(botId);
  const changed = current.find((each) => each.id === id);
  limit(
    !changed && current.length >= routineLimits.routines,
    `A bot has at most ${routineLimits.routines} routines.`,
  );
  checkLimits(triggers, id, host);
  const checks: string[] = [];
  const known = new Set(
    (changed ? triggersOf(changed) : []).map((trigger) =>
      JSON.stringify(trigger),
    ),
  );
  for (const trigger of triggers) {
    if (trigger.kind !== "event" || known.has(JSON.stringify(trigger)))
      continue;
    const said = await host.routines.kinds
      .get(trigger.on)
      ?.check?.(trigger.spec, { botId, host, routineId: id, signal });
    if (said) checks.push(said);
  }
  const started = startedBy(triggers);
  // Checks can take a while: the user may have paused it since, or
  // deleted it.
  await host.routines.change(botId, (routines) => {
    const was = routines.find((each) => each.id === id);
    if (changed && !was) throw new Error("The user has deleted that routine.");
    const now = Date.now();
    const routine: Routine = {
      enabled: enabled ?? was?.enabled ?? true,
      id,
      instructions,
      nextRunAt:
        was &&
        was.nextRunAt !== null &&
        was.nextRunAt > now &&
        sameTimes(schedulesOf(was), schedulesOf(started))
          ? was.nextRunAt
          : nextOf(started, now),
      ...started,
      title,
    };
    return was
      ? routines.map((each) => (each === was ? routine : each))
      : [...routines, routine];
  });
  return checks;
};

const tools = ({ botId, host, importing }: Run) => ({
  set_routine: tool({
    description:
      "Create a routine that wakes you with its instructions whenever one of its triggers starts it, or change one by its id.",
    inputSchema: z.object({
      id: z
        .string()
        .optional()
        .describe(
          "Only to change one of your routines; leave it out to create one",
        ),
      title: z.string().min(1).max(100),
      instructions: z.string().min(1).max(2000),
      triggers: triggersInput(host.routines.kinds)
        .optional()
        .describe(
          "What starts it, any one of them; left out, one you change keeps its own",
        ),
      enabled: z
        .boolean()
        .optional()
        .describe(
          "false to leave it paused, for the user to turn on among your details; left out, one you change stays as it is",
        ),
    }),
    // One changed keeps its time zone.
    execute: async (
      { enabled, id, instructions, title, triggers: given },
      { abortSignal },
    ) => {
      const current = host.routines.of(botId);
      const changed = id ? current.find((each) => each.id === id) : undefined;
      if (id && !changed) throw new Error(`No routine has the id ${id}.`);
      if (!given && !changed) throw new Error("Say what starts it: triggers.");
      const timeZone =
        (changed ? schedulesOf(changed) : []).flatMap((schedule) =>
          "timeZone" in schedule ? [schedule.timeZone] : [],
        )[0] ?? host.timeZone();
      const checks = await setRoutine(
        host,
        botId,
        {
          enabled: importing() ? false : enabled,
          id: changed?.id ?? randomUUID(),
          instructions,
          title,
          triggers: given
            ? given.map((each) =>
                triggerOf(each, host.routines.kinds, timeZone),
              )
            : triggersOf(changed!),
        },
        abortSignal,
      );
      return { checks, routines: answer(host.routines.of(botId)) };
    },
  }),
  delete_routine: tool({
    description: "Delete one of your routines by its id.",
    inputSchema: z.object({ id: z.string() }),
    execute: async ({ id }) => {
      await remove(host, botId, id);
      return answer(host.routines.of(botId));
    },
  }),
});

const remove = (host: FeatureHost, botId: string, routineId: string) =>
  host.routines.change(botId, (routines) =>
    routines.filter(({ id }) => id !== routineId),
  );

// Who may call a webhook, and how each is set up, for the bot to tell the user
// which to pick.
const senderChoices = Object.values(senders)
  .map(({ label, setup }) => `${label}: ${setup}`)
  .join(" ");

const prompt = ({ botId, host }: Run) =>
  [
    `Routines wake you at set times, or when something happens. Set one with set_routine when the user wants something done later, regularly, or whenever something happens, picking the triggers that fit; tell them when it runs. For what happens in an app, use the app's own trigger when there is one, else a webhook when the app can call one, else a watch. Keep a trigger as narrow as what the user asked for: every run spends their usage. The user opens a webhook routine among your details to copy its URL and pick who calls it; tell them which to pick: ${senderChoices} You never see a webhook's secrets. A routine you change keeps its own timeZone, if it has one.`,
    `Your routines: ${JSON.stringify(
      host.routines.of(botId).map((routine) => ({
        enabled: routine.enabled,
        id: routine.id,
        instructions: routine.instructions,
        title: routine.title,
        triggers: triggersOf(routine).map((trigger) =>
          trigger.kind === "schedule" ? trigger.schedule : trigger,
        ),
      })),
    )}`,
  ].join("\n\n");

export const triggers = defineFeature<TriggersCommands>({
  commands: {
    delete: async ({ routineId }, { botId, host }) => {
      await remove(host, botId!, routineId);
      return null;
    },
    test: async ({ routineId }, { botId, host }) => {
      await host.routines.test(botId!, routineId);
      return null;
    },
  },
  name: "triggers",
  next: nextLook,
  prompt,
  start: startLooking,
  tick: lookAround,
  tools,
  triggers: { [watched]: watch },
});
