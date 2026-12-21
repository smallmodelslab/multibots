import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import type { MultidesktopState, Screen } from "@wrkrsh/multibots-runtime";
import { verifyClient } from "@wrkrsh/multibots-runtime/install";

import { RELEASE } from "./release";
import { Turns } from "./turns";

// This server's screen, for the bots it runs and the windows that watch
// them, through the Multidesktop client the runtime's release carries
// (scripts/runtime.ts), on a Mac, Windows and Linux. Multibots runs it
// without a cloud (`multidesktop --local`) until the runtime ends: a desktop
// that serves only this user's programs on a local socket. Its bridge is a
// process of its own, and on a Mac the one macOS asks the user to allow, so
// what macOS restarts for a permission is the bridge, never the runtime or
// its bots. Bots use the screen through m11's computer-use REPL, the one
// every wrkrsh product shares, and a window on another of the user's
// computers watches it over WebRTC, its offer handed to the desktop here.
// Once m11 is signed in to Multidesktop's cloud, bots also reach the user's
// other computers there, their screens and their shells, naming each in
// their tools.

const windows = process.platform === "win32";
const cloud = "https://multidesktop.cloud";

// Where a desktop listens for its config, as Multidesktop names it
// (multidesktop/peer/src/local.rs): a socket beside the config, or on
// Windows a pipe named after its whole path.
const endpoint = (config: string) =>
  windows
    ? `\\\\.\\pipe\\multidesktop-${config.replace(/[^A-Za-z0-9.]/gu, "-")}`
    : config.replace(/\.toml$/, ".sock");

// A Linux graphical session's variables, which a desktop needs to see and
// use the screen.
type Session = {
  DISPLAY?: string;
  WAYLAND_DISPLAY?: string;
  XAUTHORITY?: string;
};
const sessionOf = (env: Record<string, string | undefined>): Session => ({
  ...(env.DISPLAY && { DISPLAY: env.DISPLAY }),
  ...(env.WAYLAND_DISPLAY && { WAYLAND_DISPLAY: env.WAYLAND_DISPLAY }),
  ...(env.XAUTHORITY && { XAUTHORITY: env.XAUTHORITY }),
});

type Status = { version: string; starting: boolean; missing: string[] };

// What m11 answers for a cell: text and PNG screenshots.
export type ReplPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };
export type ReplResult = { content: ReplPart[]; isError: boolean };

// Reads one line at a time, null once the stream ends.
const lines = (input: NodeJS.ReadableStream) => {
  const queue: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let ended = false;
  const reader = createInterface({ input });
  reader.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else queue.push(line);
  });
  reader.on("close", () => {
    ended = true;
    for (const next of waiting.splice(0)) next(null);
  });
  return () =>
    new Promise<string | null>((done) => {
      const line = queue.shift();
      if (line !== undefined) done(line);
      else if (ended) done(null);
      else waiting.push(done);
    });
};

// How long after its last cell an m11 REPL closes its sessions, and with
// them the light along a screen's edges, which tells whoever sits there that
// a bot may be looking: a bot that thinks or does something else lets go,
// and its next cell opens them again.
const rest = "--rest=15";

// An m11 REPL, whose sessions, and the light along a screen's edges they
// keep on, end with it.
class Repl {
  private child: ChildProcess | null = null;
  private next: (() => Promise<string | null>) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly m11: string,
    private readonly args: string[],
  ) {}

  run(code: string, timeoutMs: number, signal?: AbortSignal) {
    const result = this.queue.then(() => this.cell(code, timeoutMs, signal));
    this.queue = result.catch(() => {});
    return result;
  }

  private async cell(code: string, timeoutMs: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.child) {
      const child = spawn(this.m11, this.args, {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      // One that fails to start ends its cell like one that exits.
      child.on("error", () => {});
      child.stdin!.on("error", () => {});
      child.on("close", () => {
        if (this.child === child) this.child = null;
      });
      this.child = child;
      this.next = lines(child.stdout!);
    }
    const { child, next } = this;
    // Stopping the run ends what the cell was doing.
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      child.stdin!.write(`${JSON.stringify({ code, timeoutMs })}\n`);
      const line = await next!();
      if (line === null) throw new Error("The computer's REPL ended.");
      return JSON.parse(line) as ReplResult;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  close() {
    this.child?.kill();
    this.child = null;
  }
}

// Keep one interpreter per target. A cell may keep variables between calls,
// but must never inherit another screen or select one outside its approval.
const bind = (
  target: string,
  code: string,
) => `globalThis.__connect ??= ((client) => {
  delete globalThis.md;
  return async () => {
    const machine = await client.getMachine(${JSON.stringify(target)});
    const bound = { ...machine, close: () => {
      if (globalThis.computer === bound) delete globalThis.computer;
      return machine.close();
    }};
    return bound;
  };
})(globalThis.md);
globalThis.computer ??= await __connect();
${code}`;

export class Repls {
  private here: Repl | null = null;
  private readonly others = new Map<string, Repl>();

  constructor(
    private readonly m11: string,
    private readonly config: string | null,
    private readonly turn: ReturnType<Turns["forRun"]>,
    private readonly target: (name: string) => string,
  ) {}

  // On this server's screen, or the named computer's.
  run(
    computer: string | null,
    code: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ) {
    if (computer === null) {
      if (!this.config) throw new Error("This server's screen can't be used.");
      const here = (this.here ??= new Repl(this.m11, [
        `--local=${this.config}`,
        "repl",
        rest,
      ]));
      return this.turn(
        (mine) => here.run(bind("local", code), timeoutMs, mine),
        (text, begun): ReplResult => ({
          content: [
            {
              // Stopping it ended the REPL.
              text: begun ? `${text} Your variables are gone.` : text,
              type: "text",
            },
          ],
          isError: false,
        }),
        { signal },
      );
    }
    const id = this.target(computer);
    let repl = this.others.get(id);
    if (!repl) {
      repl = new Repl(this.m11, ["repl", rest]);
      this.others.set(id, repl);
    }
    return repl.run(bind(id, code), timeoutMs, signal);
  }

  close() {
    this.here?.close();
    for (const repl of this.others.values()) repl.close();
  }
}

export class Computer {
  // The client's programs, where the release carries them.
  private readonly program: string;
  private readonly m11: string;
  // The desktop's config, which names its local socket.
  private readonly config: string;
  // On Wayland, the desktop asks the person at the computer to share the
  // screen as it starts, until the portal lets it share again without
  // asking, which Multidesktop notes in a file
  // (multidesktop/bridge/src/capture/linux/wayland.rs). Until then the
  // desktop starts only when the user allows the screen, so a server never
  // asks by itself.
  private readonly shared = join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "multidesktop/portal-token",
  );
  private desktop: ChildProcess | null = null;
  private started = 0;
  // The graphical session on Linux, and the one the desktop started in.
  private session: Session = {};
  private startedIn = "";
  // The client's version, null when this runtime carries none: one built
  // from source without it, or for a platform Multidesktop has no release
  // for.
  private version: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private state: Screen = null;
  private readonly views = new Map<string, Socket>();
  private readonly turns = new Turns();
  private closed = false;
  // The user's other computers on Multidesktop's cloud.
  private computers: { id: string; name: string }[] | null = null;
  private signingIn = false;
  private cloudTimer: NodeJS.Timeout | null = null;

  constructor(
    home: string,
    // The folder of the Multidesktop client.
    private readonly folder: string,
    private readonly name: string,
    private readonly onChange: () => void,
    // Opens the cloud's sign-in in the browser.
    private readonly openUrl: (url: string) => void,
  ) {
    const exe = windows ? ".exe" : "";
    this.program = join(folder, `multidesktop${exe}`);
    this.m11 = join(folder, `m11${exe}`);
    this.config = resolve(home, "multidesktop.toml");
  }

  private waits() {
    return (
      process.platform === "linux" &&
      Boolean(this.session.WAYLAND_DISPLAY) &&
      !existsSync(this.shared)
    );
  }

  screen() {
    return this.state;
  }

  multidesktop(): MultidesktopState {
    const { computers, signingIn, version } = this;
    return {
      computers: computers && this.others(),
      desktopIds: Object.fromEntries(
        (computers ?? []).map(({ name, id }) => [name, id]),
      ),
      signingIn,
      version,
    };
  }

  // Whether bots read the screen's text and read a long list or page
  // whole, which Multidesktop does with macOS's Vision: on this server when
  // it is a Mac, and on the user's other computers, which may be.
  reads() {
    return process.platform === "darwin" || this.others().length > 0;
  }

  // The user's other computers bots reach, by name.
  others() {
    return this.computers?.map(({ name }) => name) ?? [];
  }

  target(name: string) {
    const matches = this.computers?.filter((each) => each.name === name);
    if (matches?.length !== 1 || !matches[0]?.id)
      throw new Error("Choose a connected computer with a unique name.");
    return matches[0].id;
  }

  // A bot's REPLs for a run, `onWait` told while the user has the screen.
  repls(onWait?: (waiting: boolean) => void) {
    return new Repls(
      this.m11,
      this.state === "ready" ? this.config : null,
      this.turns.forRun(onWait),
      (name) => this.target(name),
    );
  }

  // The same for what else a bot's run does on the screen, as in Chrome.
  turn(onWait?: (waiting: boolean) => void) {
    return this.turns.forRun(onWait);
  }

  // The user takes the screen in a view of it, which its bots then wait to
  // use until that view is closed.
  take(session: string) {
    if (!this.views.has(session))
      throw new Error("That view of the screen closed. Open it again.");
    this.turns.take(session);
  }

  // How a command runs in another computer's shell, through Multidesktop.
  remoteShell(computer: string, command: string) {
    return { args: ["ssh", this.target(computer), command], file: this.m11 };
  }

  // The desktops m11 reaches through Multidesktop's cloud, by name, null
  // when it is not signed in there.
  private cloudDesktops() {
    return new Promise<{ id: string; name: string }[] | null>((done) =>
      execFile(
        this.m11,
        ["ls"],
        { timeout: 20_000, windowsHide: true },
        (error, stdout) => {
          if (error) return done(null);
          done(
            stdout
              .split("\n")
              .filter(Boolean)
              .map((line) => {
                const { id, name } = JSON.parse(line) as {
                  id: string;
                  name: string;
                };
                return { id, name };
              }),
          );
        },
      ),
    );
  }

  // Which of the user's computers m11 reaches through the cloud, this one
  // left out, looked at every minute.
  private async lookAround() {
    if (this.closed) return;
    const found = await this.cloudDesktops();
    const others =
      found &&
      found
        .filter(({ name }) => name !== this.name)
        .map(({ id, name }) => ({
          id,
          name: found.some(
            (other) =>
              other.id !== id &&
              other.name.toLowerCase() === name.toLowerCase(),
          )
            ? `${name} (${id})`
            : name,
        }));
    if (JSON.stringify(others) !== JSON.stringify(this.computers)) {
      this.computers = others;
      this.onChange();
    }
    if (this.cloudTimer) clearTimeout(this.cloudTimer);
    this.cloudTimer = setTimeout(() => void this.lookAround(), 60_000);
  }

  // Signs m11 in to Multidesktop's cloud in the browser, which `open` opens
  // for the app that asked.
  async signIn(open = this.openUrl) {
    if (this.signingIn || this.version === null) return;
    this.signingIn = true;
    this.onChange();
    try {
      await new Promise<void>((done, fail) => {
        const child = spawn(this.m11, ["login", "--cloud", cloud], {
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        });
        let said = "";
        child.stderr!.on("data", (chunk: Buffer) => {
          said += chunk.toString();
          const link = /Open (\S+) and confirm/.exec(said)?.[1];
          if (link) {
            open(link);
            said = "";
          }
        });
        child.on("error", fail);
        child.on("close", (code) =>
          code === 0
            ? done()
            : fail(
                new Error(said.trim().split("\n").at(-1) || "Sign-in failed."),
              ),
        );
      });
    } finally {
      // Signing in until the computers are known, and told also when it
      // failed and they are as they were.
      await this.lookAround();
      this.signingIn = false;
      this.onChange();
    }
  }

  async start() {
    this.version = await verifyClient(this.folder, RELEASE).then(
      () =>
        new Promise<string | null>((done) =>
          execFile(
            this.program,
            ["--version"],
            { timeout: 20_000, windowsHide: true },
            (error, stdout) =>
              done(error ? null : stdout.trim().split(" ").at(-1)!),
          ),
        ),
      () => null,
    );
    if (this.version === null) return;
    this.onChange();
    // Bots have a shell of their own.
    await writeFile(
      this.config,
      `name = ${JSON.stringify(this.name)}\nshell = false\n`,
    );
    void this.poll();
    void this.lookAround();
  }

  private set(state: Screen) {
    if (state === this.state) return;
    this.state = state;
    this.onChange();
  }

  // Which desktop bots use, and whether it can see and use the screen,
  // asked often until it can: macOS asks a person to allow it.
  private async poll() {
    if (this.closed) return;
    this.set(await this.check().catch(() => null));
    // One loop, also when Settings looked again in the meantime.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.poll(),
      this.state === "ready" ? 60_000 : 5_000,
    );
  }

  // The desktop, started when none runs, and again half a minute after one
  // ended. Only this runtime's own is asked, and not as it starts: one that
  // finds another's socket or pipe there, as another user of a Windows
  // computer could put one, ends at once.
  private async check(): Promise<Screen> {
    this.session = await this.lookForSession();
    if (!this.desktop) {
      if (this.waits()) return "blocked";
      if (Date.now() - this.started > 30_000) this.run();
      return null;
    }
    // A desktop from before the user's session began starts again in it.
    if (JSON.stringify(this.session) !== this.startedIn) {
      this.stop();
      this.started = 0;
      return null;
    }
    const status = await this.ask<Status>({ type: "status" }).catch(() => null);
    return status && screenOf(status);
  }

  // The graphical session on Linux: the runtime's own, or for a runtime
  // its login service runs, which outlasts the user's sessions and may
  // start before one, the one the session told systemd of last. What it
  // knew stands while systemd does not answer.
  private async lookForSession(): Promise<Session> {
    if (process.platform !== "linux") return {};
    const own = sessionOf(process.env);
    if (!process.env.INVOCATION_ID) return own;
    const said = await new Promise<string | null>((done) =>
      execFile(
        "systemctl",
        ["--user", "show-environment"],
        { timeout: 10_000 },
        (error, stdout) => done(error ? null : stdout),
      ),
    );
    if (said === null) return this.startedIn ? this.session : own;
    const told = sessionOf(
      Object.fromEntries(
        said
          .split("\n")
          .map((line) => /^(\w+)=(.*)$/.exec(line)?.slice(1) ?? [])
          .filter((pair) => pair.length),
      ) as Record<string, string>,
    );
    return told.DISPLAY || told.WAYLAND_DISPLAY ? told : own;
  }

  private run() {
    this.started = Date.now();
    this.startedIn = JSON.stringify(this.session);
    const desktop = spawn(this.program, ["--config", this.config, "--local"], {
      // The session's alone: not what the runtime had from one before it.
      env: {
        ...process.env,
        DISPLAY: undefined,
        WAYLAND_DISPLAY: undefined,
        XAUTHORITY: undefined,
        ...this.session,
      },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    this.desktop = desktop;
    desktop.on("error", () => {});
    desktop.stdin!.on("error", () => {});
    desktop.on("close", () => {
      if (this.desktop !== desktop) return;
      this.desktop = null;
      if (!this.closed) this.set(null);
    });
  }

  // Ends the desktop, which closing its stdin does.
  private stop() {
    this.desktop?.stdin?.end();
  }

  private socket() {
    return new Promise<Socket>((done, fail) => {
      const socket = connect(endpoint(this.config));
      socket.once("connect", () => done(socket));
      socket.once("error", fail);
    });
  }

  private async ask<T>(question: object) {
    const socket = await this.socket();
    socket.write(`${JSON.stringify(question)}\n`);
    const answer = await lines(socket)();
    socket.destroy();
    if (!answer) throw new Error("Multidesktop did not answer.");
    return JSON.parse(answer) as T;
  }

  // Asks System Settings to let the bridge record the screen and control
  // it; on Wayland, starts the desktop, which asks to share the screen.
  async allow() {
    if (!this.desktop && this.waits()) {
      this.run();
      return this.poll();
    }
    spawn(this.program, ["--config", this.config, "permissions"], {
      stdio: "ignore",
      windowsHide: true,
    })
      .on("error", () => {})
      .unref();
  }

  // Answers a window's WebRTC offer with a session of the desktop's, which
  // lasts until the window closes it or the desktop ends it. The desktop's
  // own addresses are in its answer; the window's, it learns from its checks.
  async view(sdp: string) {
    if (this.state !== "ready" || !this.desktop)
      throw new Error("This screen can't be shown.");
    const socket = await this.socket();
    socket.write('{"type":"signal"}\n');
    const next = lines(socket);
    const session = randomUUID();
    socket.write(
      `${JSON.stringify({ desktop: "local", sdp, session, type: "offer" })}\n`,
    );
    for (;;) {
      const line = await next();
      if (line === null) throw new Error("Multidesktop closed the session.");
      const signal = JSON.parse(line) as {
        type: string;
        session?: string;
        sdp?: string;
        reason?: string;
      };
      if (signal.session !== session) continue;
      if (signal.type === "close") {
        socket.destroy();
        throw new Error(signal.reason);
      }
      if (signal.type === "answer") {
        this.views.set(session, socket);
        socket.on("close", () => {
          this.views.delete(session);
          this.turns.lose(session);
        });
        // The connection is the session's: it goes once the session ends.
        void (async () => {
          for (let line = await next(); line !== null; line = await next())
            if ((JSON.parse(line) as { type: string }).type === "close") break;
          socket.destroy();
        })();
        return { session, sdp: signal.sdp! };
      }
    }
  }

  stopView(session: string) {
    this.turns.give(session);
    this.views.get(session)?.destroy();
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.cloudTimer) clearTimeout(this.cloudTimer);
    for (const socket of this.views.values()) socket.destroy();
    this.turns.close();
    this.stop();
  }
}

// What a desktop's status says of its screen.
const screenOf = ({ missing, starting }: Status): Screen =>
  starting ? null : missing.length ? "blocked" : "ready";
