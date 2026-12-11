import { Sandbox } from "e2b";

import type { Disk } from "../../src/runtime/disk";
import { clipped, withoutSecrets, type Shell } from "../../src/runtime/tools";
import type { Env } from "./env";

// A cloud's shell: a Linux machine at E2B that is this cloud's alone, or in a
// team bot (./team.ts) each chat's, so nothing of one is in reach of another,
// made when its first command runs, paused once nothing has for a while, and kept
// then as it was. The bots' folders are in the cloud's own storage
// (./disk.ts), so before a command the bot's is brought up to date there, and
// after it what the command changed comes back. Packages a command installs
// stay there, and so does a file too large for the cloud.

const idleMs = 5 * 60_000;
const user = "user";
const batchBytes = 12 * 1024 * 1024;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// The files in turn, a few at a time, each few small enough to hold in memory.
const batches = <T>(files: T[], sizeOf: (file: T) => number) => {
  const made: T[][] = [];
  let room = 0;
  for (const file of files) {
    const size = sizeOf(file);
    if (!made.length || size > room || made.at(-1)!.length === 500) {
      made.push([]);
      room = batchBytes;
    }
    made.at(-1)!.push(file);
    room -= size;
  }
  return made;
};

// A file as both sides last agreed on it: its size and time in the cloud's
// storage, and what the machine said of it.
type Agreed = { path: string; size: number; at: number; seen: string };

// Where the id of a machine is kept: of the one for every folder, or of a
// folder's own.
export const sandboxes = "sandbox";
const ownKey = (folder: string) => `${sandboxes} ${folder}`;

export const endSandbox = async (
  ctx: DurableObjectState,
  env: Env,
  folder?: string,
) => {
  const key = folder === undefined ? sandboxes : ownKey(folder);
  const id = await ctx.storage.get<string>(key);
  if (id) await Sandbox.kill(id, { apiKey: env.E2B_API_KEY });
  await ctx.storage.delete(key);
  if (folder !== undefined)
    ctx.storage.sql.exec("DELETE FROM agreed WHERE folder = ?", folder);
};

// The folders with a machine of their own.
export const ownSandboxes = async (ctx: DurableObjectState) =>
  [...(await ctx.storage.list({ prefix: ownKey("") })).keys()].map((key) =>
    key.slice(ownKey("").length),
  );

export const sandboxShell = (
  ctx: DurableObjectState,
  env: Env,
  disk: Disk,
  largest: number,
  // Whether a folder's bot is still there. A command may outlast it: nothing
  // it changed is brought back then, and no machine is kept for it.
  kept: (folder: string) => boolean,
  // Whether each folder has a machine of its own.
  apart = false,
): Shell => {
  const { sql } = ctx.storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS agreed (folder TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL, seen TEXT NOT NULL, PRIMARY KEY (folder, path)) WITHOUT ROWID",
  );
  const stay = (folder: string) => {
    if (!kept(folder)) throw new Error("That bot was deleted.");
  };
  const agree = (folder: string, { at, path, seen, size }: Agreed) => {
    stay(folder);
    sql.exec(
      "INSERT OR REPLACE INTO agreed (folder, path, size, at, seen) VALUES (?, ?, ?, ?, ?)",
      folder,
      path,
      size,
      at,
      seen,
    );
  };
  const forget = (folder: string, path: string) =>
    sql.exec("DELETE FROM agreed WHERE folder = ? AND path = ?", folder, path);
  const agreed = (folder: string) =>
    new Map(
      sql
        .exec<Agreed>(
          "SELECT path, size, at, seen FROM agreed WHERE folder = ?",
          folder,
        )
        .toArray()
        .map((file) => [file.path, file]),
    );

  // A folder's machine, awake, and for at least this long after: one command
  // finds or makes one at a time, so those that share it share one.
  const waking = new Map<string, Promise<unknown>>();
  const machine = (folder: string, timeoutMs: number) => {
    const key = apart ? ownKey(folder) : sandboxes;
    const turn = () => wake(folder, key, timeoutMs);
    const awake = (waking.get(key) ?? Promise.resolve()).then(turn, turn);
    waking.set(key, awake);
    return awake;
  };
  const wake = async (folder: string, key: string, timeoutMs: number) => {
    const apiKey = env.E2B_API_KEY;
    if (!apiKey) throw new Error("Multibots Cloud has no shell yet.");
    const id = await ctx.storage.get<string>(key);
    if (id)
      try {
        return await Sandbox.connect(id, { apiKey, timeoutMs });
      } catch (error) {
        if ((error as Error).name !== "SandboxNotFoundError") throw error;
        // Gone, with what was installed there.
      }
    stay(folder);
    if (apart) sql.exec("DELETE FROM agreed WHERE folder = ?", folder);
    else sql.exec("DELETE FROM agreed");
    const made = await Sandbox.create({
      apiKey,
      lifecycle: { onTimeout: "pause" },
      timeoutMs,
    });
    if (apart && !kept(folder)) {
      await made.kill();
      stay(folder);
    }
    await ctx.storage.put(key, made.sandboxId);
    return made;
  };

  // The files in the cloud's copy of a folder, by their paths in it.
  const here = async (folder: string) => {
    const files = new Map<string, { size: number; at: number }>();
    const walk = async (under: string) => {
      for (const entry of await disk.entries(`${folder}${under}`)) {
        const path = `${under}/${entry.name}`;
        if (entry.isDirectory()) await walk(path);
        else {
          const { mtimeMs, size } = await disk.lstat(`${folder}${path}`);
          files.set(path.slice(1), { at: mtimeMs, size });
        }
      }
    };
    await walk("");
    return files;
  };

  // The machine's, each with its size and when it changed.
  const there = async (box: Sandbox, folder: string) => {
    const { stdout } = await box.commands.run(
      `find ${quote(folder)} -name node_modules -prune -o -type f -printf '%s %C@ %P\\0'`,
      { user },
    );
    return new Map(
      stdout.split("\0").flatMap((line) => {
        const [size, changed] = line.split(" ", 2);
        if (!size || !changed) return [];
        return [
          [
            line.slice(size.length + changed.length + 2),
            { seen: `${size} ${changed}`, size: Number(size) },
          ] as const,
        ];
      }),
    );
  };

  // Brings the machine's folder up to date with the cloud's.
  const push = async (box: Sandbox, folder: string) => {
    const before = agreed(folder);
    const files = await here(folder);
    const changed = [...files].filter(([path, { at, size }]) => {
      const known = before.get(path);
      return !known || known.at !== at || known.size !== size;
    });
    const removed = [...before.keys()].filter((path) => !files.has(path));
    const folders = removed.flatMap((path) =>
      path.includes("/") ? [path.slice(0, path.lastIndexOf("/"))] : [],
    );
    await box.commands.run(
      [
        `mkdir -p ${quote(folder)}`,
        ...(removed.length
          ? [`cd ${quote(folder)} && rm -f -- ${removed.map(quote).join(" ")}`]
          : []),
        // A folder left empty goes, as a file may take its place.
        ...(folders.length
          ? [
              `{ rmdir -p --ignore-fail-on-non-empty -- ${[...new Set(folders)].map(quote).join(" ")} 2>/dev/null || true; }`,
            ]
          : []),
      ].join(" && "),
      { user },
    );
    for (const path of removed) forget(folder, path);
    for (const batch of batches(changed, ([, { size }]) => size))
      await box.files.write(
        await Promise.all(
          batch.map(async ([path]) => ({
            data: new Blob([
              new Uint8Array(await disk.readFile(`${folder}/${path}`)),
            ]),
            path: `${folder}/${path}`,
          })),
        ),
        { user },
      );
    if (!changed.length) return;
    const now = await there(box, folder);
    for (const [path, { at, size }] of changed)
      agree(folder, { at, path, seen: now.get(path)?.seen ?? "", size });
  };

  // Takes what changed on the machine since. What a command may have left
  // running changed on the way comes after the next command.
  const pull = async (box: Sandbox, folder: string) => {
    const before = agreed(folder);
    const now = await there(box, folder);
    // Removals first, so a file or folder that took another's place finds it
    // gone.
    for (const path of before.keys())
      if (!now.has(path)) {
        stay(folder);
        await disk.rm(`${folder}/${path}`, { force: true });
        forget(folder, path);
      }
    const changed = [...now].filter(
      ([path, { seen, size }]) =>
        before.get(path)?.seen !== seen && size <= largest,
    );
    for (const batch of batches(changed, ([, { size }]) => size)) {
      // One after another in one file, as each read is a request.
      const list = `/tmp/multibots-${crypto.randomUUID()}`;
      await box.files.write(
        list,
        batch.map(([path]) => `${folder}/${path}\0`).join(""),
        { user },
      );
      await box.commands.run(`xargs -0 cat -- < ${list} > ${list}.all`, {
        user,
      });
      const all = await box.files.read(`${list}.all`, {
        format: "bytes",
        user,
      });
      await box.commands.run(`rm ${list} ${list}.all`, { user });
      if (all.byteLength !== batch.reduce((sum, [, { size }]) => sum + size, 0))
        continue;
      let from = 0;
      for (const [path, { seen, size }] of batch) {
        const file = `${folder}/${path}`;
        stay(folder);
        await disk.writeFile(file, all.subarray(from, (from += size)));
        const { mtimeMs } = await disk.lstat(file);
        agree(folder, { at: mtimeMs, path, seen, size });
      }
    }
  };

  // One folder's files cross one way at a time, though commands may run
  // side by side.
  const crossing = new Map<string, Promise<unknown>>();
  const cross = <T>(folder: string, work: () => Promise<T>) => {
    const done = (crossing.get(folder) ?? Promise.resolve()).then(work, work);
    crossing.set(folder, done);
    return done;
  };

  return {
    name: "bash",
    run: async (command, { folder, secrets = {}, signal, timeoutSeconds }) => {
      const box = await machine(folder, timeoutSeconds * 1000 + idleMs);
      await cross(folder, () => push(box, folder));
      signal?.throwIfAborted();
      const output = clipped();
      const [out, err] = [0, 1].map(() => withoutSecrets(secrets, output.add));
      let stopped: string | null = null;
      // In a process group of its own, so stopping it ends what it started.
      const own = `exec setsid bash -lc ${quote(command)}`;
      const running = await box.commands.run(own, {
        background: true,
        cwd: folder,
        envs: secrets,
        onStderr: err!.add,
        onStdout: out!.add,
        timeoutMs: 0,
        user,
      });
      const stop = (why: string) => {
        stopped ??= why;
        const group = `-- -${running.pid}`;
        void box.commands
          .run(`kill -TERM ${group}; sleep 2; kill -KILL ${group}`, { user })
          // It ended by itself, or on being asked.
          .catch(() => {});
      };
      const timer = setTimeout(() => stop("timed out"), timeoutSeconds * 1000);
      const abort = () => stop("stopped");
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      let exitCode: number | null;
      try {
        ({ exitCode } = await running.wait());
      } catch (error) {
        if (typeof (error as { exitCode?: unknown }).exitCode === "number")
          ({ exitCode } = error as { exitCode: number });
        else if (stopped) exitCode = null;
        else throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
      out!.end();
      err!.end();
      await cross(folder, () => pull(box, folder));
      return {
        exitCode: stopped ? null : exitCode,
        output: output.end(stopped),
      };
    },
  };
};
