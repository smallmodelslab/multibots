import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";

import { readSealed, unseal, writeSealed } from "./seal";

// Where a server keeps its copies of the bots: this computer's disk here, and
// a Durable Object's storage in Multibots Cloud (relay/src/disk.ts). Each
// behaves as Node's does, with only what the bots and their copies use.
export type DiskInfo = {
  size: number;
  mtimeMs: number;
  isFile: () => boolean;
  isDirectory: () => boolean;
};
export type DiskEntry = {
  name: string;
  isFile: () => boolean;
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
};
export type Disk = {
  // One that is not there fails with ENOENT.
  lstat: (path: string) => Promise<DiskInfo>;
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>;
  entries: (path: string) => Promise<DiskEntry[]>;
  readFile: (path: string, options?: { flag: number }) => Promise<Buffer>;
  rename: (from: string, to: string) => Promise<void>;
  rm: (
    path: string,
    options: { force: true; recursive?: true },
  ) => Promise<void>;
  rmdir: (path: string) => Promise<void>;
  // With `wx`, fails with EEXIST where something is.
  writeFile: (
    path: string,
    data: string | Uint8Array,
    options?: { flag: "wx" },
  ) => Promise<void>;
  // Files sealed with this server's key (src/runtime/seal.ts).
  readSealed: <T>(path: string) => Promise<T | null>;
  unseal: <T>(saved: Buffer) => Promise<T>;
  writeSealed: (path: string, value: unknown) => Promise<unknown>;
};

export const localDisk: Disk = {
  entries: (path) => readdir(path, { withFileTypes: true }),
  lstat,
  mkdir,
  readFile: (path, options) => readFile(path, options),
  readSealed,
  rename,
  rm,
  rmdir,
  unseal,
  writeFile,
  writeSealed: (path, value) => writeSealed(path, value),
};
