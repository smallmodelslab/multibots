import type { CallToolResult, Tool } from "@modelcontextprotocol/client";

import type {
  Connector,
  NewConnector,
  SignIn,
} from "../../shared/features/connectors";
import type { ReplPart, ReplResult } from "../computer";
import type { FeatureHost } from "../features";
import { logError } from "../log";
import { beginSignIn, revoke, type Begun } from "../oauth";
import { catalog, inCatalog } from "./catalog";
import { appHelp, inputOf, methodHelp } from "./help";
import { idFor, methodNames, toolNamed } from "./names";
import {
  addressOf,
  Connection,
  Connections,
  onlyHere,
  SignInNeeded,
  type Way,
} from "./reach";
import { keysOf, Renewing } from "./renewing";
import {
  changeEntry,
  changeSecret,
  known,
  readEntries,
  readEntry,
  readSecret,
  type Entry,
  type Secret,
} from "./saved";

// The connectors of one server: which there are, signing in to them, and
// calling them, for its bots' code and for the other servers when only this
// one reaches one.

// What another server asks of one is answered within the time a request
// between them may take.
const longestElsewhere = 4 * 60_000;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// What an app's tools are to a bot: those that run code as the wrkrsh
// products' REPLs do (packages/repl-rust), and the rest, its methods.
const isCode = ({ inputSchema, name }: Tool) =>
  /(^|_)repl$/.test(name) &&
  Object.hasOwn(inputSchema.properties ?? {}, "code");
const codeTool = (tools: Tool[]) => tools.find(isCode)?.name;
const methodsOf = (id: string, tools: Tool[]) => {
  const code = codeTool(tools);
  const resets = code?.replace(/repl$/, "reset");
  const hides = inCatalog(id)?.hides;
  return tools.filter(
    (tool) => tool.name !== code && tool.name !== resets && !hides?.(tool),
  );
};

// One being signed in to from here.
type SigningIn = { stop: AbortController; begun?: Begun };

const servers = new WeakMap<object, Connectors>();

export class Connectors {
  private readonly signingIn = new Map<string, SigningIn>();
  // Why each sign-in failed last, until the next.
  private readonly problems = new Map<string, string>();
  private readonly names = new Map<string, string>();
  private readonly connections = new Connections();
  private readonly renewing: Renewing;

  private constructor(private readonly host: FeatureHost) {
    this.renewing = new Renewing(
      host,
      (id) => inCatalog(id)?.name ?? this.names.get(id) ?? id,
    );
  }

  // A server's, whichever of its hosts asks.
  static of(host: FeatureHost) {
    let made = servers.get(host.shared);
    if (!made) servers.set(host.shared, (made = new Connectors(host)));
    return made;
  }

  async list(): Promise<Connector[]> {
    const entries = await readEntries(this.host);
    const view = (id: string, entry: Entry | undefined): Connector => {
      const { name, own } = known(id, entry);
      return {
        address: own
          ? null
          : (entry?.url ?? [entry?.command, ...(entry?.args ?? [])].join(" ")),
        catalog: own !== undefined,
        computer: entry?.on?.name ?? null,
        id,
        name,
        problem: this.problems.get(id) ?? null,
        status: this.signingIn.has(id)
          ? "connecting"
          : (entry?.status ?? "notConnected"),
      };
    };
    const there = (id: string) =>
      Object.hasOwn(entries, id) && !entries[id]!.gone
        ? entries[id]
        : undefined;
    return [
      ...catalog.map(({ id }) => view(id, there(id))),
      ...Object.keys(entries)
        .filter((id) => !inCatalog(id) && there(id))
        .map((id) => view(id, there(id)))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    ];
  }

  // Connects one, with what the user opens to sign in when it takes that.
  async connect(id: string): Promise<SignIn | null> {
    const { host } = this;
    const entry = await readEntry(host, id);
    const { name, own } = known(id, entry);
    if (!own && !entry) throw new Error("That connector is gone.");
    if (!own && entry?.on && entry.on.id !== host.id)
      throw new Error(
        `Connect ${name} in Multibots on ${entry.on.name}, which runs it.`,
      );
    return this.start(id, name, {
      ...entry,
      ...(own
        ? {
            url:
              typeof own.url === "string" ? own.url : await own.url(host.name),
          }
        : {}),
      local: own?.local,
      secret: (await readSecret(host, id)) ?? {},
    });
  }

  async add(
    connector: NewConnector,
  ): Promise<{ id: string; signIn: SignIn | null }> {
    const name = connector.name.trim();
    if (!name) throw new Error("Give it a name.");
    const entries = await readEntries(this.host);
    const id = idFor(
      name,
      (each) =>
        inCatalog(each) !== undefined ||
        (Object.hasOwn(entries, each) && !entries[each]!.gone),
    );
    this.names.set(id, name);
    if (connector.type === "command")
      return {
        id,
        signIn: await this.start(id, name, {
          args: connector.args,
          command: connector.command,
          secret: {},
        }),
      };
    const { clientId, clientSecret, headers } = connector;
    return {
      id,
      signIn: await this.start(id, name, {
        secret: {
          ...(headers.length
            ? { headers: headers.map((each) => [each.name, each.value]) }
            : {}),
          ...(clientId
            ? {
                registered: {
                  id: clientId,
                  ...(clientSecret ? { secret: clientSecret } : {}),
                },
              }
            : {}),
        },
        url: addressOf(connector.url).href,
      }),
    };
  }

  // Tries one, and keeps it once it answers, or once the user signed in to
  // it, which goes on after this.
  private async start(
    id: string,
    name: string,
    at: Pick<Entry, "args" | "command" | "url"> & {
      local?: true;
      secret: Secret;
    },
  ): Promise<SignIn | null> {
    const { host } = this;
    this.cancel(id);
    const attempt: SigningIn = { stop: new AbortController() };
    const mine = () => this.signingIn.get(id) === attempt;
    const over = () => {
      if (!mine()) return;
      this.signingIn.delete(id);
      host.changed();
    };
    this.signingIn.set(id, attempt);
    this.problems.delete(id);
    host.changed();
    const { args, command, local, secret, url } = at;
    const wayWith = (key?: string): Way =>
      command !== undefined
        ? { args: args ?? [], command }
        : { headers: secret.headers, key: async () => key, url: url! };
    const keep = async (
      connection: Connection | null,
      signIn?: Secret["signIn"],
    ) => {
      const { signIn: before, ...rest } = secret;
      await changeSecret(host, id, () => ({
        ...rest,
        ...(signIn ? { signIn } : connection ? {} : { signIn: before }),
      }));
      await changeEntry(host, id, (entry) => ({
        at: 0,
        name,
        ...(inCatalog(id) ? {} : { args, command, url }),
        ...(command !== undefined || local || onlyHere(url!)
          ? { on: { id: host.id, name: host.name } }
          : {}),
        ...(connection
          ? {
              code: codeTool(connection.tools),
              status: "connected",
              tools: methodsOf(id, connection.tools).map((tool) => tool.name),
            }
          : {
              status:
                entry?.status === "needsReconnecting"
                  ? "needsReconnecting"
                  : "notConnected",
            }),
      }));
      if (!connection) return;
      // It has the first key alone: the next is opened with those renewed.
      if (signIn) return connection.close();
      const entry = await readEntry(host, id);
      if (entry)
        await this.connections.get(id, entry.at, async () => connection);
    };
    let needed: SignInNeeded;
    try {
      const connection = await Connection.open(name, wayWith());
      if (!mine()) {
        connection.close();
        throw new Error("Stopped.");
      }
      await keep(connection);
      over();
      void this.tell(id);
      return null;
    } catch (error) {
      if (!(error instanceof SignInNeeded) || !mine()) {
        over();
        throw error;
      }
      needed = error;
    }
    try {
      if (
        secret.headers?.some(([name]) => name.toLowerCase() === "authorization")
      )
        throw new Error(`${name} refused the key in its headers.`);
      const begun = await beginSignIn({
        client: "Multibots",
        document: true,
        done: {
          failed: `${name} isn't connected`,
          signedIn: `${name} is connected`,
        },
        metadataUrl: needed.metadataUrl,
        name,
        registered: secret.registered,
        scope: needed.scope,
        signal: attempt.stop.signal,
        url: url!,
      });
      attempt.begun = begun;
      if (!mine()) throw new Error("Stopped.");
      // One the user added is there while they sign in, and after if they
      // don't.
      if (!inCatalog(id)) await keep(null);
      void begun.signedIn
        .then(async ({ answer, grant }) => {
          const keys = keysOf(answer);
          const connection = await Connection.open(name, wayWith(keys.access));
          if (!mine()) {
            connection.close();
            await revoke(grant, keys.refresh ?? keys.access);
            return;
          }
          await keep(connection, {
            ...keys,
            grant,
            id: crypto.randomUUID(),
            keeper: { id: host.id, name: host.name },
            turn: 1,
          });
          begun.end(true, "You can close this tab.");
          over();
          void this.tell(id);
        })
        .catch((error: unknown) => {
          const why =
            error instanceof SignInNeeded
              ? `${name} didn't take the sign-in.`
              : messageOf(error);
          begun.end(false, mine() ? why : "Go back to Multibots to try again.");
          if (mine()) this.problems.set(id, why);
          over();
        });
      return { server: host.id, url: begun.url };
    } catch (error) {
      attempt.begun?.end(false, "Go back to Multibots to try again.");
      over();
      throw error;
    }
  }

  finish(id: string, address: string) {
    const begun = this.signingIn.get(id)?.begun;
    if (!begun) throw new Error("That sign-in is over. Begin it again.");
    begun.finish(address);
  }

  cancel(id: string) {
    const attempt = this.signingIn.get(id);
    if (!attempt) return;
    this.signingIn.delete(id);
    attempt.begun?.end(false, "Go back to Multibots to try again.");
    attempt.stop.abort(new Error("Stopped."));
    this.host.changed();
  }

  // Signs out of one, whose app is told when it can be.
  async disconnect(id: string) {
    const { host } = this;
    this.cancel(id);
    this.problems.delete(id);
    const signIn = (await readSecret(host, id))?.signIn;
    await changeEntry(
      host,
      id,
      (entry) =>
        entry && {
          at: 0,
          gone: true,
          name: entry.name,
          status: "notConnected",
        },
    );
    if (await readSecret(host, id)) await changeSecret(host, id, () => null);
    this.connections.close(id);
    if (signIn)
      await revoke(signIn.grant, signIn.refresh ?? signIn.access).catch(
        () => {},
      );
  }

  // Those a run may use, by id, with what it calls their methods.
  async connected() {
    const entries = await readEntries(this.host);
    return Object.entries(entries)
      .filter(([, entry]) => !entry.gone && entry.status === "connected")
      .map(([id, entry]) => ({
        ...known(id, entry),
        code: entry.code !== undefined,
        id,
        methods: [...methodNames(id, entry.tools ?? []).keys()],
        on: entry.on?.name,
      }));
  }

  // One that is connected, and the server to ask for it when that isn't this
  // one.
  private async at(id: string) {
    const { host } = this;
    const entry = await readEntry(host, id);
    const { name } = known(id, entry);
    this.names.set(id, name);
    if (entry?.status !== "connected")
      throw new Error(
        entry?.status === "needsReconnecting"
          ? `${name} needs the user to sign in to it again: ask with connect_app.`
          : `${name} isn't connected: ask with connect_app.`,
      );
    const { on } = entry;
    if (!on || on.id === host.id) return { entry, name, server: null };
    if (!host.servers().some((server) => server.id === on.id))
      throw new Error(`${name} is on ${on.name}, which is offline.`);
    return { entry, name, server: on.id };
  }

  // A connection to one here, kept open under a key of its own.
  private async open(id: string, name: string, entry: Entry, key = id) {
    const own = inCatalog(id);
    try {
      return await this.connections.get(key, entry.at, async () =>
        Connection.open(
          name,
          entry.command !== undefined
            ? { args: entry.args ?? [], command: entry.command }
            : {
                headers: (await readSecret(this.host, id))?.headers,
                key: (refused) => this.renewing.key(id, refused),
                url: !own
                  ? entry.url!
                  : typeof own.url === "string"
                    ? own.url
                    : await own.url(this.host.name),
              },
        ),
      );
    } catch (error) {
      if (error instanceof SignInNeeded)
        await changeEntry(
          this.host,
          id,
          (now) => now && { ...now, status: "needsReconnecting" },
        );
      throw error;
    }
  }

  // Calls a tool of one, by the name a bot's code has for it: everything a
  // bot does in an app goes through here.
  async call(
    id: string,
    method: string,
    args: unknown[],
    ms: number,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    const { entry, name, server } = await this.at(id);
    if (server !== null)
      return (await this.host.ask(
        "call",
        { args, id, method, ms: Math.min(ms, longestElsewhere) },
        { hostId: server },
      )) as CallToolResult;
    const once = async () => {
      const connection = await this.open(id, name, entry);
      const tools = methodsOf(id, connection.tools);
      const named = toolNamed(
        id,
        tools.map((tool) => tool.name),
        method,
      );
      const tool = tools.find((each) => each.name === named);
      if (!tool)
        throw new Error(
          `${id} has no ${method}. help(${id}) lists what it has.`,
        );
      return connection.call(tool.name, inputOf(tool, args), ms, signal);
    };
    try {
      return await once();
    } catch (error) {
      // The app did nothing: it forgot the session, or refused a key another
      // server had renewed long ago.
      const { status } = error as { status?: number };
      if (status !== 401 && status !== 404) throw error;
      this.connections.close(id);
      return once();
    }
  }

  async help(id: string, method: string | null): Promise<string> {
    const { entry, name, server } = await this.at(id);
    if (server !== null)
      return (await this.host.ask(
        "help",
        { id, method },
        { hostId: server },
      )) as string;
    const connection = await this.open(id, name, entry);
    const tools = methodsOf(id, connection.tools);
    if (method === null)
      return [
        connection.tools.find(isCode)?.description,
        tools.length && appHelp(id, name, tools),
      ]
        .filter(Boolean)
        .join("\n\n");
    const names = tools.map((tool) => tool.name);
    const named = toolNamed(id, names, method);
    const tool = tools.find((each) => each.name === named);
    if (!tool)
      throw new Error(`${id} has no ${method}. help(${id}) lists what it has.`);
    const [called] = [...methodNames(id, names)].find(
      ([, each]) => each === named,
    )!;
    return methodHelp(id, called, tool);
  }

  // Runs code in one that takes it, where what it leaves lasts for the run
  // it is of.
  async code(
    id: string,
    run: string,
    code: string,
    ms: number,
    signal?: AbortSignal,
  ): Promise<ReplResult> {
    const { entry, name, server } = await this.at(id);
    if (server !== null)
      return (await this.host.ask(
        "code",
        { code, id, ms: Math.min(ms, longestElsewhere), run },
        { hostId: server },
      )) as ReplResult;
    const connection = await this.open(id, name, entry, `${id}/${run}`);
    const tool = connection.tools.find(isCode);
    if (!tool) throw new Error(`${name} runs no code.`);
    const result = await connection.call(
      tool.name,
      {
        code,
        ...(Object.hasOwn(tool.inputSchema.properties ?? {}, "timeoutMs")
          ? { timeoutMs: ms }
          : {}),
      },
      ms + 5000,
      signal,
    );
    return {
      content: result.content.flatMap((part): ReplPart[] =>
        part.type === "text"
          ? [{ text: part.text, type: "text" }]
          : part.type === "image"
            ? [{ data: part.data, mimeType: part.mimeType, type: "image" }]
            : [],
      ),
      isError: result.isError ?? false,
    };
  }

  // Closes what a run ran code in.
  async end(id: string, run: string) {
    const on = (await readEntry(this.host, id))?.on;
    if (!on || on.id === this.host.id)
      return this.connections.close(`${id}/${run}`);
    await this.host.ask("end", { id, run }, { hostId: on.id });
  }

  renew(id: string, turn: number) {
    return this.renewing.here(id, turn);
  }
  turn(id: string) {
    return this.renewing.turn(id);
  }

  // Wakes the bots that asked for one, each on the server writing it.
  private async tell(id: string) {
    const { host } = this;
    for (const { id: botId } of host.bots.list())
      try {
        const asked = await host.bot(botId).read<Asked>(askedFile, {});
        if (Object.values(asked).includes(id))
          await host.ask("connected", { id }, { botId });
      } catch (error) {
        logError("connectors", "A bot didn't hear that its app is connected.", {
          error,
        });
      }
  }
}

// What a bot asked the user to connect, by the card that asks.
export type Asked = { [cardId: string]: string };
export const askedFile = "connectors.json";
