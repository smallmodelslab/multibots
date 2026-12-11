import type {
  Condition,
  Narrowed,
  Routine,
  Schedule,
  Trigger,
  Webhook,
} from "@wrkrsh/multibots-runtime";
import { senders } from "@wrkrsh/webhooks";
import { describeSchedule, nextRun } from "./schedule";

// What starts a routine, as servers and windows both read it.

type Started = Pick<Routine, "schedule" | "triggers">;

export const triggersOf = ({ schedule, triggers }: Started): Trigger[] =>
  triggers ?? [
    schedule.kind === "webhook"
      ? { kind: "webhook" }
      : { kind: "schedule", schedule },
  ];

// How a routine keeps what starts it: one time, or its webhook alone, as
// every release has kept it. Of more, a server of before them goes by
// `schedule`, which is what it would otherwise undo: it deletes a webhook it
// sees no use for, and a whole routine once a one-off has passed.
export const startedBy = (triggers: Trigger[]): Started => {
  const [first] = triggers;
  const schedule: Schedule = (triggers.length === 1 ||
  !triggers.some(({ kind }) => kind === "webhook")
    ? triggers.flatMap((trigger) =>
        trigger.kind === "schedule" &&
        (triggers.length === 1 || trigger.schedule.kind !== "once")
          ? [trigger.schedule]
          : [],
      )[0]
    : undefined) ?? { kind: "webhook" };
  const plain =
    triggers.length === 1 &&
    (first!.kind === "schedule" ||
      (first!.kind === "webhook" && !first!.where && !first!.only));
  return plain ? { schedule } : { schedule, triggers };
};

// The times that start it.
export const schedulesOf = (routine: Started) =>
  triggersOf(routine).flatMap((trigger) =>
    trigger.kind === "schedule" ? [trigger.schedule] : [],
  );

export const hooked = (routine: Started) =>
  triggersOf(routine).some(({ kind }) => kind === "webhook");

// When it next comes due after `after`; null when no time starts it again.
export const nextOf = (routine: Started, after: number) => {
  let next: number | null = null;
  for (const schedule of schedulesOf(routine)) {
    const at = nextRun(schedule, after);
    if (at !== null && (next === null || at < next)) next = at;
  }
  return next;
};

// A routine without the one-off times that have passed; null once nothing is
// left to start it.
export const withoutPast = <T extends Started>(
  routine: T,
  now: number,
): T | null => {
  const all = triggersOf(routine);
  const left = all.filter(
    (trigger) =>
      trigger.kind !== "schedule" ||
      trigger.schedule.kind !== "once" ||
      trigger.schedule.at > now,
  );
  if (left.length === all.length) return routine;
  const { schedule: _, triggers: __, ...rest } = routine;
  return left.length ? ({ ...rest, ...startedBy(left) } as T) : null;
};

// A field of something that happened, by its path; a part of JSON kept as
// text is read too.
const fieldOf = (item: unknown, path: string) => {
  let value = item;
  for (const name of path.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    const held = value as Record<string, unknown>;
    // A header's name, say, is written in any case.
    const key = Object.hasOwn(held, name)
      ? name
      : Object.keys(held).find(
          (each) => each.toLowerCase() === name.toLowerCase(),
        );
    if (key === undefined) return undefined;
    value = held[key];
  }
  return value;
};

const texts = (value: unknown): string[] =>
  value === undefined || value === null
    ? []
    : Array.isArray(value)
      ? value.flatMap(texts)
      : [
          (typeof value === "object"
            ? JSON.stringify(value)
            : String(value)
          ).toLowerCase(),
        ];

const meets = (item: unknown, { field, is, values }: Condition) => {
  const held = texts(fieldOf(item, field));
  const wanted = values.map((value) => value.toLowerCase());
  const found =
    is === "is" || is === "isNot"
      ? held.some((text) => wanted.includes(text))
      : held.some((text) => wanted.some((value) => text.includes(value)));
  return is === "is" || is === "contains" ? found : !found;
};

// What of something that happened meets a trigger's conditions.
export const meeting = <T>(items: T[], { where }: Narrowed) =>
  where?.length
    ? items.filter((item) => where.every((each) => meets(item, each)))
    : items;

// What a routine's webhook waits for before it takes its sender's requests, or
// null once it takes them.
export const webhookWait = (routine: Routine, webhook: Webhook | undefined) =>
  !hooked(routine) || !webhook
    ? null
    : webhook.secret === null
      ? "needs its secret"
      : webhook.registered
        ? null
        : "not registered yet";

const anyOf = (values: string[]) =>
  values.map((value) => `“${value}”`).join(" or ");
const conditionText = ({ field, is, values }: Condition) =>
  `${field} ${{ contains: "has", is: "is", isNot: "is not", lacks: "has no" }[is]} ${anyOf(values)}`;

// What narrows a trigger: "Only when body.action is “opened”", "Only: a
// customer complains".
const narrowedText = ({ only, where = [] }: Narrowed) => [
  ...(where.length
    ? [`Only when ${where.map(conditionText).join(" and ")}`]
    : []),
  ...(only ? [`Only: ${only}`] : []),
];

// A trigger as the user reads it: when it runs; for a webhook who calls it,
// as "Webhook · GitHub"; or what it waits for, as its feature says it.
export const describeOne = (
  trigger: Trigger,
  nextRunAt: number | null,
  webhook: Webhook | undefined,
) => ({
  narrowed: trigger.kind === "schedule" ? [] : narrowedText(trigger),
  text:
    trigger.kind === "schedule"
      ? describeSchedule(trigger.schedule, nextRunAt)
      : trigger.kind === "event"
        ? trigger.words
        : webhook
          ? `Webhook · ${senders[webhook.sender].label}`
          : "Webhook",
});

// What wakes a routine, in a line: the first of its triggers, and how many
// more there are.
export const describeSource = (
  routine: Routine,
  webhook: Webhook | undefined,
) => {
  const [first, ...more] = triggersOf(routine);
  const { text } = describeOne(first!, routine.nextRunAt, webhook);
  return more.length ? `${text}, and ${more.length} more` : text;
};

// A routine's line in a list: what wakes it, and what a webhook waits for,
// as "Webhook · Stripe · needs its secret".
export const describeTrigger = (
  routine: Routine,
  webhook: Webhook | undefined,
) => {
  const wait = webhookWait(routine, webhook);
  const source = describeSource(routine, webhook);
  return wait ? `${source} · ${wait}` : source;
};
