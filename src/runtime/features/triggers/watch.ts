import { createHash, randomUUID } from "node:crypto";
import { asSchema } from "ai";
import { z } from "zod";

import type { Routine } from "@wrkrsh/multibots-runtime";
import { triggersOf } from "../../../shared/routines";
import {
  defineTrigger,
  type FeatureHost,
  type RoutineEvent,
} from "../../features";
import { pageText } from "./page";

// A routine that looks at an app or a web page on an interval, with no model,
// and runs once what it finds has changed. What is there at the first look
// counts as seen, and so does what changed while the routine was paused.

const source = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("page"),
    url: z.url({ protocol: /^https?$/ }),
    selector: z
      .string()
      .optional()
      .describe(
        "A CSS selector for the parts to watch, each one item; left out, every line of the page is one, so a page with a clock or ads always changes",
      ),
  }),
  z.object({
    kind: z.literal("tool"),
    name: z
      .string()
      .describe(
        "One of your tools that only reads, such as a plugin's: not run_code, nor one that changes anything or asks the user",
      ),
    input: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("command"),
    command: z
      .string()
      .describe(
        "Run by your shell in your folder, on whichever of the user's computers you run on at the time, so for what all of them see alike, not one's own files: it only reads, prints JSON or one item a line, at most 16,000 characters, and exits with an error when it can't look",
      ),
  }),
]);

const input = z.object({
  what: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "What starts the routine, in the user's words: “new rows in our pipeline tracker”",
    ),
  source,
  minutes: z
    .number()
    .int()
    .min(5)
    .max(1440)
    .optional()
    .describe(
      "How often to check: every 10 minutes when left out, and a page every 15 at most",
    ),
  items: z
    .string()
    .optional()
    .describe(
      "In JSON, the path of the list to watch, as “data.issues”; left out, all of it",
    ),
  id: z
    .string()
    .optional()
    .describe(
      "The field that tells items apart, “id” when they have one. With it the routine starts for new items and changed ones; without, also for what is gone",
    ),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      "The only fields of an item that count: leave out ones that always change, such as a time of viewing",
    ),
});
type Watch = z.infer<typeof input>;

export const watched = "watch";
export const watchLimits = { pages: 5, routine: 3 };
const pageMinutes = 15;
const minutesOf = ({ minutes, source }: Watch) =>
  minutes ?? (source.kind === "page" ? pageMinutes : 10);

// How long a look may take, how much of a page is read, how many items are
// kept and said at once, and how many looks fail before the user is told.
const lookMs = 60_000;
const pageBytes = 10_000_000;
const keptItems = 2000;
const saidItems = 500;
const told = 3;

// What is kept of one between looks: the items there were, by what tells each
// apart, with a hash of it, null until a look worked; since which first look
// it is so, at random; how many times it changed since; how many looks failed
// in a row; and the newest change, until the routine is told of it.
type Seen = {
  items: { [id: string]: string } | null;
  since: string;
  changes: number;
  failures: number;
  telling?: RoutineEvent;
};
type State = { [key: string]: Seen };
const file = "triggers.json";
const fresh = (): Seen => ({
  changes: 0,
  failures: 0,
  items: null,
  since: randomUUID().slice(0, 8),
});

const hash = (value: string) =>
  createHash("sha256").update(value).digest("base64url").slice(0, 16);
const specKey = (spec: unknown) => hash(JSON.stringify(spec));
const keyOf = (routineId: string, spec: unknown) =>
  `${routineId}:${specKey(spec)}`;

export const watchesOf = (routine: Pick<Routine, "schedule" | "triggers">) =>
  triggersOf(routine).flatMap((trigger) =>
    trigger.kind === "event" && trigger.on === watched
      ? [{ ...trigger, spec: trigger.spec as Watch }]
      : [],
  );
export const isPage = (spec: unknown) => (spec as Watch).source.kind === "page";

// Text as what it says: JSON, or its lines.
const read = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
};

// What a tool answers: an MCP server's result says it in parts.
const answerOf = (result: unknown): unknown => {
  if (typeof result === "string") return read(result);
  if (typeof result !== "object" || result === null) return result;
  const { content, isError, structuredContent } = result as {
    content?: { type: string; text?: string }[];
    isError?: boolean;
    structuredContent?: unknown;
  };
  const text = Array.isArray(content)
    ? content.flatMap(({ text }) => text ?? []).join("\n")
    : null;
  if (isError) throw new Error(text || "The tool failed.");
  return structuredContent ?? (text === null ? result : read(text));
};

// A page's bytes, no more than one may have, whatever it says of its length.
const limited = async ({ body }: Response) => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  for await (const part of body ?? []) {
    length += part.length;
    if (length > pageBytes) throw new Error("The page is too large to watch.");
    parts.push(part);
  }
  return new Blob(parts);
};

const looked = async (
  { source }: Watch,
  botId: string,
  host: FeatureHost,
  signal: AbortSignal,
): Promise<unknown> => {
  if (source.kind === "page") {
    const response = await fetch(source.url, {
      headers: { accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      signal,
    });
    if (!response.ok)
      throw new Error(`The page answered with ${response.status}.`);
    const page = new Response(await limited(response), response);
    return response.headers.get("content-type")?.includes("html")
      ? pageText(page, source.selector)
      : read(await page.text());
  }
  if (source.kind === "command") {
    const { exitCode, output } = await host.shell(botId, source.command, {
      signal,
      timeoutSeconds: lookMs / 1000,
    });
    if (exitCode !== 0)
      throw new Error(
        output.trim().slice(-500) || `It exited with ${exitCode}.`,
      );
    if (/\n… \d+ characters left out …\n/.test(output))
      throw new Error("It printed more than 16,000 characters.");
    return read(output);
  }
  const tools = await host.tools(botId, signal);
  const tool = Object.hasOwn(tools, source.name) && tools[source.name];
  if (!tool || !tool.execute)
    throw new Error(
      `There is no tool ${source.name} that only reads to check with, only: ${Object.keys(tools).join(", ") || "none"}.`,
    );
  const parsed = await asSchema(tool.inputSchema).validate?.(source.input);
  if (parsed && !parsed.success)
    throw new Error(
      `${source.name} doesn't take that: ${parsed.error.message}`,
    );
  return answerOf(
    await tool.execute(parsed ? parsed.value : source.input, {
      abortSignal: signal,
      context: undefined,
      messages: [],
      toolCallId: crypto.randomUUID(),
    } as never),
  );
};

type Item = { id: string | null; value: unknown };
const itemsOf = (
  { fields, id, items: path }: Watch,
  value: unknown,
): Item[] => {
  let found = value;
  for (const name of path?.split(".") ?? []) {
    if (
      typeof found !== "object" ||
      found === null ||
      !Object.hasOwn(found, name)
    )
      throw new Error(
        `There is no ${path} in what it found: ${JSON.stringify(value).slice(0, 300)}`,
      );
    found = (found as Record<string, unknown>)[name];
  }
  const all: unknown[] = Array.isArray(found)
    ? found
    : found === undefined || found === null
      ? []
      : [found];
  const fieldOf = (item: unknown, name: string) =>
    typeof item === "object" && item !== null
      ? (item as Record<string, unknown>)[name]
      : undefined;
  const named = id ?? "id";
  const told = all.map((item) => fieldOf(item, named));
  const apart = all.length > 0 && told.every((each) => each != null);
  if (id && all.length && !apart)
    throw new Error(`Some of what it found has no ${id}.`);
  return all.map((item, n) => ({
    id: apart ? String(told[n]) : null,
    value:
      fields && typeof item === "object" && item !== null
        ? Object.fromEntries(
            [...new Set([...(apart ? [named] : []), ...fields])].map((name) => [
              name,
              fieldOf(item, name),
            ]),
          )
        : item,
  }));
};

const look = async (
  spec: Watch,
  botId: string,
  host: FeatureHost,
  stopping: AbortSignal,
) => {
  const signal = AbortSignal.any([stopping, AbortSignal.timeout(lookMs)]);
  const items = itemsOf(spec, await looked(spec, botId, host, signal));
  if (items.length > keptItems)
    throw new Error(
      `It found ${items.length} items, and at most ${keptItems} can be watched: narrow it.`,
    );
  return items;
};

const textOf = (value: unknown) => JSON.stringify(value) ?? "null";

// What changed since `seen`, and what is kept of it now. Items told apart by
// an id stay seen once they leave the list, as one of its newest does; of
// others, what went counts too, so its text is kept rather than its hash.
// Ones with the same id count as one.
const compared = (seen: { [id: string]: string }, items: Item[]) => {
  const changes: RoutineEvent["items"] = [];
  const told = items.some(({ id }) => id !== null);
  const now: { [id: string]: string } = {};
  const groups = Map.groupBy(items, ({ id, value }) =>
    id === null ? `=${hash(textOf(value))}` : `#${id}`,
  );
  for (const [key, group] of groups) {
    const texts = group.map(({ value }) => textOf(value)).sort();
    now[key] = key.startsWith("=")
      ? texts[0]!.slice(0, 300)
      : hash(texts.join("\n"));
    const before = Object.hasOwn(seen, key) ? seen[key] : undefined;
    if (before === now[key]) continue;
    const change = before === undefined ? "new" : "changed";
    for (const { value } of key.startsWith("=") ? group.slice(0, 1) : group)
      changes.push({ change, item: value });
  }
  const left = Object.entries(seen).filter(([key]) => !Object.hasOwn(now, key));
  if (!told)
    for (const [key, text] of left)
      if (key.startsWith("=")) changes.push({ change: "gone", item: text });
  const kept = [
    ...left.filter(([key]) => key.startsWith("#")),
    ...Object.entries(now),
  ].slice(-keptItems);
  return { changes, items: Object.fromEntries(kept) };
};

const whyOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const textOfWatch = (spec: Watch) => {
  const minutes = minutesOf(spec);
  const every =
    minutes % 60
      ? `${minutes} min`
      : minutes === 60
        ? "hour"
        : `${minutes / 60} hours`;
  return `${spec.what[0]!.toUpperCase()}${spec.what.slice(1)}, checked every ${every}`;
};

export const watch = defineTrigger<Watch>({
  about:
    "Something in an app or on a web page with no trigger of its own: it is checked on an interval, without you, and the routine starts when it has changed. What is there now counts as seen. Try the source yourself first, and give it an id and fields where you can. Each item to narrow by `where` has `change` (new, changed or gone) and `item`, with the item's fields in it, as “item.status”.",
  check: async (spec, { botId, host, routineId, signal }) => {
    if (minutesOf(spec) < pageMinutes && spec.source.kind === "page")
      throw new Error(
        `A web page is checked every ${pageMinutes} minutes at most.`,
      );
    let items: Item[];
    try {
      items = await look(spec, botId, host, signal);
    } catch (error) {
      throw new Error(
        `The routine is not saved, as checking “${spec.what}” failed: ${whyOf(error)}`,
      );
    }
    await host.bot(botId).update<State>(file, {}, (state) => ({
      ...state,
      [keyOf(routineId, spec)]: {
        ...fresh(),
        items: compared({}, items).items,
      },
    }));
    return `A check of “${spec.what}” works: ${
      items.length
        ? `it found ${items.length}, which count as seen: ${items
            .slice(0, 5)
            .map(({ value }) => textOf(value).slice(0, 300))
            .join("; ")}`
        : "it found nothing there now. Make sure that is so."
    }`;
  },
  input,
  matches: (spec, { id }) => id.startsWith(`${specKey(spec)}:`),
  // A command would run on their computer with no model to look at it first,
  // and a tool is of an app they may not have.
  shared: (spec) =>
    spec.source.kind === "page"
      ? `${textOfWatch(spec)}: ${spec.source.url}`
      : null,
  text: textOfWatch,
});

// A watch is looked at on the beats of its interval, the same on every server
// however often it restarts, and away from the others' by its key.
const beatOf = (key: string, spec: Watch, now: number) => {
  const every = minutesOf(spec) * 60_000;
  const off =
    parseInt(createHash("sha256").update(key).digest("hex").slice(0, 8), 16) %
    every;
  return { every, last: Math.floor((now - off) / every) * every + off };
};

// On each server that runs: the beat each was last looked at, and what calls
// its looks off.
const going = new WeakMap<
  FeatureHost,
  { beats: Map<string, number>; stop: AbortController }
>();
export const startLooking = (host: FeatureHost) => {
  const stop = new AbortController();
  going.set(host, { beats: new Map(), stop });
  return () => stop.abort();
};
// One a server starts on or just wakes for is looked at.
const lateMs = 60_000;

const all = (host: FeatureHost) =>
  host.routines.all().flatMap(([botId, routines]) => {
    const watches = routines.flatMap((routine) =>
      watchesOf(routine).map((trigger) => ({
        key: keyOf(routine.id, trigger.spec),
        on: routine.enabled,
        routineId: routine.id,
        spec: trigger.spec,
      })),
    );
    return watches.length && host.writes(botId) ? [{ botId, watches }] : [];
  });
type One = ReturnType<typeof all>[number]["watches"][number];

export const nextLook = (host: FeatureHost, now: number) => {
  const next = all(host).flatMap(({ watches }) =>
    watches.flatMap(({ key, on, spec }) => {
      if (!on) return [];
      const { every, last } = beatOf(key, spec, now);
      return [last + every];
    }),
  );
  return next.length ? Math.min(...next) : null;
};

export const lookAround = async (host: FeatureHost) => {
  const { beats, stop } = going.get(host)!;
  const now = Date.now();
  await every(
    all(host).map(async ({ botId, watches }) => {
      const state = await host.bot(botId).read<State>(file, {});
      // Nothing is kept of one paused or gone, so it starts over from what is
      // there when it is back.
      const on = new Set(watches.flatMap(({ key, on }) => (on ? [key] : [])));
      if (Object.keys(state).some((key) => !on.has(key)))
        await host.turn(botId, () =>
          host.bot(botId).update<State>(file, {}, (state) => {
            const now = new Set(
              host.routines
                .of(botId)
                .flatMap((routine) =>
                  watchesOf(routine).map(({ spec }) =>
                    routine.enabled ? keyOf(routine.id, spec) : "",
                  ),
                ),
            );
            return Object.fromEntries(
              Object.entries(state).filter(([key]) => now.has(key)),
            );
          }),
        );
      await every(
        watches.map(async (one) => {
          if (!one.on) return;
          const { last } = beatOf(one.key, one.spec, now);
          const before = beats.get(one.key);
          beats.set(one.key, last);
          const due = last > (before ?? now - lateMs);
          const seen = Object.hasOwn(state, one.key) ? state[one.key]! : null;
          if (!due && seen && !seen.telling) return;
          await lookAt(host, botId, one, seen ?? fresh(), stop.signal);
        }),
      );
    }),
  );
};

// All of them, whichever fail, then what the first failed for.
const every = async (looks: Promise<unknown>[]) => {
  for (const look of await Promise.allSettled(looks))
    if (look.status === "rejected") throw look.reason;
};

// One look, outside the bot's turn. What changed is kept as seen with what
// the routine is to be told of it, which is said and then let go: a server
// that stops between, or that its run takes the bot from, leaves it for the
// next look to say again, and it is taken once, as it has the same id.
const lookAt = async (
  host: FeatureHost,
  botId: string,
  { key, routineId, spec }: One,
  seen: Seen,
  stopping: AbortSignal,
) => {
  const keep = (next: Seen) =>
    host.turn(botId, async () => {
      const still = host.routines
        .of(botId)
        .some(
          (routine) =>
            routine.enabled &&
            watchesOf(routine).some(
              (trigger) => keyOf(routine.id, trigger.spec) === key,
            ),
        );
      if (still)
        await host
          .bot(botId)
          .update<State>(file, {}, (state) => ({ ...state, [key]: next }));
    });
  const tell = async ({ telling, ...next }: Seen) => {
    if (!telling) return;
    await host.fire(telling);
    if (host.writes(botId)) await keep(next);
  };
  if (seen.telling) return tell(seen);
  let items: Item[];
  try {
    items = await look(spec, botId, host, stopping);
  } catch (error) {
    if (stopping.aborted || seen.failures >= told) return;
    const failures = seen.failures + 1;
    await keep({ ...seen, failures });
    if (failures === told)
      await host.turn(botId, () =>
        host.routines.failed(
          botId,
          routineId,
          `Checking for ${spec.what} fails: ${whyOf(error)}`,
        ),
      );
    return;
  }
  const { changes, items: kept } = compared(seen.items ?? {}, items);
  if (seen.items === null || !changes.length) {
    if (seen.items === null || seen.failures)
      await keep({ ...seen, failures: 0, items: kept });
    return;
  }
  const more = changes.length - saidItems;
  const next: Seen = {
    ...seen,
    changes: seen.changes + 1,
    failures: 0,
    items: kept,
    telling: {
      at: Date.now(),
      id: `${specKey(spec)}:${seen.since}:${seen.changes}`,
      items:
        more > 0
          ? [...changes.slice(0, saidItems), { change: `${more} more` }]
          : changes,
      on: watched,
      routineId,
    },
  };
  await keep(next);
  await tell(next);
};
