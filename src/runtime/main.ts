import "./service-environment";

import { spawn } from "node:child_process";
import { openSync, writeSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { format } from "node:util";

import { Connection, dataFolder } from "@wrkrsh/multibots-runtime/connect";
import {
  command,
  commandTarget,
  failedSince,
  startedOk,
  startFailed,
} from "@wrkrsh/multibots-runtime/install";

import {
  back,
  fallback,
  installArchive,
  installed,
  moving,
  settle,
  update,
  VERSION,
} from "./release";

// `multibots`, the Multibots runtime's command: `run` is what the login
// service `up` registers starts, and keeps the runtime itself (`serve`)
// running; the rest install, update and look after it. Chrome runs it as
// the extension's native messaging host (`browser-host`).

const usage = `Usage: multibots <command>

  up              Start the runtime, and at every login
  down            Stop it, and no longer start it at login
  status          Whether it runs, and its release
  run             Run it here, as the login service does
  update          Install the newest release, which it moves to
  update --check  Only say whether there is a newer release
  install <file>  Install a downloaded release archive
  --version       This release
`;

const [name, ...args] = process.argv.slice(2);

// What a running runtime says, or null when none runs.
const running = async () => {
  try {
    const connection = await Connection.open(dataFolder(), "multibots", 2000);
    return connection;
  } catch {
    return null;
  }
};

const fail = (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
};

const main = async () => {
  switch (name) {
    case "--version":
      console.log(`multibots ${VERSION}`);
      return;
    case "browser-host": {
      const { browserHost } = await import("./host");
      browserHost(args[0]!, args[1]);
      return;
    }
    case "run": {
      const log = args[0] === "--service" ? await asService() : null;
      // An installed release keeps the runtime going under the login
      // service, across its updates; one from source is the runtime.
      if (await installed()) return supervise(log);
      const started = await serveHere(selfCommand());
      if (!started) {
        console.log("Multibots' runtime is already running.");
        process.exit(0);
      }
      console.log(`Multibots' runtime ${VERSION} is running.`);
      return;
    }
    case "serve": {
      const release = await installed();
      // A release on probation that does not come up gives way to the one
      // that last did.
      const from = release ? await fallback() : undefined;
      let started;
      try {
        started = await serveHere(release ? [command()] : selfCommand());
      } catch (error) {
        if (from) await back(from);
        throw error;
      }
      if (!started) {
        console.log("Multibots' runtime is already running.");
        process.exit(0);
      }
      console.log(`Multibots' runtime ${VERSION} is running.`);
      if (release)
        await settle().catch((error: unknown) =>
          console.error(
            "Multibots' runtime could not tidy its releases:",
            (error as Error).message,
          ),
        );
      return;
    }
    case "up": {
      const { up } = await import("./service");
      const since = Date.now();
      await up();
      for (let tries = 0; tries < 120; tries++) {
        const failed = await failedSince(dataFolder(), since);
        if (failed)
          throw new Error(`Multibots' runtime didn't start: ${failed}`);
        const connection = await running();
        if (connection) {
          console.log(
            `Multibots' runtime ${connection.runtime.version} is running, and starts at login.`,
          );
          connection.close();
          return;
        }
        await new Promise((wait) => setTimeout(wait, 500));
      }
      const { serviceLog } = await import("./service");
      throw new Error(
        `Multibots' runtime didn't start. Its log: ${serviceLog()}`,
      );
    }
    case "down": {
      const { down } = await import("./service");
      await down();
      const connection = await running();
      if (connection) {
        await connection.call("quit").catch(() => {});
        connection.close();
      }
      console.log(
        "Multibots' runtime is stopped, and no longer starts at login.",
      );
      return;
    }
    case "status": {
      const connection = await running();
      if (!connection) {
        console.log("Multibots' runtime isn't running.");
        process.exit(1);
      }
      const state = await connection.call("state").catch(() => null);
      console.log(
        `Multibots' runtime ${connection.runtime.version} is running for ${dataFolder()}${state ? `, ${state.hosts[0]?.server ? "a server" : "showing the bots"}` : ""}.`,
      );
      connection.close();
      return;
    }
    case "update": {
      if (args[0] === "--check") {
        const { latest, available } = await update(false);
        console.log(
          available
            ? `Multibots' runtime ${latest} is available.`
            : `Multibots' runtime ${VERSION} is the newest.`,
        );
        return;
      }
      // The running runtime installs it and moves to it at once; with none
      // running, it is installed here.
      const connection = await running();
      const { latest, available } = connection
        ? await connection.call("update")
        : await update(true);
      connection?.close();
      console.log(
        available
          ? `Multibots' runtime ${latest} is installed.`
          : `Multibots' runtime ${VERSION} is the newest.`,
      );
      return;
    }
    case "install": {
      if (!args[0]) throw new Error(usage);
      console.log(
        `Multibots' runtime ${await installArchive(args[0])} is installed.`,
      );
      return;
    }
    default:
      console.log(usage);
      if (name !== "help" && name !== "--help") process.exit(1);
  }
};

// Keeps the runtime running: starts the release the command leads to as
// `serve`, again when it moves to a newer one, which ends it with `moving`,
// and again, a little later each time, when it fails, as a release that
// didn't come up does once it has led the command back to the one before.
// Ends when the runtime ends of itself, as `down` stops it, or when stopped.
// The login service starts this once; on Windows nothing else would start
// the runtime again.
const supervise = async (log: number | null) => {
  let child: ReturnType<typeof spawn> | null = null;
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      stopping = true;
      if (child) child.kill(signal);
      else process.exit(0);
    });
  let failures = 0;
  for (;;) {
    const release = (await commandTarget()) ?? process.execPath;
    const started = Date.now();
    child = spawn(release, ["serve"], {
      stdio: log === null ? "inherit" : ["ignore", log, log],
      windowsHide: true,
    });
    const code = await new Promise<number | null>((done) => {
      child!.once("exit", (exit) => done(exit));
      child!.once("error", () => done(null));
    });
    child = null;
    if (stopping || code === 0) process.exit(0);
    if (code === moving) {
      failures = 0;
      continue;
    }
    // A runtime that ran a while failed once; one that keeps failing at
    // once waits longer each time, up to a minute.
    failures = Date.now() - started > 60_000 ? 1 : failures + 1;
    console.error(
      `Multibots' runtime ended with ${code ?? "an error"}; starting it again.`,
    );
    await delay(Math.min(60_000, 1000 * 2 ** failures));
  }
};

// As Windows' logon task starts `run`, with the environment `up` kept
// (`service-environment.ts`): its output and the runtime's go to the data
// folder's log, which nothing else keeps. The log's descriptor.
const asService = async () => {
  const { logFolder } = await import("./service");
  await mkdir(logFolder(), { recursive: true });
  const log = openSync(join(logFolder(), "runtime.log"), "a");
  console.log = console.error = (...parts: unknown[]) => {
    writeSync(log, `${format(...parts)}\n`);
  };
  return log;
};

// Serves this data folder; what keeps it from starting is kept for a GUI
// to show (`failedSince`) until one starts.
const serveHere = async (again: string[]) => {
  const { serve } = await import("./server");
  try {
    const started = await serve(again);
    if (started) await startedOk(dataFolder());
    return started;
  } catch (error) {
    await startFailed(dataFolder(), error).catch(() => {});
    throw error;
  }
};

const selfCommand = () => {
  const source = process.argv[1];
  return source?.endsWith(".ts")
    ? [process.execPath, source]
    : [process.execPath];
};

main().catch(fail);
