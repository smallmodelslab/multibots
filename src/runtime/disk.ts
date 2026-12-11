import {
  lstat,
  mkdir,
  open,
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
  // Its bytes from `from` up to `to`, or its end when that comes first.
  readPart: (path: string, from: number, to: number) => Promise<Buffer>;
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
  readPart: async (path, from, to) => {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const part = Buffer.alloc(Math.max(0, Math.min(to, size) - from));
      const { bytesRead } = await file.read(part, 0, part.length, from);
      return part.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  },
  readSealed,
  rename,
  rm,
  rmdir,
  unseal,
  writeFile,
  writeSealed: (path, value) => writeSealed(path, value),
};
