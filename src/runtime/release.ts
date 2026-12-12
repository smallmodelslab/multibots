import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { protocol, type ChannelName } from "@wrkrsh/multibots-runtime";
import {
  command,
  commandTarget,
  downloads,
  executable,
  installFolder,
  product,
  releaseTarget,
  unpackRelease,
  verifyRelease,
  versionsFolder,
} from "@wrkrsh/multibots-runtime/install";

// The runtime's own updates, as docs/self-update.md in the monorepo
// describes. Each release unpacks into versions/<version>/, and the
// `multibots` command on the PATH, which the login service runs, leads to
// the current one. The running runtime installs its channel's newer
// release and moves to it once no bot is running. A release other than the
// last one to come up here is on probation: if it does not come up, `run`
// goes back to that one.

declare const MULTIBOTS_RUNTIME_VERSION: string | undefined;
declare const MULTIBOTS_RUNTIME_RELEASE: boolean | undefined;
// The running release, stamped by the release build; builds from source
// keep 0.0.0 and never update.
export const VERSION =
  typeof MULTIBOTS_RUNTIME_VERSION === "string"
    ? MULTIBOTS_RUNTIME_VERSION
    : "0.0.0";
// A build the release workflow made and signed: it reports to analytics and
// installs only releases that carry our signature.
export const RELEASE =
  typeof MULTIBOTS_RUNTIME_RELEASE === "boolean" && MULTIBOTS_RUNTIME_RELEASE;

const versions = versionsFolder();
// The last release that came up here, which one on probation goes back to.
const healthy = join(installFolder(), "healthy");

// How `serve` ends to move to the release the command leads to, which `run`
// starts in its place.
export const moving = 75;

// X.Y.Z or X.Y.Z-<prerelease>, such as X.Y.Z-nightly.N.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

// Whether release `a` is newer than `b`, so a release follows its own
// nightlies.
export const newer = (a: string | undefined, b: string) => {
  const [x, y] = [SEMVER.exec(a ?? ""), SEMVER.exec(b)];
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++)
    if (x[i] !== y[i]) return Number(x[i]) > Number(y[i]);
  if (!x[4] || !y[4]) return !x[4] && !!y[4];
  const [p, q] = [x[4].split("."), y[4].split(".")];
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const [m, n] = [p[i]!, q[i]!];
    if (m === n) continue;
    // Numbers compare by value, below any word.
    const [numeric, other] = [/^\d+$/.test(m), /^\d+$/.test(n)];
    if (numeric && other) return Number(m) > Number(n);
    return numeric || other ? other : m > n;
  }
  return p.length > q.length;
};

// X.Y.Z follows stable and X.Y.Z-nightly.N nightly.
export const channel: ChannelName =
  SEMVER.exec(VERSION)?.[4]?.split(".")[0] === "nightly" ? "nightly" : "stable";

const real = (path: string) => realpath(path).catch(() => undefined);

// Whether this process runs from its own release under versions/.
export const installed = async () =>
  VERSION !== "0.0.0" &&
  (await real(dirname(process.execPath))) ===
    (await real(join(versions, VERSION)));

// The installed release the command on the PATH leads to.
export const linked = async () => {
  const target = await commandTarget();
  if (!target || basename(target) !== executable) return undefined;
  const version = basename(dirname(target));
  if (!SEMVER.test(version)) return undefined;
  const folder = await real(dirname(dirname(target)));
  return folder !== undefined && folder === (await real(versions))
    ? version
    : undefined;
};

const rejected = (version: string) =>
  existsSync(join(versions, `${version}.rejected`));
const lastUp = async () =>
  (await readFile(healthy, "utf8").catch(() => "")).trim();

// Changes versions/ and the command one at a time: a folder only one
// process makes, left behind only by one that died, after five minutes.
const locked = async <T>(change: () => Promise<T>) => {
  await mkdir(versions, { recursive: true });
  const lock = join(installFolder(), "update.lock");
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const made = await stat(lock).catch(() => null);
      if (made && Date.now() - made.mtimeMs > 5 * 60_000)
        await rm(lock, { force: true, recursive: true });
      await delay(100);
    }
  }
  try {
    return await change();
  } finally {
    await rm(lock, { force: true, recursive: true });
  }
};

const point = async (version: string) => {
  const name = command();
  const release = join(versions, version, executable);
  await mkdir(dirname(name), { recursive: true });
  const staged = join(dirname(name), `.${basename(name)}.new`);
  await rm(staged, { force: true });
  if (process.platform === "win32")
    await writeFile(staged, `@"${release}" %*\r\n`);
  else await symlink(release, staged);
  await rename(staged, name);
};

// Moves an unpacked release into place. Windows refuses for a moment while
// its antivirus reads programs it has not seen, so it is tried for a while.
const inPlace = async (from: string, to: string) => {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (tries >= 30 || !["EACCES", "EBUSY", "EPERM"].includes(code ?? ""))
        throw error;
      await delay(1000);
    }
  }
};

// Installs release `version`, unpacking `archive` unless it is installed
// already, and points the command at it unless that leads to a newer one.
// The release appears in versions/ only once every check has passed, and
// one kept from before is checked again before the command leads to it.
export const install = async (version: string, archive?: string) => {
  if (!SEMVER.test(version))
    throw new Error(`${version} is not a release version.`);
  await locked(async () => {
    const release = join(versions, version);
    if (!existsSync(release)) {
      if (!archive)
        throw new Error(`Multibots' runtime ${version} is not installed.`);
      const partial = join(versions, `.${version}.partial`);
      await rm(partial, { force: true, recursive: true });
      try {
        await unpackRelease(archive, partial, version);
        await verifyRelease(partial, version, RELEASE);
        await inPlace(partial, release);
      } finally {
        await rm(partial, { force: true, recursive: true });
      }
    } else await verifyRelease(release, version, RELEASE);
    // Installed by hand, a release that failed here is taken again.
    await rm(`${release}.rejected`, { force: true });
    if (!newer(await linked(), version)) await point(version);
  });
};

// Installs a downloaded archive, named as published; its version.
export const installArchive = async (path: string) => {
  const [name, prefix, suffix] = [
    basename(path),
    `${product}-`,
    `-${releaseTarget()}.tar.gz`,
  ];
  if (!name.startsWith(prefix) || !name.endsWith(suffix))
    throw new Error(
      `${name} is not named as a release of Multibots' runtime for this computer.`,
    );
  const version = name.slice(prefix.length, -suffix.length);
  await install(version, path);
  return version;
};

// The catalog's release for a channel, this release's unless a GUI asks
// for its own, and whether it is an update: newer than this one and not
// failed here. With `apply`, also installs it. A GUI that needs a newer
// protocol than this release's is refused when there is no newer release.
export const update = async (
  apply: boolean,
  request?: { channel: ChannelName; protocol: number },
) => {
  const from = request?.channel ?? channel;
  const response = await fetch(
    `${downloads()}/${product}/channels/${from}.json`,
    { signal: AbortSignal.timeout(60_000) },
  );
  if (!response.ok)
    throw new Error(`The release catalog answered ${response.status}.`);
  const catalog = (await response.json()) as {
    version: string;
    assets: { name: string; url: string; sha256: string }[];
  };
  if (!SEMVER.test(catalog.version))
    throw new Error(`The release catalog names no version: ${catalog.version}`);
  const latest = catalog.version;
  const available = newer(latest, VERSION) && !rejected(latest);
  if (!available && request && request.protocol > protocol)
    throw new Error(
      `No release of Multibots' runtime on ${from} is newer than ${VERSION}, which is older than this app needs. Try again once one is out.`,
    );
  if (!available || !apply) return { available, latest };
  if (existsSync(join(versions, latest))) {
    await install(latest);
    return { available, latest };
  }
  const name = `${product}-${latest}-${releaseTarget()}.tar.gz`;
  const asset = catalog.assets.find((each) => each.name === name);
  if (!asset) throw new Error(`Multibots' runtime ${latest} has no ${name}.`);
  const folder = await mkdtemp(join(tmpdir(), "multibots-update-"));
  try {
    const archive = join(folder, name);
    const download = await fetch(asset.url, {
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!download.ok)
      throw new Error(`${asset.url} answered ${download.status}.`);
    await writeFile(archive, Buffer.from(await download.arrayBuffer()));
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest("hex") !== asset.sha256)
      throw new Error(`${name} is not the one the catalog names.`);
    await install(latest, archive);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
  return { available, latest };
};

// Keeps the running runtime on its channel's newest release: installs it
// 15 seconds after start and every four hours, and once the command leads
// to a newer release, calls `move` once `movable` says it may.
export const follow = async (
  movable: () => boolean,
  move: (version: string) => void,
) => {
  if (!(await installed())) return;
  for (
    let check = Date.now() + 15_000;
    ;
    await delay(15_000, undefined, { ref: false })
  ) {
    try {
      if (Date.now() >= check) {
        check = Date.now() + 4 * 3_600_000;
        const { latest, available } = await update(true);
        if (available) console.log(`Multibots' runtime installed ${latest}.`);
      }
      const next = await linked();
      if (!next || !newer(next, VERSION) || !movable()) continue;
      return move(next);
    } catch (error) {
      console.error(
        "Multibots' runtime could not update:",
        (error as Error).message,
      );
    }
  }
};

// The release to go back to if this one does not come up: the last one
// that did, if another.
export const fallback = async () => {
  const last = await lastUp();
  return SEMVER.test(last) && last !== VERSION ? last : undefined;
};

// The runtime came up: it is the release to go back to from now on, and
// releases nothing needs go.
export const settle = () =>
  locked(async () => {
    if ((await lastUp()) !== VERSION) {
      await writeFile(`${healthy}.new`, `${VERSION}\n`);
      await rename(`${healthy}.new`, healthy);
    }
    const keep = [VERSION, await linked()];
    // A release still running, as Windows keeps one whose program the login
    // task's `run` started, goes at a later settle.
    for (const entry of await readdir(versions))
      if (!keep.includes(entry) && !entry.endsWith(".rejected"))
        await rm(join(versions, entry), { force: true, recursive: true }).catch(
          () => {},
        );
  });

// This release did not come up on probation: it is rejected and the
// command leads to `from`.
export const back = async (from: string) => {
  await locked(async () => {
    await writeFile(join(versions, `${VERSION}.rejected`), "");
    if ((await linked()) === VERSION && existsSync(join(versions, from)))
      await point(from);
  });
  console.error(
    `Multibots' runtime ${VERSION} did not come up; back on ${from}.`,
  );
};
