import type { Bots } from "../../src/runtime/bots";
import {
  changeWebhook,
  hookId,
  makeWebhook,
  viewWebhook,
  type SavedWebhook,
} from "../../src/runtime/webhook";
import { hostedLargest } from "../../src/shared/peer";
import type { Env } from "./env";
import type { Listener } from "./hook";
import { messageOf } from "./http";

// What a server in a Durable Object is to the runtime's bots, a user's cloud
// (./cloud.ts) or a team bot (./team.ts): Linux, with no Chrome, screen,
// Messages, voice, plugins or Multiwork, its clock alarms and its webhooks
// this relay's own.

export const home = "/home/user/bots";
export const largest = hostedLargest;
// A request carries at most such a file, in base64, and what it is of, and a
// message a few of them.
export const requestLimit = 32 * 1024 * 1024;

type Options = ConstructorParameters<typeof Bots>[0];

const no = (what: string) => () =>
  Promise.reject(new Error(`There is no ${what} here.`));

export const hosted = {
  analytics: { capture: () => {}, captureError: () => {} },
  // A team bot is no user's, to the relay's mail.
  asUser: () => null,
  awaited: () => null,
  browser: {
    send: no("Chrome"),
    state: () => ({ connected: false, setUp: false }),
  },
  chatgpt: {
    request: () => Promise.reject(new Error("There is no ChatGPT here.")),
    state: () => ({ email: null, pending: null, signedIn: false }),
    voiceCall: () =>
      Promise.reject(new Error("Voice chats run on your computers.")),
  },
  computer: {
    others: () => [],
    reads: () => false,
    repls: () => {
      throw new Error("There is no screen here.");
    },
    screen: () => null,
    target: () => {
      throw new Error("There is no screen here.");
    },
    take: () => {
      throw new Error("There is no screen here.");
    },
    turn: () => {
      throw new Error("There is no screen here.");
    },
  },
  dir: home,
  imessage: {
    conversations: no("Messages"),
    reads: () => false,
    recipient: no("Messages"),
    state: () => "none",
    texts: no("Messages"),
  },
  largest,
  multiwork: {
    answer: no("Multiwork"),
    answers: () => false,
    forBot: async () => ({ about: "", tools: {} }),
    showDrafts: no("Multiwork"),
  },
  own: { makers: () => [], voice: () => [] },
  plugins: {
    apps: async () => null,
    forBots: async () => ({ about: "", tools: {} }),
    ready: () => false,
    run: () => Promise.reject(new Error("There are no plugins here.")),
    upload: () => Promise.reject(new Error("There are no plugins here.")),
  },
  renderBoard: () =>
    Promise.reject(new Error("There's no image of the board here.")),
  system: "Linux",
  timers: false,
} satisfies Partial<Options>;

// Its webhooks: each is told to call this object (./hook.ts), as computers
// listen to theirs over the relay.
export const hookListener = (
  ctx: DurableObjectState,
  env: Env,
  options: {
    of: () => Pick<Listener, "id" | "team">;
    registered: (routineId: string, saved: SavedWebhook) => void;
    // When to look again may have changed.
    later: () => void;
  },
) => {
  const listening = new Map<string, string>();
  let wanted = new Map<string, SavedWebhook>();
  // When those that couldn't be registered are tried again.
  let againAt: number | null = null;
  const listen = (webhooks: Map<string, SavedWebhook>) => {
    wanted = webhooks;
    for (const [routineId, saved] of webhooks) {
      const as = JSON.stringify([saved.listen, saved.sender, saved.secret]);
      if (listening.get(routineId) === as) continue;
      listening.set(routineId, as);
      ctx.waitUntil(
        env.HOOKS.getByName(hookId(saved.listen))
          .listenFor(
            { ...options.of(), listen: saved.listen, routineId },
            { secret: saved.secret, sender: saved.sender },
          )
          .then(
            () => options.registered(routineId, saved),
            (error: unknown) => {
              listening.delete(routineId);
              againAt ??= Date.now() + 60_000;
              options.later();
              console.error("A webhook wasn't registered.", messageOf(error));
            },
          ),
      );
    }
    for (const routineId of [...listening.keys()])
      if (!webhooks.has(routineId)) listening.delete(routineId);
  };
  return {
    // Those it listens to now.
    all: () => [...wanted.values()],
    next: () => againAt,
    tick: () => {
      if (againAt === null || againAt > Date.now()) return;
      againAt = null;
      listen(wanted);
    },
    webhooks: {
      change: changeWebhook,
      delete: (_routineId, { listen }) =>
        ctx.waitUntil(env.HOOKS.getByName(hookId(listen)).forget()),
      listen,
      make: makeWebhook,
      view: viewWebhook,
    } satisfies Options["webhooks"],
  };
};
