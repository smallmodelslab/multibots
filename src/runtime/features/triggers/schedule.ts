import { z } from "zod";

import {
  routineLimits,
  type Schedule,
  type Trigger,
} from "@wrkrsh/multibots-runtime";

// The times a bot gives a routine, and as the routine keeps them.

const days = z
  .array(
    z.enum([
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
    ]),
  )
  .min(1);
const time = z
  .string()
  .regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/)
  .describe("24-hour time, HH:MM; 24:00 is the day's end");

export const times = [
  z.object({
    kind: z.literal("once"),
    at: z.string().describe("ISO 8601 date-time with its offset"),
  }),
  z.object({ kind: z.literal("weekly"), days, time }),
  z.object({
    kind: z.literal("every"),
    minutes: z.number().int().min(routineLimits.minutes).max(1440),
    days,
    from: time,
    until: time,
  }),
] as const;
export type Time = z.infer<(typeof times)[number]>;

const minutesOf = (value: string) => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours! * 60 + minutes!;
};

const dayNumbers = (names: z.infer<typeof days>) =>
  [...new Set(names)]
    .map((name) => days.element.options.indexOf(name))
    .sort((a, b) => a - b);

// A schedule, its times in `timeZone`.
export const scheduleOf = (
  input: Time,
  timeZone: string,
): Extract<Trigger, { kind: "schedule" }>["schedule"] => {
  if (input.kind === "once") {
    const at = Date.parse(input.at);
    if (Number.isNaN(at)) throw new Error("at is not a date-time.");
    if (at <= Date.now()) throw new Error("at has passed.");
    return { at, kind: "once" };
  }
  if (input.kind === "weekly") {
    const minutes = minutesOf(input.time);
    // 24:00, the day's end, is the next day's midnight.
    const end = minutes === 24 * 60;
    return {
      days: dayNumbers(input.days)
        .map((day) => (end ? (day + 1) % 7 : day))
        .sort((a, b) => a - b),
      hour: end ? 0 : Math.floor(minutes / 60),
      kind: "weekly",
      minute: minutes % 60,
      timeZone,
    };
  }
  const from = minutesOf(input.from);
  const until = minutesOf(input.until);
  if (until <= from)
    throw new Error("until must be later in the day than from.");
  return {
    days: dayNumbers(input.days),
    from,
    kind: "every",
    minutes: input.minutes,
    timeZone,
    until,
  };
};

// Whether two routines' times are the same, whatever order their fields were
// kept in.
export const sameTimes = (a: Schedule[], b: Schedule[]) => {
  const fields = [...a, ...b].flatMap((each) => Object.keys(each)).sort();
  return JSON.stringify(a, fields) === JSON.stringify(b, fields);
};
