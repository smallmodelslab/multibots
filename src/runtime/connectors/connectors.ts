import type { CallToolResult, Tool } from "@modelcontextprotocol/client";

import type {
  Connector,
  NewConnector,
  SignIn,
} from "../../shared/features/connectors";
import type { ReplPart, ReplResult } from "../computer";
import type { FeatureHost, Outgoing } from "../features";
import { logError } from "../log";
import { addressOf, beginSignIn, revoke, type Begun } from "../oauth";
import { MaybeSent } from "../plugins";
import { catalog, inCatalog } from "./catalog";
import { appHelp, inputOf, methodHelp } from "./help";
import { messageIn } from "./messages";
import { idFor, methodNames, toolNamed } from "./names";
import {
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
  type Address,
  type Entry,
  type Secret,
} from "./saved";

// The connectors of one server: which there are, signing in to them, and
// calling them, for its bots' code and for the other servers when only this
// one reaches one.

// What another server asks of one is answered within the time a request
// between them may take.
const longestElsewhere = 4 * 60_000;
// What a run ran code in ends with it, or once unused this long, should the
// run's server go away.
const runMs = 2 * 60 * 60_000;

// How long an app may take to send a message.
const sendMs = 2 * 60_000;

// What a call came to: what the app answered, or the message it would send.
export type Called = { message: Outgoing } | { result: CallToolResult };
// What came of a message sent through another server.
export type Went =
  | { error: string; maybe: boolean }
  | { result: CallToolResult };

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
    const addressIn = async (id: string) => {
      const { address } = await readSecret(this.host, id);
      return !address
        ? { address: null }
        : "url" in address
          ? { address: address.url, url: address.url }
          : { address: [address.command, ...address.args].join(" ") };
    };
    const view = async (
      id: string,
      entry: Entry | undefined,
    ): Promise<Connector> => {
      const { name, own } = known(id, entry);
      return {
        ...(own ? { address: null } : await addressIn(id)),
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
    const added = await Promise.all(
      Object.keys(entries)
        .filter((id) => !inCatalog(id) && there(id))
        .map((id) => view(id, there(id))),
    );
    return [
      ...(await Promise.all(catalog.map(({ id }) => view(id, there(id))))),
      ...added.toSorted((a, b) => a.name.localeCompare(b.name)),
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
    const secret = await readSecret(host, id);
    return this.start(id, name, {
      address: await this.where(id, name, secret),
      local: own?.local,
      secret,
    });
  }

  // Where one is reached from here.
  private async where(
    id: string,
    name: string,
    { address }: Secret,
  ): Promise<Address> {
    const own = inCatalog(id);
    if (own)
      return {
        url:
          typeof own.url === "string" ? own.url : await own.url(this.host.name),
      };
    if (!address)
      throw new Error(
        `Where ${name} is hasn't reached this computer. Try again.`,
      );
    return address;
  }

  // Two cards can be accepted before either sign-in appears in the list.
  private readonly opening = new Map<
    string,
    Promise<{ id: string; signIn: SignIn | null }>
  >();
  remote(name: string, url: string) {
    const pending = this.opening.get(url);
    if (pending) return pending;
    const started = this.openRemote(name, url).finally(() =>
      this.opening.delete(url),
    );
    this.opening.set(url, started);
    return started;
  }

  private async openRemote(name: string, url: string) {
    const existing = (await this.list()).find((each) => each.url === url);
    if (existing)
      return {
        id: existing.id,
        signIn:
          existing.status === "connected"
            ? null
            : await this.connect(existing.id),
      };
    return this.add({
      type: "remote",
      url,
      name,
      clientId: "",
      clientSecret: "",
      headers: [],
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
        this.signingIn.has(each) ||
        inCatalog(each) !== undefined ||
        (Object.hasOwn(entries, each) && !entries[each]!.gone),
    );
    this.names.set(id, name);
    if (connector.type === "command")
      return {
        id,
        signIn: await this.start(id, name, {
          address: { args: connector.args, command: connector.command },
          secret: {},
        }),
      };
    const { clientId, clientSecret, headers } = connector;
    return {
      id,
      signIn: await this.start(id, name, {
        address: { url: addressOf(connector.url).href },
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
      }),
    };
  }

  // Tries one, and keeps it once it answers, or once the user signed in to
  // it, which goes on after this.
  private async start(
    id: string,
    name: string,
    at: { address: Address; local?: true; secret: Omit<Secret, "at"> },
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
    const { address, local, secret } = at;
    const { headers, registered } = secret;
    const wayWith = (key?: string): Way =>
      "url" in address
        ? { headers, key: async () => key, url: address.url }
        : address;
    const keep = async (
      connection: Connection | null,
      signIn?: Secret["signIn"],
    ) => {
      await changeSecret(host, id, (before) => ({
        ...(inCatalog(id) ? {} : { address }),
        at: Math.max(Date.now(), before.at + 1),
        headers,
        registered,
        signIn,
      }));
      await changeEntry(host, id, () => ({
        at: 0,
        name,
        ...(local || !("url" in address) || onlyHere(address.url)
          ? { on: { id: host.id, name: host.name } }
          : {}),
        ...(connection
          ? {
              code: codeTool(connection.tools),
              status: "connected",
              tools: methodsOf(id, connection.tools).map((tool) => tool.name),
            }
          : { status: "notConnected" }),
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
      void this.tell(id, address);
      return null;
    } catch (error) {
      if (!(error instanceof SignInNeeded) || !mine()) {
        over();
        throw error;
      }
      needed = error;
    }
    try {
      if (!("url" in address)) throw needed;
      if (headers?.some(([name]) => name.toLowerCase() === "authorization"))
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
        registered,
        scope: needed.scope,
        signal: attempt.stop.signal,
        url: address.url,
      });
      attempt.begun = begun;
      if (!mine()) throw new Error("Stopped.");
      // One the user added is there while they sign in, and after if they
      // don't.
      if (!inCatalog(id) && !(await readEntry(host, id))) await keep(null);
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
            turn: (secret.signIn?.turn ?? 0) + 1,
          });
          begun.end(true, "You can close this tab.");
          over();
          void this.tell(id, address);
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
    // The computer it is on signs out, as only that one reaches it; while it
    // is offline the app isn't told.
    const on = (await readEntry(host, id))?.on ?? host;
    if (
      on.id !== host.id &&
      host.servers().some((server) => server.id === on.id)
    )
      return void (await host.askServer(on.id, "disconnect", { id }));
    const { signIn } = await readSecret(host, id);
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
    await changeSecret(host, id, ({ at }) => ({
      at: Math.max(Date.now(), at + 1),
    }));
    this.connections.close(id);
    if (signIn && on.id === host.id)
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

  // A connection to one here, a run's own when it is given.
  private async open(id: string, name: string, entry: Entry, run?: string) {
    try {
      return await this.connections.get(
        run === undefined ? id : `${id}/${run}`,
        entry.at,
        async () => {
          const secret = await readSecret(this.host, id);
          const address = await this.where(id, name, secret);
          return Connection.open(
            name,
            "url" in address
              ? {
                  headers: secret.headers,
                  key: (refused) => this.renewing.key(id, refused),
                  url: address.url,
                }
              : address,
          );
        },
        run === undefined ? undefined : runMs,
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

  // Does something with a tool of one here, by the name a bot's code has for
  // it.
  private async using<T>(
    { entry, id, name }: { entry: Entry; id: string; name: string },
    method: string,
    act: (connection: Connection, tool: Tool) => Promise<T>,
  ): Promise<T> {
    let connection: Connection | undefined;
    const once = async () => {
      connection = undefined;
      connection = await this.open(id, name, entry);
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
      return act(connection, tool);
    };
    try {
      return await once();
    } catch (error) {
      // The app did nothing: it forgot the session, or refused a key another
      // server had renewed long ago.
      const { status } = error as { status?: number };
      if (status !== 401 && status !== 404) throw error;
      if (connection) this.connections.close(id, connection);
      return once();
    }
  }

  // Calls a tool of one, by the name a bot's code has for it: everything a
  // bot does in an app goes through here. One that would send someone a
  // message is not called: it answers the message, for the user to send.
  async call(
    id: string,
    method: string,
    args: unknown[],
    ms: number,
    signal?: AbortSignal,
  ): Promise<Called> {
    const { entry, name, server } = await this.at(id);
    if (server !== null)
      return (await this.host.askServer(server, "call", {
        args,
        id,
        method,
        ms: Math.min(ms, longestElsewhere),
      })) as Called;
    return this.using({ entry, id, name }, method, async (connection, tool) => {
      const input = inputOf(tool, args);
      const message = await messageIn(this.host, { id, name }, tool, input);
      return message
        ? { message }
        : { result: await connection.call(tool.name, input, ms, signal) };
    });
  }

  // Sends a message the user sent, by the call it is.
  async send(
    id: string,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const { entry, name, server } = await this.at(id);
    if (server !== null) {
      const went = (await this.host
        .askServer(server, "send", { id, input, tool })
        .catch((error: unknown) => {
          throw new MaybeSent(messageOf(error));
        })) as Went;
      if ("result" in went) return went.result;
      throw went.maybe ? new MaybeSent(went.error) : new Error(went.error);
    }
    return this.using({ entry, id, name }, tool, (connection, { name }) =>
      connection.call(name, input, sendMs).catch((error: unknown) => {
        // What the app itself refused, it didn't send.
        const { code, status } = error as { code?: unknown; status?: number };
        throw error instanceof SignInNeeded ||
          typeof code === "number" ||
          (status !== undefined && status < 500 && status !== 408)
          ? error
          : new MaybeSent(messageOf(error));
      }),
    );
  }

  async help(id: string, method: string | null): Promise<string> {
    const { entry, name, server } = await this.at(id);
    if (server !== null)
      return (await this.host.askServer(server, "help", {
        id,
        method,
      })) as string;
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
      return (await this.host.askServer(server, "code", {
        code,
        id,
        ms: Math.min(ms, longestElsewhere),
        run,
      })) as ReplResult;
    const connection = await this.open(id, name, entry, run);
    const tool = connection.tools.find(isCode);
    if (!tool) throw new Error(`${name} runs no code.`);
    const { timeoutMs } = (tool.inputSchema.properties ?? {}) as {
      timeoutMs?: { maximum?: number };
    };
    const result = await connection.call(
      tool.name,
      {
        code,
        ...(timeoutMs
          ? { timeoutMs: Math.min(ms, timeoutMs.maximum ?? ms) }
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
    await this.host.askServer(on.id, "end", { id, run });
  }

  renew(id: string, turn: number) {
    return this.renewing.here(id, turn);
  }
  turn(id: string) {
    return this.renewing.turn(id);
  }

  // Wakes the bots that asked for one, each on the server writing it.
  private async tell(id: string, address: Address) {
    const { host } = this;
    for (const { id: botId } of host.bots.list())
      try {
        const asked = await host.bot(botId).read<Asked>(askedFile, {});
        const wanted = Object.values(asked);
        for (const key of inCatalog(id) || !("url" in address)
          ? [id]
          : [id, address.url])
          if (wanted.includes(key))
            await host.ask("connected", { id: key }, botId);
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
