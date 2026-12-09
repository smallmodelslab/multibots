import { dlopen, FFIType } from "bun:ffi";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";

// One runtime per data folder: the first to start holds an exclusive lock
// on `runtime.lock` in it for as long as it runs, which the system lets go
// when it ends however it ends; another that starts meanwhile joins it.
// Windows has no lock file: its named pipe takes one owner alone, so
// listening there is the lock (`serve`).

const LOCK_EX = 2;
const LOCK_NB = 4;

let flock: ((fd: number, operation: number) => number) | null = null;

// Whether this process now holds the data folder's lock; false when another
// does. The descriptor stays open, and isn't passed to what the runtime
// starts, such as a bot's shell.
export const lockDataFolder = (home: string) => {
  if (process.platform === "win32") return true;
  flock ??= dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols.flock;
  const fd = openSync(join(home, "runtime.lock"), "a", 0o600);
  if (flock(fd, LOCK_EX | LOCK_NB) === 0) return true;
  closeSync(fd);
  return false;
};
