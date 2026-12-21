import { MockLanguageModelV4 } from "ai/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  featuresName,
  looksName,
  type BotDetail,
  type Command,
} from "@wrkrsh/multibots-runtime";
import type { HostInfo } from "../shared/peer";
import { Bots } from "./bots";
import { localDisk } from "./disk";
import type { Feature } from "./features";
import { features as everyFeature } from "./features/index";
import type { OwnModel } from "./ownModels";
import { largestFile, Replica } from "./replica";
import { router } from "./route";
import type { Shell } from "./tools";
import type { ServerVoice } from "./voice";
import { changeWebhook, makeWebhook, viewWebhook } from "./webhook";

// Servers for tests and measurements (README, "Adding a feature"): the
// runtime's own bots and copies in folders of their own, but for the model,
// which says what it is told to, and the keychain, which seals nothing here.
// Nothing of the user's is read: no Messages, screen, Chrome or tailnet.

const usage = {
  inputTokens: {
    cacheRead: undefined,
    cacheWrite: undefined,
    noCache: 1,
    total: 1,
  },
  outputTokens: { reasoning: undefined, text: 1, total: 1 },
};

// What the model is asked, each time, and what it answers: the next of
// `says`, words, a tool's call or several at once, as they are or as a
// function has them, which hears the run being stopped, then "Done."; or,
// for bots that run at once, what `says` makes of what it is asked.
type Call = { tool: string; input: unknown };
type Answer = string | Call | Call[];
export type Said = Answer | ((signal: AbortSignal) => Promise<Answer>);
export type Says = Said[] | ((asked: string) => Said | Promise<Said>);
const stubModel = (says: Says, asked: string[]) => () => ({
  about: "a stub",
  contextWindow: 200_000,
  model: new MockLanguageModelV4({
    doGenerate: async (options) => {
      const ask = JSON.stringify([options.prompt, options.tools]);
      asked.push(ask);
      const said = Array.isArray(says)
        ? (says.shift() ?? "Done.")
        : await says(ask);
      const next =
        typeof said === "function" ? await said(options.abortSignal!) : said;
      return typeof next === "string"
        ? {
            content: [{ text: next, type: "text" as const }],
            finishReason: { raw: undefined, unified: "stop" as const },
            usage,
            warnings: [],
          }
        : {
            content: [next].flat().map(({ input, tool }) => ({
              input: JSON.stringify(input),
              toolCallId: crypto.randomUUID(),
              toolName: tool,
              type: "tool-call" as const,
            })),
            finishReason: { raw: undefined, unified: "tool-calls" as const },
            usage,
            warnings: [],
          };
    },
  }),
  providerOptions: {},
  tools: {},
});

const disk = {
  ...localDisk,
  readSealed: async <T>(path: string) =>
    JSON.parse((await readFile(path)).toString()) as T,
  unseal: async <T>(saved: Buffer) => JSON.parse(saved.toString()) as T,
  writeSealed: (path: string, value: unknown) =>
    writeFile(path, JSON.stringify(value)),
};

const no = (what: string) => () => Promise.reject(new Error(what));

// No app connected, for a test to add to.
export const noPlugins: ConstructorParameters<typeof Bots>[0]["plugins"] = {
  apps: async () => null,
  forBots: async () => ({ about: "", tools: {} }),
  ready: () => false,
  run: no("no plugins"),
  upload: no("no plugins"),
};

export type Server = {
  bots: Bots;
  replica: Replica;
  // What it told windows changed, in order, and who hears each as it does.
  changes: unknown[];
  heard: Set<() => void>;
  // Asks it as a window there or another server does.
  ask: (command: Command, handedOn?: boolean) => Promise<unknown>;
  can: string[];
};

// A server in a folder of its own, with the features given, or every one:
// its model says `says` in turn, what it is asked each time added to `asked`,
// its copies go to the `others` it reaches now, by id, which answer what it
// asks of them, and it hears and speaks with `voice`, if given one, its voice
// chats on `own`. Its shell and its plugins are what a test gives.
export const server = ({
  asUser = () => null,
  asked = [],
  browser = {
    send: no("no Chrome"),
    state: () => ({ connected: false, setUp: false }),
  },
  computer = {},
  dir,
  features,
  hostId = "one",
  makers = {},
  multiwork = {},
  others = () => new Map(),
  own = { voice: () => [] },
  plugins = noPlugins,
  relay = no("no relay"),
  says = [],
  shell = no("no shell"),
  voice,
}: {
  dir: string;
  asUser?: ConstructorParameters<typeof Bots>[0]["asUser"];
  // What it has of a computer, when a test is about it.
  browser?: ConstructorParameters<typeof Bots>[0]["browser"];
  computer?: Partial<ConstructorParameters<typeof Bots>[0]["computer"]>;
  features?: Feature[];
  hostId?: string;
  says?: Says;
  asked?: string[];
  // The models it makes images and videos with: none, unless given.
  makers?: Partial<Record<"images" | "videos", OwnModel[]>>;
  // What it has of Multiwork, when a test is about it.
  multiwork?: Partial<ConstructorParameters<typeof Bots>[0]["multiwork"]>;
  others?: () => Map<string, Server>;
  own?: Pick<ConstructorParameters<typeof Bots>[0]["own"], "voice">;
  voice?: ServerVoice;
  plugins?: typeof noPlugins;
  shell?: Shell["run"];
  relay?: (path: string, init?: RequestInit) => Promise<Response>;
}): Server => {
  const can = [
    featuresName,
    looksName,
    ...(features ?? everyFeature).map(({ name }) => name),
  ];
  const changes: unknown[] = [];
  const heard = new Set<() => void>();
  const replica: Replica = new Replica({
    dir,
    disk,
    fetch: (from, botId, path) => others().get(from)!.replica.copy(botId, path),
    hostId,
    largest: () => largestFile,
    manifest: async (of) => others().get(of)!.replica.manifest(),
    merge: (path, older, newer) => bots.merge(path, older, newer),
    onApplied: (botId, path) => bots.applied(botId, path),
    onBehind: () => {},
    send: async (to, copy) => {
      await others().get(to)!.replica.apply(copy);
    },
    servers: () => [...others().keys()],
  });
  const bots: Bots = new Bots({
    analytics: { capture: () => {}, captureError: () => {} },
    ask: (command) => ask(command),
    awaited: () => null,
    browser,
    chatgpt: {
      request: no("no ChatGPT"),
      state: () => ({ email: null, pending: null, signedIn: false }),
      voiceCall: no("no voice"),
    },
    computer: {
      others: () => [],
      target: (name) => name,
      reads: () => false,
      repls: () => {
        throw new Error("no screen");
      },
      screen: () => null,
      take: () => {
        throw new Error("no screen");
      },
      turn: () => {
        throw new Error("no screen");
      },
      ...computer,
    },
    dir,
    disk,
    features,
    hostId,
    hostName: hostId,
    imessage: {
      conversations: no("no Messages"),
      reads: () => false,
      recipient: no("no Messages"),
      state: () => "none",
      texts: no("no Messages"),
    },
    largest: largestFile,
    models: () => [{ model: stubModel(says, asked), name: "Stub" }],
    multiwork: {
      answer: no("no Multiwork"),
      answers: () => false,
      forBot: async () => ({ about: "", tools: {} }),
      showDrafts: no("no Multiwork"),
      ...multiwork,
    },
    onChange: (botId, extra) => {
      changes.push({ botId, ...extra });
      for (const each of [...heard]) each();
    },
    onError: (_botId, error) => {
      throw error;
    },
    onRunning: () => {},
    own: { makers: (of) => makers[of] ?? [], ...own },
    plugins,
    reach: "",
    relay,
    renderBoard: no("no board"),
    replica,
    servers: () =>
      [
        { can, id: hostId },
        ...[...others()].map(([id, other]) => ({ can: other.can, id })),
      ].map((each) => ({
        ...each,
        cloud: false,
        name: each.id,
        pins: true,
        ready: true,
        running: 0,
      })),
    shell: { name: "sh", run: shell },
    system: "test",
    timeZone: () => "UTC",
    timers: false,
    voice,
    asUser,
    webhooks: {
      change: changeWebhook,
      delete: () => {},
      listen: () => {},
      make: makeWebhook,
      view: viewWebhook,
    },
  });
  const ask = router({
    bots: () => bots,
    computer: () => null,
    hostId,
    imessage: () => null,
    peers: {
      call: (id, command) => others().get(id)!.ask(command),
      handOn: (id, command) => others().get(id)!.ask(command, true),
      servers: () =>
        [...others()].map(([id, other]) => ({
          can: other.can,
          id,
          name: id,
          server: true,
        })) as HostInfo[],
    },
    replica,
  });
  return { ask, bots, can, changes, heard, replica };
};

export const started = async (made: Server) => {
  await made.replica.load();
  await made.bots.load();
  made.bots.start();
  return made;
};

// A bot's conversation once it rests with `replies` of its own.
export const rested = (
  at: Server,
  botId: string,
  replies: number,
  within = 5000,
) =>
  new Promise<BotDetail>((done, fail) => {
    const never = setTimeout(() => {
      at.heard.delete(look);
      fail(new Error("The bot never rested."));
    }, within);
    const look = async () => {
      const detail = await at.bots.handle({ botId, type: "bot.get" });
      const said = detail?.messages.filter(({ role }) => role === "bot");
      if (!detail || detail.bot.working || said!.length < replies) return;
      clearTimeout(never);
      at.heard.delete(look);
      done(detail);
    };
    at.heard.add(look);
    void look();
  });

// Once a server does nothing more: no run, no look at what is due.
export const idle = async ({ bots }: Server) => {
  const { runs } = bots as unknown as { runs: Set<Promise<unknown>> };
  while (runs.size) await Promise.allSettled(runs);
};

export const folder = () => mkdtemp(join(tmpdir(), "multibots-features-"));
export const bot = (name: string) =>
  ({ hue: 1, instructions: "", name, type: "bot.create" }) as const;
