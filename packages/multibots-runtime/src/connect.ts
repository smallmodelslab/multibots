import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  protocol,
  type Args,
  type Method,
  type Result,
  type RuntimeEvents,
} from "./protocol";

// The runtime's data folder: the profile Multibots kept before the runtime
// (`OpenBots`), or `MULTIBOTS_HOME`, so more runtimes run beside the first.
export const dataFolder = () =>
  process.env.MULTIBOTS_HOME ||
  join(
    process.platform === "darwin"
      ? join(homedir(), "Library/Application Support")
      : process.platform === "win32"
        ? process.env.APPDATA || join(homedir(), "AppData/Roaming")
        : process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "OpenBots",
  );

// Where the runtime of a data folder listens: a Unix socket in it, which
// only the user reaches, or a named pipe on Windows. Either way a GUI also
// shows the token in the folder, which only the user reads.
export const socketPath = (home: string) =>
  process.platform === "win32"
    ? `\\\\.\\pipe\\multibots-${createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16)}`
    : join(home, "runtime.sock");
export const tokenPath = (home: string) => join(home, "runtime.token");

// Messages each take a line of JSON.
export const lines = (socket: Socket, take: (message: unknown) => void) => {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        take(JSON.parse(line));
      } catch {
        socket.destroy();
        return;
      }
    }
  });
};
export const send = (socket: Socket, message: unknown) =>
  socket.write(`${JSON.stringify(message)}\n`);

// What a runtime says to a GUI that connects: its protocol, the oldest it
// still answers, and its release.
export type Hello = { protocol: number; minimum: number; version: string };

// The runtime speaks a protocol other than the GUI's: an older one, which
// an update of the runtime fixes, or one newer than the GUI knows.
export class ProtocolMismatch extends Error {
  constructor(readonly runtime: Hello) {
    super(
      runtime.protocol < protocol
        ? `Multibots' runtime ${runtime.version} is older than this app needs.`
        : `Multibots' runtime ${runtime.version} is newer than this app. Update the app.`,
    );
  }
  get runtimeOlder() {
    return this.runtime.protocol < protocol;
  }
}

// A GUI's connection to the runtime of a data folder.
export class Connection {
  private next = 0;
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly listeners = new Map<string, Set<(value: never) => void>>();
  private readonly closers = new Set<() => void>();
  private closed = false;

  // The runtime's hello, once it answers.
  runtime: Hello = { minimum: 0, protocol: 0, version: "" };

  private constructor(
    private readonly socket: Socket,
    hello: (hello: Hello) => void,
  ) {
    let greeted = false;
    lines(socket, (message) => {
      const { id, result, error, event, value } = message as {
        id?: number;
        result?: unknown;
        error?: string;
        event?: string;
        value?: unknown;
        hello?: Hello;
      };
      if (!greeted) {
        greeted = true;
        const said = (message as { hello?: Hello }).hello;
        if (said) hello(said);
        else socket.destroy();
      } else if (event !== undefined)
        for (const listener of this.listeners.get(event) ?? [])
          listener(value as never);
      else if (id !== undefined) {
        const waiter = this.pending.get(id);
        this.pending.delete(id);
        if (error !== undefined) waiter?.reject(new Error(error));
        else waiter?.resolve(result);
      }
    });
    socket.on("close", () => {
      this.closed = true;
      for (const waiter of this.pending.values())
        waiter.reject(new Error("Multibots' runtime stopped."));
      this.pending.clear();
      for (const closer of this.closers) closer();
    });
  }

  // Connects to the runtime listening for `home`, and checks it speaks this
  // GUI's protocol; refused when none listens.
  static async open(
    home: string,
    client: string,
    timeoutMs = 5000,
  ): Promise<Connection> {
    const token = (await readFile(tokenPath(home), "utf8")).trim();
    const socket = connect(socketPath(home));
    let connection: Connection | undefined;
    const hello = await new Promise<Hello>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("Multibots' runtime did not answer."));
      }, timeoutMs);
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      socket.once("error", fail);
      socket.once("close", () =>
        fail(new Error("Multibots' runtime closed the connection.")),
      );
      socket.once("connect", () => send(socket, { client, protocol, token }));
      connection = new Connection(socket, (said) => {
        clearTimeout(timer);
        resolve(said);
      });
    });
    socket.on("error", () => {});
    if (hello.protocol < protocol || hello.minimum > protocol) {
      socket.destroy();
      throw new ProtocolMismatch(hello);
    }
    connection!.runtime = hello;
    return connection!;
  }

  call<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
    if (this.closed)
      return Promise.reject(new Error("Multibots' runtime stopped."));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        reject,
        resolve: resolve as (value: unknown) => void,
      });
      send(this.socket, { args, id, method });
    });
  }

  on<E extends keyof RuntimeEvents>(
    event: E,
    listener: (value: RuntimeEvents[E]) => void,
  ) {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set);
    set.add(listener as (value: never) => void);
    return () => void set.delete(listener as (value: never) => void);
  }

  onClose(listener: () => void) {
    this.closers.add(listener);
    return () => void this.closers.delete(listener);
  }

  close() {
    this.socket.destroy();
  }
}
