import type {
  Condition,
  Narrowed,
  Routine,
  Schedule,
  Trigger,
} from "@wrkrsh/multibots-runtime";
import { nextRun } from "./schedule";

// What starts a routine, as servers and windows both read it.

type Started = Pick<Routine, "schedule" | "triggers">;

export const triggersOf = ({ schedule, triggers }: Started): Trigger[] =>
  triggers ?? [
    schedule.kind === "webhook"
      ? { kind: "webhook" }
      : { kind: "schedule", schedule },
  ];

// How a routine keeps what starts it: one time, or its webhook alone, as
// every release has kept it.
export const startedBy = (triggers: Trigger[]): Started => {
  const [first] = triggers;
  const times = triggers.flatMap((trigger) =>
    trigger.kind === "schedule" ? [trigger.schedule] : [],
  );
  const schedule: Schedule = times[0] ?? { kind: "webhook" };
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
