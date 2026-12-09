import { Connection, dataFolder } from "@wrkrsh/multibots-runtime/connect";
import { command } from "@wrkrsh/multibots-runtime/install";

import {
  back,
  fallback,
  installArchive,
  installed,
  settle,
  update,
  VERSION,
} from "./release";

// `multibots`, the Multibots runtime's command: `run` is the runtime
// itself, which the login service `up` registers starts; the rest install,
// update and look after it. Chrome runs it as the extension's native
// messaging host (`browser-host`).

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
      const { serve } = await import("./server");
      const release = await installed();
      // A release on probation that does not come up gives way to the one
      // that last did.
      const from = release ? await fallback() : undefined;
      try {
        const started = await serve(release ? [command()] : selfCommand());
        if (!started) {
          console.log("Multibots' runtime is already running.");
          process.exit(0);
        }
        console.log(`Multibots' runtime ${VERSION} is running.`);
        if (release) await settle();
      } catch (error) {
        if (from) await back(from);
        throw error;
      }
      return;
    }
    case "up": {
      const { up } = await import("./service");
      await up();
      for (let tries = 0; tries < 120; tries++) {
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
      throw new Error(
        "Multibots' runtime didn't start. Its log is in the data folder's logs.",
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

const selfCommand = () => {
  const source = process.argv[1];
  return source?.endsWith(".ts")
    ? [process.execPath, source]
    : [process.execPath];
};

main().catch(fail);
