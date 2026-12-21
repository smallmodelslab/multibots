import { createHash, randomUUID } from "node:crypto";

import type { Card, Message } from "@wrkrsh/multibots-runtime";
import {
  chosenFor,
  desktopId,
  mayOn,
  ruleLimits,
  type Approval,
  type ApprovalCommands,
  type ApprovalSettings,
  type May,
} from "../../shared/features/approvals";
import {
  defineCard,
  defineFeature,
  type Action,
  type FeatureHost,
  type Run,
  type Verdict,
} from "../features";
import { harmless } from "./approvals/harmless";
import { ownWords, review, target } from "./approvals/reviewer";

// Before a bot does something, whether it goes ahead or the user is asked
// with a card: by what they chose for the computer, whether it is plainly
// harmless (./approvals/harmless.ts), and else a review by the run's model
// (./approvals/reviewer.ts), which goes by the user's rules.

// The settings as kept for all the bots, each part with when it was written,
// so two servers' copies come together part by part, the newest of each. A
// rule removed stays as that.
type Stamped<T> = T & { at: number };
type Permissions = Record<string, Stamped<{ name: string; may: May }>>;
type Stored = {
  review?: Stamped<{ on: boolean }>;
  rules: {
    [id: string]: Stamped<
      { ask: boolean; made: number; text: string } | { gone: true }
    >;
  };
  computers: Permissions;
  screens?: Permissions;
};
const file = "approvals.json";
const none: Stored = { computers: {}, rules: {} };

const read = (host: FeatureHost) => host.shared.read(file, none);

// Later than what it takes the place of, whatever the clocks say.
const stamp = (before?: { at: number }) =>
  Math.max(Date.now(), (before?.at ?? 0) + 1);

const choices = (computers: Permissions) =>
  Object.fromEntries(
    Object.entries(computers).map(([id, { may, name }]) => [id, { may, name }]),
  );
const viewed = ({
  computers,
  screens,
  review,
  rules,
}: Stored): ApprovalSettings => ({
  computers: choices(computers),
  screens: choices(screens ?? {}),
  review: review?.on ?? true,
  rules: Object.entries(rules)
    .flatMap(([id, rule]) => ("gone" in rule ? [] : [{ id, ...rule }]))
    .sort((a, b) => a.made - b.made || (a.id < b.id ? -1 : 1))
    .map(({ ask, id, text }) => ({ ask, id, text })),
});

// What the user chose for a computer, under every id it has.
const withComputer = (
  stored: Stored,
  id: string,
  { may, name }: { name: string; may: May },
  kind: "computers" | "screens" = "computers",
): Stored => {
  const computers = stored[kind] ?? {};
  return {
    ...stored,
    [kind]: {
      ...computers,
      ...Object.fromEntries(
        chosenFor(computers, { id, name }).map(([key, chosen]) => [
          key,
          { ...chosen, at: stamp(chosen), may },
        ]),
      ),
      [id]: { at: stamp(computers[id]), may, name },
    },
  };
};

// With a rule that “Always allow” saves, in place of the oldest of its kind
// once there are as many as there may be.
const withAllowed = (stored: Stored, id: string, text: string): Stored => {
  if (stored.rules[id]) return stored;
  const allowed = viewed(stored).rules.filter(({ ask }) => !ask);
  const over = allowed.slice(0, allowed.length - ruleLimits.each + 1);
  const now = Date.now();
  return {
    ...stored,
    rules: {
      ...stored.rules,
      ...Object.fromEntries(
        (allowed.length >= ruleLimits.each ? over : []).map((rule) => [
          rule.id,
          { at: stamp(stored.rules[rule.id]), gone: true as const },
        ]),
      ),
      [id]: { ask: false, at: now, made: now, text },
    },
  };
};

const words = (name: string) => {
  const said = name.replace(/[_-]+/g, " ").trim().toLowerCase();
  return said.charAt(0).toUpperCase() + said.slice(1);
};

const shown = (value: unknown): string => {
  if (typeof value === "string") return value;
  // A list of names, such as whom it goes to.
  if (Array.isArray(value) && value.every((each) => typeof each === "string"))
    return value.join(", ");
  if (value !== null && typeof value === "object" && !Array.isArray(value))
    return Object.entries(value)
      .map(
        ([key, each]) =>
          `${words(key)}: ${typeof each === "string" ? each : JSON.stringify(each)}`,
      )
      .join("\n");
  return JSON.stringify(value, null, 2);
};

const entries = (given: object) =>
  Object.entries(given)
    // Nor has an empty list a row, such as nobody copied.
    .filter(
      ([, value]) =>
        value !== undefined && !(Array.isArray(value) && !value.length),
    )
    .map(([key, value]) => ({ label: words(key), value: shown(value) }));

// Tools that run a command, which goes by what the user chose for its
// computer. One with secrets runs only on this server.
const commanding = new Set(["shell", "shell_with_secrets"]);

// What an action is done with, as its card shows it, and what it is in a few
// words when no review says better.
const described = (
  { input, messages, shown: told, tool }: Action,
  here: string,
): Pick<Approval, "action" | "again" | "inputs"> => {
  // The feature whose tool it is says it best.
  if (told) return told;
  const given = (input ?? {}) as { [key: string]: unknown };
  const computer = String(given.computer ?? here);
  if (tool === "shell")
    return {
      action: `Run a command on ${computer}`,
      inputs: [{ label: "Command", value: String(given.command) }],
    };
  if (tool === "shell_with_secrets")
    return {
      action: `Run a command with secrets on ${here}`,
      inputs: entries({ command: given.command, secrets: given.secrets }),
    };
  if (tool === "computer")
    return {
      action: `Use the screen of ${computer}`,
      again: true,
      inputs: [{ label: "Code", value: String(given.code) }],
    };
  // Composio runs an app's tools by name, several at once.
  const apps = given.tools;
  if (/^COMPOSIO_/.test(tool) && Array.isArray(apps)) {
    const calls = apps as { tool_slug?: string; arguments?: unknown }[];
    const [only] = calls;
    return {
      action: `Use ${calls.map(({ tool_slug }) => words(tool_slug ?? "an app")).join(", ")}`,
      inputs:
        calls.length === 1
          ? entries(only!.arguments ?? {})
          : calls.map(({ arguments: given, tool_slug }) => ({
              label: words(tool_slug ?? "App"),
              value: shown(given ?? {}),
            })),
    };
  }
  if (tool === "browser") {
    const { action, ref, tab, ...rest } = given;
    // The page and the element, which say what their numbers don't.
    const on = target(messages, input);
    return {
      action: `Use Chrome on ${here}: ${String(action).replace("_", " ")}`,
      // Where the keys or the click go isn't named by an element.
      ...((action === "click" || action === "press" || action === "type") &&
        ref === undefined && { again: true }),
      inputs: entries({
        page: on?.page.replace(/^Tab \d+: /, "") ?? tab,
        element: on?.element?.replace(/\s*\[\d+\]/, "") ?? ref,
        ...rest,
      }),
    };
  }
  return { action: `Use ${words(tool)}`, inputs: entries(given) };
};

// The same action again, however its input was put: how long it may take is
// no part of it.
const keyOf = ({ input, tool }: Action) => {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === "object"
        ? Object.entries(value)
            .filter(([key]) => key !== "timeoutSeconds")
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, each]) => [key, sorted(each)])
        : value;
  return createHash("sha256")
    .update(JSON.stringify([tool, sorted(input)]))
    .digest("hex");
};

// The approvals the bot asked for since the user last wrote to it, and those
// from before that still wait for them.
const asksSince = (messages: Message[]) => {
  const last = ownWords(messages).at(-1);
  const from = last ? messages.indexOf(last) : -1;
  return messages.flatMap(({ cards }, index) =>
    (cards ?? []).filter(
      (card): card is Card<Approval> =>
        card.kind === "approval" && (index > from || card.state === "waiting"),
    ),
  );
};

// Takes what the user allowed for the one time it is done; false when it was
// already.
const spend = async ({ botId, host }: Run, cardId: string) => {
  let first = false;
  await host.cards.change<Approval>(botId, cardId, ({ data }) => {
    first = !data.used;
    return { data: { ...data, used: true } };
  });
  return first;
};

// How long a card waits that no message of the user's led to.
const backgroundMs = 30 * 60_000;

const computerTarget = (host: FeatureHost, name?: string | null) =>
  name
    ? { name, id: desktopId(host.computer.target(name)) }
    : { id: host.id, name: host.name };

const reviewed = async (action: Action, run: Run): Promise<Verdict> => {
  const { host } = run;
  const settings = viewed(await read(host));
  const { computer } = (action.input ?? {}) as { computer?: string };
  const screen =
    action.tool === "computer" ||
    (["ask_to_fill", "fill_from_vault"].includes(action.tool) &&
      (action.input as { app?: string }).app !== undefined);
  const at = computerTarget(
    host,
    screen || commanding.has(action.tool) ? computer : null,
  );
  const may = screen
    ? mayOn(settings.screens, at)
    : commanding.has(action.tool)
      ? mayOn(settings.computers, at)
      : "always";
  if (screen && may === "never")
    return {
      refuse: `The user has disabled computer use on ${at.name}. Don't use its screen.`,
    };
  if (may === "never")
    return {
      refuse: `The user lets no bot run commands on ${at.name}. Don't get around it another way; tell them if it is needed.`,
    };
  if (may === "always") {
    if (!settings.review) return;
    const plain = harmless(action, {
      folder: run.folder,
      said: ownWords(action.conversation())
        .slice(-10)
        .map(({ text }) => text),
      windows: process.platform === "win32",
    });
    if (
      plain === "own" ||
      (plain === "looks" && !settings.rules.some(({ ask }) => ask))
    )
      return;
  }

  const key = screen ? JSON.stringify([at.id, keyOf(action)]) : keyOf(action);
  const asks = asksSince(action.conversation());
  for (const { choice, data, state } of asks)
    if (data.key === key) {
      if (state === "waiting")
        return {
          refuse:
            "The user is already asked about exactly this, on a card that waits for them. It is done once they allow it.",
        };
      if (choice === "deny" || choice === "never")
        return {
          refuse:
            "The user denied exactly this. Don't do it or ask again until they send another message.",
        };
    }
  // What the user allowed and the bot was to look again before doing.
  const allowed = asks.filter(
    ({ choice, data }) =>
      data.again && !data.used && (choice === "once" || choice === "always"),
  );
  const same = allowed.find(({ data }) => data.key === key);
  if (same && (await spend(run, same.id))) return;

  const ask = (approval: Partial<Approval>): Verdict => {
    const until = run.asked() === null ? Date.now() + backgroundMs : undefined;
    const said = described(action, host.name);
    // The review's words may leave out which computer it is on.
    const on = approval.action && (commanding.has(action.tool) || computer);
    const data: Approval = {
      ...said,
      ...approval,
      action: approval.action || said.action,
      inputs: [
        ...said.inputs,
        ...(on ? [{ label: "Computer", value: at.name }] : []),
      ],
      key,
      ...(until && { until }),
    };
    return { ask: { data, kind: "approval", ...(until && { until }) } };
  };
  if (screen && may === "ask")
    return ask({
      why: `You asked to approve every use of the screen on ${at.name}.`,
      screen: { id: at.id, name: computer ?? null },
      again: undefined,
    });
  if (may === "ask") return ask({ computer: at });

  const verdict = await review(
    action,
    settings,
    {
      asked: run.asked() !== null,
      computer: at.name,
      folder: run.folder,
    },
    {
      allowed: allowed.map(({ data }) => data),
      denied: asks
        .filter(
          ({ choice, state }) =>
            state === "waiting" || choice === "deny" || choice === "never",
        )
        .map(
          ({ data, state }) =>
            `${state === "waiting" ? "waits" : "denied"}: ${data.action}`,
        ),
    },
  );
  if (verdict.verdict === "allow") {
    if (
      verdict.allowed === undefined ||
      (await spend(run, allowed[verdict.allowed]!.id))
    )
      return;
    return {
      refuse:
        "The user allowed this once, and it was already done. Call it again if it is needed once more.",
    };
  }
  if (verdict.verdict === "stop")
    return {
      refuse: `The automatic review stopped this: ${verdict.why} Don't get around it another way; tell the user if it is needed.`,
    };
  const rule = settings.rules.find(({ id }) => id === verdict.rule);
  return ask({
    action: verdict.action,
    ...(rule
      ? { rule: { id: rule.id, text: rule.text } }
      : verdict.allow &&
        verdict.allow.length <= ruleLimits.chars && { allow: verdict.allow }),
    ...(verdict.warning && { warning: verdict.warning }),
    // A rule says why by itself.
    ...(!rule && { why: verdict.why }),
  });
};

// A routine's check has no one to ask, so it runs none where the user is to
// be asked each time either.
const unattended = async (host: FeatureHost) => {
  const may = mayOn(viewed(await read(host)).computers, host);
  return may === "always"
    ? undefined
    : `The user ${may === "never" ? "lets no bot run commands" : "is asked before each command"} on ${host.name}, so a routine can't check with one there.`;
};

const outcomes: { [choice: string]: string } = {
  always: "Allowed",
  deny: "Denied",
  expired: "Not answered, so not done",
  never: "Denied",
  once: "Allowed",
};

const checkScreen = async (
  host: FeatureHost,
  computer: string | null,
  expected?: string,
) => {
  const { screens } = await read(host);
  const target = computerTarget(host, computer);
  if (expected && target.id !== expected)
    throw new Error("The approved screen has changed. Ask again.");
  if (mayOn(screens ?? {}, target) === "never")
    throw new Error(`Computer use is disabled on ${target.name}.`);
};

const approval = defineCard<Approval>({
  beforeRun: async ({ screen }, host) => {
    if (screen) await checkScreen(host, screen.name, screen.id);
  },
  decide: async ({ data, id }, { choice }, { host }) => {
    if (data.until !== undefined && data.until <= Date.now())
      throw new Error("This expired. Ask the bot to try again.");
    const { allow, computer, rule } = data;
    if (choice === "once" || choice === "deny") return;
    if (computer && (choice === "always" || choice === "never")) {
      await host.shared.update(file, none, (stored) =>
        withComputer(stored, computer.id, { may: choice, name: computer.name }),
      );
      return;
    }
    if (choice !== "always" || !allow || rule)
      throw new Error("That isn't one of this card's choices.");
    await host.shared.update(file, none, (stored) =>
      withAllowed(stored, id, allow),
    );
    return { data: { ...data, saved: true } };
  },
  goes: ({ choice, data }) =>
    choice === "once" || choice === "always"
      ? data.again
        ? "The user allowed this, and it is yours to do now: it wasn't done yet, as the screen may have changed while they were asked, and what your earlier code kept is gone. Look again first, then do just this."
        : true
      : choice === "never"
        ? `The user denied this, and lets no bot run commands on ${data.computer?.name} from now on.`
        : choice === "deny"
          ? "The user denied this. Don't do it, in this way or another, or ask about it again, until they send another message."
          : "The user didn't answer in time, or went on with something else, so this wasn't done. Don't do it unless they ask again.",
  text: ({ choice, data: { action, inputs }, state }) =>
    state === "waiting"
      ? `Allow this? ${action}\n\n${inputs.map(({ label, value }) => `${label}: ${value}`).join("\n")}`
      : `${outcomes[choice ?? ""] ?? "Answered"}: ${action}`,
});

export const approvals = defineFeature<ApprovalCommands>({
  cards: { approval },
  checkScreen,
  commands: {
    allowNext: async ({ cardId }, { botId, host }) => {
      let allow: string | undefined;
      await host.cards.change<Approval>(
        botId!,
        cardId,
        ({ choice, data, kind }) => {
          if (kind !== "approval" || choice !== "expired" || !data.allow)
            throw new Error("That card has no rule to save.");
          allow = data.allow;
          return { data: { ...data, saved: true } };
        },
      );
      await host.shared.update(file, none, (stored) =>
        withAllowed(stored, cardId, allow!),
      );
      return null;
    },
    deleteRule: async ({ id }, { host }) => {
      await host.shared.update(file, none, (stored) => ({
        ...stored,
        rules: {
          ...stored.rules,
          [id]: { at: stamp(stored.rules[id]), gone: true as const },
        },
      }));
      return null;
    },
    saveRule: async ({ ask, id = randomUUID(), text }, { host }) => {
      const said = text.trim();
      if (!said) throw new Error("Say what the rule is about.");
      if (said.length > ruleLimits.chars)
        throw new Error(
          `A rule is at most ${ruleLimits.chars.toLocaleString("en")} characters.`,
        );
      await host.shared.update(file, none, (stored) => {
        const before = stored.rules[id];
        const kind = viewed(stored).rules.filter(
          (rule) => rule.ask === ask && rule.id !== id,
        );
        if (kind.length >= ruleLimits.each)
          throw new Error(
            `You have ${ruleLimits.each} rules that ${ask ? "ask first" : "allow automatically"}. Delete one first.`,
          );
        const at = stamp(before);
        return {
          ...stored,
          rules: {
            ...stored.rules,
            [id]: {
              ask,
              at,
              made: before && "made" in before ? before.made : at,
              text: said,
            },
          },
        };
      });
      return null;
    },
    setComputer: async ({ id, may, name }, { host }) => {
      await host.shared.update(file, none, (stored) =>
        withComputer(stored, id, { may, name }),
      );
      return null;
    },
    setScreen: async ({ id, may, name }, { host }) => {
      await host.shared.update(file, none, (stored) =>
        withComputer(stored, id, { may, name }, "screens"),
      );
      return null;
    },
    setReview: async ({ on }, { host }) => {
      await host.shared.update(file, none, (stored) => ({
        ...stored,
        review: { at: stamp(stored.review), on },
      }));
      return null;
    },
    settings: async (_input, { host }) => viewed(await read(host)),
  },
  merge: (_file, older, newer) => {
    const [a, b] = [older as Stored, newer as Stored];
    const newest = <T extends { at: number }>(
      one: { [id: string]: T },
      two: { [id: string]: T },
    ) => {
      const all = { ...two };
      for (const [id, each] of Object.entries(one))
        if (!all[id] || all[id].at < each.at) all[id] = each;
      return all;
    };
    const review =
      (a.review?.at ?? 0) > (b.review?.at ?? 0) ? a.review : b.review;
    // In the newer's order, so the same is known as the same.
    return {
      ...b,
      computers: newest(a.computers, b.computers),
      screens: newest(a.screens ?? {}, b.screens ?? {}),
      ...(review && { review }),
      rules: newest(a.rules, b.rules),
    } satisfies Stored;
  },
  name: "approvals",
  prompt: async ({ host }) => {
    const stored = await read(host);
    // Its name here may have changed since the user chose for it, and other
    // servers know it by its name.
    for (const kind of ["computers", "screens"] as const) {
      const own = stored[kind]?.[host.id];
      if (own && own.name !== host.name)
        await host.shared.update(file, none, (now) => {
          const current = now[kind]?.[host.id];
          if (!current) return now;
          return {
            ...now,
            [kind]: {
              ...now[kind],
              [host.id]: { ...current, at: stamp(current), name: host.name },
            },
          };
        });
    }
    const { computers, screens, review } = viewed(stored);
    return review ||
      [computers, screens].some((choices) =>
        Object.values(choices).some(({ may }) => may !== "always"),
      )
      ? "What needs the user's leave is asked for you: when you are ready to do something, call the tool for it rather than asking them in words first. It runs, or shows them a card with Allow and Deny, and you go on from there once they answer; what they deny, you leave."
      : "";
  },
  review: reviewed,
  unattended,
});
