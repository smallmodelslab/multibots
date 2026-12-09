import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { Connection, dataFolder, ProtocolMismatch } from "./connect";
import type { ChannelName } from "./protocol";

const run = promisify(execFile);

// The runtime is released as `multibots-runtime` on downloads.wrkrsh.com,
// installed as docs/self-update.md in the monorepo describes: each release
// in a folder of its own under `versions/`, and the command on the PATH a
// link to the current one. `MULTIBOTS_INSTALL` puts both in one folder of
// its own, so a runtime tried out leaves the user's alone.
export const product = "multibots-runtime";
export const target =
  process.platform === "darwin"
    ? "aarch64-apple-darwin"
    : process.platform === "win32"
      ? "x86_64-pc-windows-msvc"
      : "x86_64-unknown-linux-gnu";
export const executable =
  process.platform === "win32" ? "multibots.exe" : "multibots";

export const installFolder = () =>
  process.env.MULTIBOTS_INSTALL ||
  (process.platform === "darwin"
    ? join(homedir(), "Library/Application Support", product)
    : process.platform === "win32"
      ? join(
          process.env.LOCALAPPDATA || join(homedir(), "AppData/Local"),
          product,
        )
      : join(
          process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
          product,
        ));
export const versionsFolder = () => join(installFolder(), "versions");
// The command on the PATH: a link on macOS and Linux, a .cmd on Windows.
export const command = () =>
  process.env.MULTIBOTS_INSTALL || process.platform === "win32"
    ? join(
        installFolder(),
        "bin",
        process.platform === "win32" ? "multibots.cmd" : "multibots",
      )
    : join(homedir(), ".local/bin/multibots");
export const downloads = () =>
  process.env.MULTIBOTS_DOWNLOADS || "https://downloads.wrkrsh.com";

// What getting the runtime going is doing, for a GUI to show.
export type Progress =
  | { step: "connecting" }
  | { step: "downloading"; received: number; total: number }
  | { step: "installing" }
  | { step: "starting" }
  | { step: "updating" };

export type Options = {
  // The GUI, by name, as the runtime logs it.
  client: string;
  // The channel to install from when there is no runtime yet.
  channel: ChannelName;
  // Whether a downloaded runtime must carry our signature: every released
  // GUI; builds from source take what the catalog has.
  verify: boolean;
  onProgress?: (progress: Progress) => void;
  // A runtime to run in place of the installed one, as `bun run dev` runs
  // the source: its command, which `run` starts, never installed or
  // registered to start at login.
  runtime?: string[];
};

// Runs a command of the runtime's; the release on the PATH unless given.
const runtime = (args: string[], use = [command()]) =>
  run(use[0]!, [...use.slice(1), ...args], {
    // A .cmd runs through the shell on Windows.
    shell: process.platform === "win32",
    timeout: 120_000,
    windowsHide: true,
  });

// Connects to the runtime, waiting up to `ms` for one to listen.
const reach = async (home: string, client: string, ms: number) => {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await Connection.open(home, client);
    } catch (error) {
      if (error instanceof ProtocolMismatch || Date.now() > until) throw error;
      await delay(250);
    }
  }
};

// A GUI's runtime: the one running for this data folder, else the
// installed one started, else one installed from the release catalog and
// started, all registered to start at login. A runtime of an older
// protocol is updated first.
export const ensureRuntime = async (options: Options) => {
  const home = dataFolder();
  const progress = options.onProgress ?? (() => {});
  progress({ step: "connecting" });
  const connected = await reach(home, options.client, 0).catch(
    (error: unknown) => error,
  );
  if (connected instanceof Connection) return connected;
  if (connected instanceof ProtocolMismatch) {
    if (!connected.runtimeOlder || options.runtime) throw connected;
    progress({ step: "updating" });
    await runtime(["update"]);
    // The runtime moves to it once nothing depends on it, or at once
    // when asked by a GUI that cannot use it.
    return reach(home, options.client, 10 * 60_000);
  }
  if (options.runtime) {
    progress({ step: "starting" });
    const [file, ...args] = options.runtime;
    spawn(file!, [...args, "run"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    return reach(home, options.client, 60_000);
  }
  if (!existsSync(command()))
    await install(options, progress).catch((error: unknown) => {
      // A fetch that never reached the server says only that it failed.
      if (error instanceof TypeError)
        throw new Error(
          `Multibots couldn't reach ${new URL(downloads()).host} to install its runtime. Check that this computer is online, then try again.`,
        );
      throw error;
    });
  progress({ step: "starting" });
  await runtime(["up"]);
  return reach(home, options.client, 60_000);
};

type Catalog = {
  version: string;
  assets: { name: string; url: string; sha256: string; size: number }[];
};

// Installs the catalog's newest release: checks the archive's checksum
// and, for a released GUI, the signature of the runtime inside, then hands
// the archive to that runtime's `install`, which installs it as an update
// does.
const install = async (
  options: Options,
  progress: (progress: Progress) => void,
) => {
  const response = await fetch(
    `${downloads()}/${product}/channels/${options.channel}.json`,
    {
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!response.ok)
    throw new Error(`The release catalog answered ${response.status}.`);
  const catalog = (await response.json()) as Catalog;
  const name = `${product}-${catalog.version}-${target}.tar.gz`;
  const asset = catalog.assets.find((each) => each.name === name);
  if (!asset)
    throw new Error(
      `Multibots' runtime ${catalog.version} has no release for this computer.`,
    );
  const folder = await mkdtemp(join(tmpdir(), "multibots-runtime-"));
  try {
    const archive = join(folder, name);
    const download = await fetch(asset.url, {
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!download.ok || !download.body)
      throw new Error(`The runtime's download answered ${download.status}.`);
    const chunks: Uint8Array[] = [];
    const hash = createHash("sha256");
    let received = 0;
    for await (const chunk of download.body) {
      chunks.push(chunk);
      hash.update(chunk);
      received += chunk.length;
      progress({ received, step: "downloading", total: asset.size });
    }
    if (hash.digest("hex") !== asset.sha256)
      throw new Error(
        "The runtime's download is not the one released. Try again.",
      );
    await writeFile(archive, Buffer.concat(chunks));
    progress({ step: "installing" });
    const unpacked = join(folder, "release");
    await mkdir(unpacked);
    await run("tar", ["-xzf", archive, "-C", unpacked]);
    const downloaded = join(unpacked, executable);
    if (options.verify) await verifySignature(downloaded);
    await runtime(["install", archive], [downloaded]);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

// Our Developer ID team on macOS, and on Windows the Authenticode signature
// Artifact Signing gives; Linux has only the catalog's checksum.
export const verifySignature = async (file: string) => {
  if (process.platform === "darwin")
    await run("codesign", [
      "--verify",
      "--strict",
      '-R=anchor apple generic and certificate leaf[subject.OU] = "XXNRV4ZNU8"',
      file,
    ]).catch(() => {
      throw new Error(
        "The downloaded runtime does not carry Multibots' signature.",
      );
    });
  else if (process.platform === "win32") {
    const { stdout } = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "(Get-AuthenticodeSignature -LiteralPath $env:MULTIBOTS_SIGNED).Status",
      ],
      { env: { ...process.env, MULTIBOTS_SIGNED: file }, windowsHide: true },
    );
    if (stdout.trim() !== "Valid")
      throw new Error(
        "The downloaded runtime does not carry Multibots' signature.",
      );
  }
};
