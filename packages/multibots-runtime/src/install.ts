import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";

import { Connection, dataFolder, ProtocolMismatch } from "./connect";
import { protocol, type ChannelName } from "./protocol";

const run = promisify(execFile);

// The runtime is released as `multibots-runtime` on downloads.wrkrsh.com,
// installed as docs/self-update.md in the monorepo describes: each release
// in a folder of its own under `versions/`, and the command on the PATH a
// link to the current one. `MULTIBOTS_INSTALL` puts both in one folder of
// its own, so a runtime tried out leaves the user's alone.
export const product = "multibots-runtime";
// The release this computer runs: macOS on Apple silicon or Intel, Windows
// (x64, which Windows on Arm runs too) and x86-64 Linux; none for others,
// such as Arm Linux, which `releaseTarget` says plainly.
export const target =
  process.platform === "darwin"
    ? process.arch === "arm64"
      ? "aarch64-apple-darwin"
      : "x86_64-apple-darwin"
    : process.platform === "win32"
      ? "x86_64-pc-windows-msvc"
      : process.platform === "linux" && process.arch === "x64"
        ? "x86_64-unknown-linux-gnu"
        : null;
export const releaseTarget = () => {
  if (target) return target;
  const system =
    process.platform === "linux"
      ? `Linux on ${process.arch}`
      : `${process.platform} on ${process.arch}`;
  throw new Error(`Multibots' runtime has no release for ${system} yet.`);
};
export const executable =
  process.platform === "win32" ? "multibots.exe" : "multibots";
// The app beside it on a Mac, which macOS lets read the user's Messages and
// send from them.
export const messagesApp = "Multibots Messages.app";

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

// The executable the command leads to, run directly rather than through a
// shell, so no path needs quoting: the link's target, or the one the .cmd
// names on Windows.
export const commandTarget = async () => {
  const found =
    process.platform === "win32"
      ? /^@"([^"]+)"/.exec(
          await readFile(command(), "utf8").catch(() => ""),
        )?.[1]
      : await readlink(command()).catch(() => undefined);
  return found && existsSync(found) ? found : undefined;
};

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
  // The channel to install from when there is no runtime yet, and to update
  // one from that is older than the GUI needs.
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

// Runs a command of the installed runtime's, or of `file`; what fails
// throws with what the command said.
const runtime = async (args: string[], file?: string) => {
  const found = file ?? (await commandTarget());
  if (!found) throw new Error("Multibots' runtime isn't installed.");
  return run(found, args, { timeout: 120_000, windowsHide: true }).catch(
    (error: Error & { stderr?: string }) => {
      throw new Error(error.stderr?.trim() || error.message);
    },
  );
};

// Why the runtime of a data folder failed to start last, as it said, until
// one starts: a GUI shows that, not only that nothing answers.
const failedFile = (home: string) => join(home, "runtime-failed.json");
export const startFailed = async (home: string, error: unknown) => {
  await mkdir(home, { recursive: true });
  await writeFile(
    failedFile(home),
    JSON.stringify({
      at: Date.now(),
      reason: error instanceof Error ? error.message : String(error),
    }),
  );
};
export const startedOk = (home: string) =>
  rm(failedFile(home), { force: true });
// The reason, once the runtime has failed since `since`, or 10 seconds
// after it, by which a runtime that failed before has had time to start.
export const failedSince = async (home: string, since: number) => {
  const failed = (await readFile(failedFile(home), "utf8")
    .then((text) => JSON.parse(text) as { at: number; reason: string })
    .catch(() => null)) as { at: number; reason: string } | null;
  return failed && (failed.at >= since || Date.now() - since > 10_000)
    ? failed.reason
    : null;
};

// Connects to the runtime, waiting up to `ms` for one of this GUI's
// protocol to listen: a runtime of an older one may still be at work, as
// it hands over to the release it updates to. A runtime that fails to
// start says why.
const reach = async (home: string, client: string, ms: number) => {
  const since = Date.now();
  for (;;) {
    try {
      return await Connection.open(home, client);
    } catch (error) {
      if (error instanceof ProtocolMismatch) error.connection?.close();
      const older = error instanceof ProtocolMismatch && error.runtimeOlder;
      if (error instanceof ProtocolMismatch && !older) throw error;
      const failed = await failedSince(home, since);
      if (failed) throw new Error(`Multibots' runtime didn't start: ${failed}`);
      if (Date.now() > since + ms) throw error;
      await delay(250);
    }
  }
};

// A GUI's runtime: the one running for this data folder, else the
// installed one started, else one installed from the release catalog and
// started, all registered to start at login. A runtime of an older
// protocol is updated first, from the GUI's channel.
export const ensureRuntime = async (options: Options) => {
  const home = dataFolder();
  const progress = options.onProgress ?? (() => {});
  progress({ step: "connecting" });
  const connected = await Connection.open(home, options.client).catch(
    (error: unknown) => error,
  );
  if (connected instanceof Connection) return connected;
  if (connected instanceof ProtocolMismatch) {
    if (!connected.connection || options.runtime) {
      connected.connection?.close();
      throw connected;
    }
    progress({ step: "updating" });
    try {
      await connected.connection.call("update", {
        channel: options.channel,
        protocol,
      });
    } finally {
      connected.connection.close();
    }
    // The runtime moves to it at once, as a GUI that cannot use it asked.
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
  if (!(await commandTarget()))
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

// Installs the catalog's newest release: checks the archive's checksum,
// unpacks and verifies it as an update is (`unpackRelease`,
// `verifyRelease`), then hands the archive to that runtime's `install`,
// which installs it as an update does.
const install = async (
  options: Options,
  progress: (progress: Progress) => void,
) => {
  const want = releaseTarget();
  const response = await fetch(
    `${downloads()}/${product}/channels/${options.channel}.json`,
    {
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!response.ok)
    throw new Error(`The release catalog answered ${response.status}.`);
  const catalog = (await response.json()) as Catalog;
  const name = `${product}-${catalog.version}-${want}.tar.gz`;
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
    await unpackRelease(archive, unpacked, catalog.version);
    await verifyRelease(unpacked, catalog.version, options.verify);
    await runtime(["install", archive], join(unpacked, executable));
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

// Unpacks a release archive into `dir`, which it makes, once every entry
// has been read and checked: plain files and folders only, each inside
// `dir`. Anything else, such as a link, refuses the whole archive before a
// file is written.
export const unpackRelease = async (
  archive: string,
  dir: string,
  version: string,
) => {
  const refuse = (why: string) =>
    new Error(`Multibots' runtime ${version} can't be installed: ${why}`);
  const tar = gunzipSync(await readFile(archive));
  const entries: {
    path: string;
    folder: boolean;
    mode: number;
    data: Buffer;
  }[] = [];
  const field = (block: Buffer, at: number, length: number) =>
    block
      .subarray(at, at + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  const octal = (block: Buffer, at: number, length: number) =>
    parseInt(field(block, at, length).trim() || "0", 8);
  // A pax or GNU header names the entry after it.
  let named: string | null = null;
  for (let at = 0; at + 512 <= tar.length;) {
    const block = tar.subarray(at, at + 512);
    if (block.every((byte) => byte === 0)) break;
    const size = octal(block, 124, 12);
    const type = String.fromCharCode(block[156]!);
    const data = tar.subarray(at + 512, at + 512 + size);
    if (data.length !== size) throw refuse("the archive is cut short.");
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x" || type === "g") {
      // Records of `<length> <key>=<value>\n`; only a path matters.
      if (type === "x")
        for (const record of data.toString("utf8").split("\n")) {
          const match = /^\d+ path=(.*)$/s.exec(record);
          if (match) named = match[1]!;
        }
      continue;
    }
    if (type === "L") {
      named = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    const prefix = field(block, 345, 155);
    const raw =
      named ??
      (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
    named = null;
    if (type !== "0" && type !== "\0" && type !== "5")
      throw refuse(`${raw} is not a file or a folder.`);
    if (
      raw.includes("\\") ||
      posix.isAbsolute(raw) ||
      raw.split("/").includes("..")
    )
      throw refuse(`${raw} is outside the release.`);
    const path = posix.normalize(raw.replace(/^(\.\/)+/, ""));
    if (path === "." || path === "./") continue;
    entries.push({
      data,
      folder: type === "5",
      mode: octal(block, 100, 8),
      path: path.replace(/\/$/, ""),
    });
  }
  await mkdir(dir, { recursive: true });
  for (const entry of entries) {
    const to = join(dir, ...entry.path.split("/"));
    if (entry.folder) {
      await mkdir(to, { recursive: true });
      continue;
    }
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, entry.data, { flag: "wx" });
    if (process.platform !== "win32") await chmod(to, entry.mode & 0o755);
  }
};

// Checks a release unpacked in `dir` before it is used, whether it was just
// unpacked or kept from before: only plain files and folders, the runtime,
// a Mac's Multibots Messages and the Multidesktop client carrying our
// signatures when `signed`, the client whole, and running here as
// `version`. Releases of before either have none.
export const verifyRelease = async (
  dir: string,
  version: string,
  signed: boolean,
) => {
  for (const name of await readdir(dir, { recursive: true })) {
    const found = await lstat(join(dir, name));
    if (!found.isDirectory() && !(found.isFile() && found.nlink === 1))
      throw new Error(
        `Multibots' runtime ${version} holds ${name}, which is not a file.`,
      );
  }
  const file = join(dir, executable);
  if (signed) {
    await verifySignature(file);
    const messages = join(dir, messagesApp);
    if (process.platform === "darwin" && existsSync(messages))
      await verifyMessagesApp(messages);
  }
  const client = join(dir, "multidesktop");
  if (existsSync(client)) await verifyClient(client, signed);
  const reported = await run(file, ["--version"], {
    timeout: 60_000,
    windowsHide: true,
  }).then(
    ({ stdout }) => stdout.trim(),
    (error: Error) => error.message,
  );
  if (reported !== `multibots ${version}`)
    throw new Error(
      `Multibots' runtime ${version} cannot run here: ${reported}`,
    );
};

// That the Multidesktop client a release carries, through which bots use the
// screen, is whole, and when `signed`, ours: its programs, its bridge and
// the libraries they load. The runtime checks it again before it runs it,
// as a runtime of before the client came with it installed this release
// without looking.
export const verifyClient = async (dir: string, signed: boolean) => {
  const exe = process.platform === "win32" ? ".exe" : "";
  for (const name of [
    `multidesktop${exe}`,
    `m11${exe}`,
    process.platform === "darwin"
      ? "multidesktop-bridge.app"
      : `multidesktop-bridge${exe}`,
  ])
    if (!existsSync(join(dir, name)))
      throw new Error(`The Multidesktop client has no ${name}.`);
  if (!signed || process.platform === "linux") return;
  const names = await readdir(dir);
  const code =
    process.platform === "darwin"
      ? [
          ...names.filter(
            (name) =>
              name === "multidesktop" ||
              name === "m11" ||
              name.endsWith(".app"),
          ),
          ...(await readdir(join(dir, "lib"))).map((name) => join("lib", name)),
        ]
      : names.filter((name) => /\.(exe|dll)$/.test(name));
  await Promise.all(code.map((name) => verifySignature(join(dir, name))));
};

// That an app is Multibots Messages, whole, as our Developer ID signed it.
export const verifyMessagesApp = async (app: string) => {
  await run("codesign", [
    "--verify",
    "--strict",
    '-R=anchor apple generic and identifier "com.multibots.messages" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "XXNRV4ZNU8"',
    app,
  ]).catch(() => {
    throw new Error("Multibots Messages does not carry Multibots' signature.");
  });
};

// Our Developer ID team on macOS; on Windows a valid, timestamped
// Authenticode signature by the publisher that signed this program, the
// Multibots app or the runtime, as electron-updater checks the app's own.
// Linux has only the catalog's checksum.
export const verifySignature = async (file: string) => {
  const unsigned = new Error(
    "The downloaded runtime does not carry Multibots' signature.",
  );
  if (process.platform === "darwin")
    await run(
      "codesign",
      [
        "--verify",
        "--strict",
        '-R=anchor apple generic and certificate leaf[subject.OU] = "XXNRV4ZNU8"',
        file,
      ],
      { timeout: 120_000 },
    ).catch(() => {
      throw unsigned;
    });
  else if (process.platform === "win32") {
    const { stdout } = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$name = { param($s) $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }",
          "$theirs = Get-AuthenticodeSignature -LiteralPath $env:MULTIBOTS_SIGNED",
          "$ours = Get-AuthenticodeSignature -LiteralPath $env:MULTIBOTS_SIGNER",
          "if ($theirs.Status -eq 'Valid' -and $ours.Status -eq 'Valid' -and $theirs.TimeStamperCertificate -and [string]::Equals((& $name $theirs), (& $name $ours), [StringComparison]::Ordinal)) { 'ours' }",
        ].join("; "),
      ],
      {
        env: {
          ...process.env,
          MULTIBOTS_SIGNED: file,
          MULTIBOTS_SIGNER: process.execPath,
        },
        timeout: 120_000,
        windowsHide: true,
      },
    ).catch(() => ({ stdout: "" }));
    if (stdout.trim() !== "ours") throw unsigned;
  }
};
