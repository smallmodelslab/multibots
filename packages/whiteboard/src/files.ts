import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { filesUsed, type BoardElement, type BoardFile } from "./scene";

// A board's images' files in a folder, for apps that keep boards on disk:
// each `<id>.json`, its type and data URL. The disk is this computer's unless
// another, such as a Durable Object's storage, is given.
export type BoardDisk = {
  lstat: (path: string) => Promise<{ mtimeMs: number }>;
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>;
  entries: (path: string) => Promise<{ name: string }[]>;
  readFile: (path: string) => Promise<Buffer>;
  rename: (from: string, to: string) => Promise<void>;
  rm: (path: string, options: { force: true }) => Promise<void>;
  writeFile: (path: string, data: string) => Promise<void>;
};
const local: BoardDisk = {
  entries: (path) => readdir(path, { withFileTypes: true }),
  lstat,
  mkdir,
  readFile: (path) => readFile(path),
  rename,
  rm,
  writeFile,
};

const pathOf = (dir: string, id: string) => {
  if (!/^[\w-]{1,100}$/.test(id)) throw new Error("That is not an image's id.");
  return join(dir, `${id}.json`);
};

export const boardFileIds = async (dir: string, disk = local) =>
  (await disk.entries(dir).catch(() => []))
    .filter(({ name }) => name.endsWith(".json"))
    .map(({ name }) => name.slice(0, -5));

export const readBoardFile = async (
  dir: string,
  id: string,
  disk = local,
): Promise<BoardFile> => {
  const { mimeType, dataURL } = JSON.parse((await disk.readFile(pathOf(dir, id))).toString()) as {
    mimeType: string;
    dataURL: string;
  };
  return { id, mimeType, url: dataURL };
};

// Written whole and swapped in, so a crash never leaves half of it. An id is
// its image's content, so two writers of one id write the same file.
export const writeBoardFile = async (
  dir: string,
  { id, mimeType, dataURL }: { id: string; mimeType: string; dataURL: string },
  disk = local,
) => {
  const path = pathOf(dir, id);
  const draft = `${path}.${randomUUID()}.tmp`;
  await disk.mkdir(dir, { recursive: true });
  await disk.writeFile(draft, JSON.stringify({ mimeType, dataURL }));
  await disk.rename(draft, path);
};

// A file can arrive before the element showing it, so one no element uses
// is kept this long before it goes.
const keepUnusedMs = 10 * 60_000;

export const pruneBoardFiles = async (
  dir: string,
  elements: readonly BoardElement[],
  disk = local,
) => {
  const used = filesUsed(elements);
  for (const id of await boardFileIds(dir, disk)) {
    if (used.has(id)) continue;
    const path = pathOf(dir, id);
    const info = await disk.lstat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > keepUnusedMs) await disk.rm(path, { force: true });
  }
};
