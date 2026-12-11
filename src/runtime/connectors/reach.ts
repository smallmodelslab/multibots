import type {
  AuthProvider,
  CallToolResult,
  Client,
  Tool,
} from "@modelcontextprotocol/client";
import { homedir } from "node:os";

// Connections to the connectors' MCP servers, over HTTP or to a program this
// computer runs. The SDK is loaded at the first one.

const version = "1.0.0";
// How long an app has to answer that it is there, and a connection nobody
// uses stays open.
const openMs = 60_000;
const idleMs = 5 * 60_000;

// How one is reached, as it is the moment it is opened.
export type Way =
  | { command: string; args: string[] }
  | {
      url: string;
      headers?: [name: string, value: string][];
      // The key to send, if it signs in; with the one the app just refused,
      // another.
      key: (refused?: string) => Promise<string | undefined>;
    };

// The app answers only once signed in to: where its refusal says how, and
// what to ask for.
export class SignInNeeded extends Error {
  constructor(
    name: string,
    readonly metadataUrl: URL | undefined,
    readonly scope: string | undefined,
  ) {
    super(`${name} needs the user to sign in to it.`);
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// Where keys may go: over HTTPS, or to what is on the user's own computers
// and network, which Tailscale's is.
const own =
  /^(localhost|.*\.localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[::1\]$|\[f[cd]|[^.]+$|.*\.(local|internal|ts\.net)$)/;
export const addressOf = (url: string) => {
  const parsed = URL.parse(url);
  if (parsed?.protocol === "https:") return parsed;
  if (parsed?.protocol === "http:" && own.test(parsed.hostname)) return parsed;
  throw new Error(
    parsed?.protocol === "http:"
      ? "Use an address that starts with https://: over http:// anyone on the way reads what is sent."
      : `${url} isn't the address of a server.`,
  );
};

// Whether only this computer reaches an address.
export const onlyHere = (url: string) =>
  /^(localhost|.*\.localhost|127\..*|\[::1\])$/.test(new URL(url).hostname);

const open = async (name: string, way: Way): Promise<Client> => {
  const { Client, SdkHttpError, SSEClientTransport, ...sdk } =
    await import("@modelcontextprotocol/client");
  const made = () =>
    new Client(
      { name: "multibots", title: "Multibots", version },
      {
        // What an app answers is the bot's to judge, not held back for how
        // it describes itself.
        jsonSchemaValidator: {
          getValidator: () => (input) => ({
            data: input as never,
            errorMessage: undefined,
            valid: true,
          }),
        },
      },
    );
  if ("command" in way) {
    const { getDefaultEnvironment, StdioClientTransport } =
      await import("@modelcontextprotocol/client/stdio");
    const transport = new StdioClientTransport({
      args: way.args,
      command: way.command,
      cwd: homedir(),
      env: getDefaultEnvironment(),
      stderr: "pipe",
    });
    // The last it said, for when it ends before it answers.
    let said = "";
    transport.stderr?.on("data", (data: Buffer) => {
      said = `${said}${data.toString()}`.slice(-2000);
    });
    const client = made();
    try {
      await client.connect(transport, { timeout: openMs });
    } catch (error) {
      await client.close().catch(() => {});
      throw new Error(
        (error as { code?: string }).code === "ENOENT"
          ? `There is no ${way.command} on this computer.`
          : `${name} didn't start: ${said.trim() || messageOf(error)}`,
      );
    }
    return client;
  }
  // The key each answer was asked with: another request may have had it
  // renewed by the time the app's refusal is read.
  const sent = new WeakMap<Response, string | null>();
  const authProvider: AuthProvider = {
    onUnauthorized: async ({ response }) => {
      const { resourceMetadataUrl, scope } =
        sdk.extractWWWAuthenticateParams(response);
      const key = /^Bearer (.+)$/.exec(sent.get(response) ?? "")?.[1];
      if (key === undefined || (await way.key()) === undefined)
        throw new SignInNeeded(name, resourceMetadataUrl, scope);
      await way.key(key);
    },
    token: () => way.key(),
  };
  const options = {
    authProvider,
    fetch: async (url: string | URL, init?: RequestInit) => {
      const response = await fetch(url, init);
      sent.set(response, new Headers(init?.headers).get("authorization"));
      return response;
    },
    requestInit: { headers: way.headers ?? [] },
  };
  const url = addressOf(way.url);
  const client = made();
  try {
    await client.connect(new sdk.StreamableHTTPClientTransport(url, options), {
      timeout: openMs,
    });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    // Servers of before 2025 speak over SSE alone, and refuse what is sent
    // to their address.
    if (
      !(error instanceof SdkHttpError) ||
      ![400, 404, 405].includes(error.status)
    )
      throw error;
    const older = made();
    try {
      await older.connect(new SSEClientTransport(url, options), {
        timeout: openMs,
      });
      return older;
    } catch (second) {
      await older.close().catch(() => {});
      throw second instanceof SignInNeeded ? second : error;
    }
  }
};

// An app that answered, with what it can do.
export class Connection {
  private constructor(
    private readonly client: Client,
    readonly tools: Tool[],
  ) {}

  static async open(name: string, way: Way) {
    const client = await open(name, way);
    try {
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, { timeout: openMs });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return new Connection(client, tools);
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  }

  call(
    tool: string,
    input: Record<string, unknown>,
    ms: number,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    return this.client.callTool(
      { arguments: input, name: tool },
      { maxTotalTimeout: ms, signal, timeout: ms },
    );
  }

  onClose(closed: () => void) {
    this.client.onclose = closed;
  }

  close() {
    void this.client.close().catch(() => {});
  }
}

type Opened = {
  at: number;
  connection: Promise<Connection>;
  idle?: NodeJS.Timeout;
};

// The connections open now, each by a name of its own: a connector's, or a
// run's own to one that keeps what its code leaves.
export class Connections {
  private readonly open = new Map<string, Opened>();

  // The one open under a key since a connector last changed, or a new one.
  async get(key: string, at: number, connect: () => Promise<Connection>) {
    const has = this.open.get(key);
    if (has && has.at === at) {
      this.rest(key, has);
      return has.connection;
    }
    this.close(key);
    const connection = connect();
    const opened: Opened = { at, connection };
    this.open.set(key, opened);
    const gone = () => {
      if (this.open.get(key) === opened) this.close(key);
    };
    try {
      (await connection).onClose(gone);
    } catch (error) {
      gone();
      throw error;
    }
    this.rest(key, opened);
    return connection;
  }

  // Closes once nobody used it for a while.
  private rest(key: string, opened: Opened) {
    clearTimeout(opened.idle);
    opened.idle = setTimeout(() => this.close(key), idleMs);
    opened.idle.unref?.();
  }

  close(key: string) {
    const has = this.open.get(key);
    if (!has) return;
    this.open.delete(key);
    clearTimeout(has.idle);
    void has.connection.then(
      (connection) => connection.close(),
      () => {},
    );
  }
}
