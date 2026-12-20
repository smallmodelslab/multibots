import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type {
  ConnectCard,
  ConnectorsCommands,
} from "../../shared/features/connectors";
import type { ReplResult } from "../computer";
import {
  askedFile,
  Connectors,
  type Asked,
  type Called,
  type Went,
} from "../connectors/connectors";
import { catalog } from "../connectors/catalog";
import { addressOf } from "../oauth";
import { sentCall } from "../connectors/messages";
import { Repl, valueOf } from "../connectors/repl";
import { mergeSaved } from "../connectors/saved";
import { defineCard, defineFeature, type FeatureHost } from "../features";
import { logError } from "../log";
import { MaybeSent } from "../plugins";

// The connectors (../connectors): the apps the user's bots reach, each an
// MCP server and how it signs in. A bot uses them all from one place, a
// JavaScript REPL its run has once something is connected (run_code), and
// asks the user for one that isn't (connect_app).

// What the servers ask each other: a key renewed, how often one saw it
// renewed, and what only one of them reaches, a message sent through it
// included; and the bot's own, that an app it asked for is connected.
type ServersCommands = {
  call: {
    input: { id: string; method: string; args: unknown[]; ms: number };
    result: Called;
  };
  code: {
    input: { id: string; run: string; code: string; ms: number };
    result: ReplResult;
  };
  connected: { input: { id: string }; result: null };
  end: { input: { id: string; run: string }; result: null };
  help: { input: { id: string; method: string | null }; result: string };
  renew: { input: { id: string; turn: number }; result: null };
  send: {
    input: { id: string; input: Record<string, unknown>; tool: string };
    result: Went;
  };
  turn: { input: { id: string }; result: number };
};

const mostMethods = 2000;

// What the bot is told of the methods of one, which help says in full.
const methodsText = (methods: string[]) => {
  const text = methods.join(", ");
  return text.length > mostMethods
    ? `${text.slice(0, text.lastIndexOf(",", mostMethods))}, and more`
    : text;
};

// Takes what a bot asked for off its list: the cards that asked.
const answered = async (host: FeatureHost, botId: string, id: string) => {
  const cards: string[] = [];
  await host.bot(botId).update<Asked>(askedFile, {}, (asked) =>
    Object.fromEntries(
      Object.entries(asked).filter(([cardId, wanted]) => {
        if (wanted === id) cards.push(cardId);
        return wanted !== id;
      }),
    ),
  );
  return cards;
};

const nowConnected = (name: string) =>
  `The user connected ${name}. Go on with what you needed it for.`;

export const connectors = defineFeature<ConnectorsCommands & ServersCommands>({
  cards: {
    connect: defineCard<ConnectCard>({
      decide: async ({ data }, { choice }, { botId, host }) => {
        const { connector: id, name } = data;
        if (choice !== "connected") {
          await answered(host, botId, id);
          return;
        }
        const all = await Connectors.of(host).list();
        if (
          !all.some(
            (each) =>
              (each.id === id || each.url === id) &&
              each.status === "connected",
          )
        )
          throw new Error(`${name} isn't connected yet.`);
        await answered(host, botId, id);
        return { wake: nowConnected(name) };
      },
      text: ({ choice, data, state }) =>
        state === "waiting"
          ? `Connect ${data.name}?`
          : choice === "later"
            ? `${data.name} wasn't connected.`
            : `${data.name} is connected.`,
    }),
  },
  commands: {
    add: (connector, { host }) => Connectors.of(host).add(connector),
    call: ({ args, id, method, ms }, { host }) =>
      Connectors.of(host).call(id, method, args, ms),
    cancel: async ({ id }, { host }) => {
      Connectors.of(host).cancel(id);
      return null;
    },
    code: ({ code, id, ms, run }, { host }) =>
      Connectors.of(host).code(id, run, code, ms),
    connect: ({ id }, { host }) => Connectors.of(host).connect(id),
    connected: async ({ id }, { botId, host }) => {
      let name: string | null = null;
      for (const cardId of await answered(host, botId!, id))
        await host.cards.change<ConnectCard>(botId!, cardId, (card) => {
          name = card.data.name;
          return { state: "done" };
        });
      if (name !== null) await host.wake(botId!, nowConnected(name));
      return null;
    },
    disconnect: async ({ id }, { host }) => {
      await Connectors.of(host).disconnect(id);
      return null;
    },
    end: async ({ id, run }, { host }) => {
      await Connectors.of(host).end(id, run);
      return null;
    },
    finish: async ({ address, id }, { host }) => {
      Connectors.of(host).finish(id, address);
      return null;
    },
    help: ({ id, method }, { host }) => Connectors.of(host).help(id, method),
    list: (_input, { host }) => Connectors.of(host).list(),
    remote: async ({ url, name }, { host }) => {
      const at = Connectors.of(host);
      const existing = (await at.list()).find((each) => each.url === url);
      if (existing)
        return {
          id: existing.id,
          signIn:
            existing.status === "connected"
              ? null
              : await at.connect(existing.id),
        };
      return at.add({
        type: "remote",
        url,
        name,
        clientId: "",
        clientSecret: "",
        headers: [],
      });
    },
    renew: async ({ id, turn }, { host }) => {
      await Connectors.of(host).renew(id, turn);
      return null;
    },
    send: async ({ id, input, tool }, { host }) => {
      try {
        return { result: await Connectors.of(host).send(id, tool, input) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          maybe: error instanceof MaybeSent,
        };
      }
    },
    turn: ({ id }, { host }) => Connectors.of(host).turn(id),
  },
  // It only shows the user a card.
  harmless: { connect_app: true },
  merge: mergeSaved,
  name: "connectors",
  // What starts routines when it happens in an app, such as mail that came,
  // goes here: a kind in `triggers` for each, and `host.fire` from a `start`
  // that listens to the app or a `tick` that asks it, by `Connectors.call`.
  // A routine's watch (./triggers/watch.ts) can't ask with run_code, which
  // may change things.
  prompt: async ({ host }) => {
    const all = await Connectors.of(host).list();
    const connected = await Connectors.of(host).connected();
    const apps = connected.filter(({ methods }) => methods.length);
    const programs = connected.filter(({ code }) => code);
    const missing = all.filter(({ status }) => status !== "connected");
    return [
      apps.length &&
        `Apps the user connected, each an object in run_code:\n${apps
          .map(
            ({ id, methods, name, on, own }) =>
              `- ${id}: ${name}${own ? `, ${own.use.replace(/\.$/, "")}` : ""}${on ? ` (on ${on})` : ""}. Methods: ${methodsText(methods)}.`,
          )
          .join("\n")}`,
      programs.length &&
        `Programs run_code also runs code in, named in its \`in\`, each with variables and objects of its own, which help("<its name>") says here first: ${programs
          .map(({ id, name, on }) => `${id} (${name}${on ? ` on ${on}` : ""})`)
          .join(", ")}.`,
      missing.length &&
        `Apps the user hasn't connected, which connect_app asks for once something you are asked to do needs one: ${missing
          .map(({ name }) => name)
          .join(", ")}.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  },
  // A message a bot's code sent, once the user sends it.
  sends: {
    connectors: async (message, { host }) => {
      const { id, input, tool } = sentCall(message);
      return valueOf(await Connectors.of(host).send(id, tool, input), () => {});
    },
  },
  tools: async (run) => {
    const at = Connectors.of(run.host);
    const connected = await at.connected();
    const programs = connected.filter(({ code }) => code);
    const tools: ToolSet = {
      connect_app: tool({
        description:
          "Shows a Connect card for an app. To add a remote MCP server, pass its display name as app and the public MCP endpoint as url. OAuth is automatic after the user clicks Connect. Never include credentials. Omit url for a known app. You are woken once it is connected: say why you need it and end your turn.",
        execute: async ({ app, url }) => {
          const endpoint = url ? addressOf(url) : null;
          if (
            endpoint &&
            (endpoint.username ||
              endpoint.password ||
              endpoint.search ||
              endpoint.hash)
          )
            return "Use a public MCP URL without credentials, query or fragment. For private settings use Plugins.";
          const all = await at.list();
          const bare = (text: string) =>
            text.toLowerCase().replace(/[^a-z0-9]/g, "");
          const known =
            endpoint && catalog.find((each) => each.url === endpoint.href);
          const found = endpoint
            ? all.find(
                (each) => each.id === known?.id || each.url === endpoint.href,
              )
            : all.find(
                ({ id, name }) => id === bare(app) || bare(name) === bare(app),
              );
          if (!found && !endpoint)
            return `Ask for the remote MCP URL for ${app}, then call connect_app with url. Known apps: ${all.map(({ name }) => name).join(", ")}.`;
          const id = known?.id ?? endpoint?.href ?? found!.id;
          const name = found?.name ?? app;
          const status = found?.status;
          if (status === "connected")
            return `${name} is connected: use it in run_code, from your next turn if you don't have that yet.`;
          const { bot } = run.host;
          const asked = await bot(run.botId).read<Asked>(askedFile, {});
          if (Object.values(asked).includes(id))
            return `A card already asks the user to connect ${name}.`;
          const card = await run.card<ConnectCard>("connect", {
            connector: id,
            name,
          });
          await bot(run.botId).update<Asked>(askedFile, {}, (before) => ({
            ...before,
            [card.id]: id,
          }));
          return `Asked the user to connect ${name}.`;
        },
        inputSchema: z.object({
          app: z.string().trim().min(1).max(100),
          url: z.string().trim().min(1).optional(),
        }),
      }),
    };
    if (!connected.length) return tools;

    // Begun by the run's first code, and over with the run.
    let repl: Repl | null = null;
    let calls = 0;
    const runId = crypto.randomUUID();
    const used = new Set<string>();
    run.onEnd(() => {
      repl?.close();
      for (const id of used)
        void at.end(id, runId).catch((error: unknown) =>
          logError("connectors", "A program didn't end with its run.", {
            error,
          }),
        );
    });
    const nameOf = (id: string) =>
      connected.find((each) => each.id === id)?.name ?? id;
    const here = (longest: number) =>
      (repl ??= new Repl({
        call: async (id, method, args, signal) => {
          calls += 1;
          run.working(`Using ${nameOf(id)}`);
          try {
            const called = await at.call(id, method, args, longest, signal);
            if ("result" in called) return called.result;
            signal.throwIfAborted();
            const told = await run.send(called.message);
            return {
              content: [
                {
                  text: typeof told === "string" ? told : JSON.stringify(told),
                  type: "text",
                },
              ],
            };
          } finally {
            calls -= 1;
            if (!calls) run.working("Running code");
          }
        },
        help: (id, method) => at.help(id, method),
        ids: Object.fromEntries(
          connected
            .filter(({ methods }) => methods.length)
            .map(({ id, methods }) => [id, methods]),
        ),
      }));
    const mostSeconds = 1800;
    return {
      ...tools,
      run_code: tool({
        description: `Runs JavaScript that uses the apps the user connected. Each is an object, such as \`const pages = await notion.search("launch plan")\`: a method takes an object of its fields, or its main one alone, and answers data. \`await help(notion)\` lists an app's methods and \`await help(notion.search)\` says what one takes: ask before you use one for the first time. Top-level await; variables last until your run ends, so keep what is long in one and print the part you need. The last value is printed, and console.log adds to it. wait(ms) waits; run things at once with Promise.all. There is no fetch, no files and no import here. A method that sends someone a message, such as an email, does not send it: the user is shown it as a draft in this conversation to review, change and send, and it answers the draft's id. If they turned drafts off for you, it goes out at once, so then call it only when they asked you to send. To write a draft again in place of one still waiting, add \`replaces_draft\`, its id, to the method's fields.${programs.length ? " `in` names a program to run the code in instead, with the objects it has instead of these; most stop a cell after two minutes." : ""}`,
        execute: async (input, { abortSignal }) => {
          // A routine's watch asks with what the bot gave it, defaults left out.
          const { code, timeoutSeconds = 120 } = input;
          const place = (input as { in?: string }).in;
          const ms = timeoutSeconds * 1000;
          if (place === undefined) {
            run.working("Running code");
            return here(mostSeconds * 1000).run(code, ms, abortSignal);
          }
          run.working(`Using ${nameOf(place)}`);
          used.add(place);
          return at.code(place, runId, code, ms, abortSignal);
        },
        inputSchema: z.object({
          code: z.string().min(1),
          ...(programs.length
            ? {
                in: z.enum(programs.map(({ id }) => id) as [string]).optional(),
              }
            : {}),
          timeoutSeconds: z.number().int().min(1).max(mostSeconds).default(120),
        }),
        toModelOutput: ({ output }) => ({
          type: "content",
          value: output.content.map((part) =>
            part.type === "image"
              ? {
                  data: { data: part.data, type: "data" as const },
                  mediaType: part.mimeType,
                  type: "file" as const,
                }
              : { text: part.text, type: "text" as const },
          ),
        }),
      }),
    };
  },
});
