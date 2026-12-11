import type { Disk, DiskEntry } from "../../src/runtime/disk";
import { magic, openWith, sealWith } from "../../src/runtime/sealed";

// A cloud's copies of the bots in its Durable Object's SQLite, as a disk
// (src/runtime/disk.ts): each file in pieces, as a value there holds at most
// 2 MB. A folder is there while a file in it is, and nothing is in a file.

const piece = 1_900_000;

const failed = (code: string, path: string) =>
  Object.assign(new Error(`${code}: ${path}`), { code });

export const storedDisk = (
  storage: DurableObjectStorage,
  key: Buffer,
): Disk => {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS pieces (path TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, part)) WITHOUT ROWID",
  );

  const stat = (path: string) =>
    sql
      .exec<{ at: number; size: number }>(
        "SELECT at, size FROM files WHERE path = ?",
        path,
      )
      .toArray()[0];
  // The files in a folder, at any depth: those between "folder/" and the
  // first path after every one of them, as "0" comes after "/".
  const under = (path: string) => [`${path}/`, `${path}0`] as const;
  const holds = (path: string) =>
    sql
      .exec(
        "SELECT 1 FROM files WHERE path > ? AND path < ? LIMIT 1",
        ...under(path),
      )
      .toArray().length > 0;
  // Nothing is made where a folder is, or in a file.
  const free = (path: string) => {
    if (holds(path)) throw failed("EISDIR", path);
    inFolders(path);
  };
  const inFolders = (path: string) => {
    for (
      let at = path.lastIndexOf("/");
      at > 0;
      at = path.lastIndexOf("/", at - 1)
    )
      if (stat(path.slice(0, at))) throw failed("ENOTDIR", path);
  };
  const remove = (path: string) => {
    sql.exec("DELETE FROM files WHERE path = ?", path);
    sql.exec("DELETE FROM pieces WHERE path = ?", path);
  };
  const readFile = async (path: string) => {
    if (!stat(path)) throw failed("ENOENT", path);
    return Buffer.concat(
      sql
        .exec<{ data: ArrayBuffer }>(
          "SELECT data FROM pieces WHERE path = ? ORDER BY part",
          path,
        )
        .toArray()
        .map(({ data }) => new Uint8Array(data)),
    );
  };
  const writeFile = async (
    path: string,
    data: string | Uint8Array,
    options?: { flag: "wx" },
  ) => {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    const before = stat(path);
    if (options && (before || holds(path))) throw failed("EEXIST", path);
    free(path);
    storage.transactionSync(() => {
      remove(path);
      // Never the time it had, which a look for changes goes by: time stands
      // still in a Worker while it computes.
      sql.exec(
        "INSERT INTO files (path, size, at) VALUES (?, ?, ?)",
        path,
        bytes.byteLength,
        Math.max(Date.now(), (before?.at ?? 0) + 1),
      );
      for (let part = 0; part * piece < bytes.byteLength; part += 1)
        sql.exec(
          "INSERT INTO pieces (path, part, data) VALUES (?, ?, ?)",
          path,
          part,
          bytes.slice(part * piece, (part + 1) * piece),
        );
    });
  };
  const unseal = async <T>(saved: Buffer) =>
    JSON.parse(
      saved.subarray(0, magic.length).equals(magic)
        ? openWith(key, saved)
        : saved.toString(),
    ) as T;

  return {
    entries: async (path) => {
      const found = new Map<string, boolean>();
      for (const row of sql.exec<{ path: string }>(
        "SELECT path FROM files WHERE path > ? AND path < ?",
        ...under(path),
      )) {
        const [name, ...rest] = row.path.slice(path.length + 1).split("/");
        found.set(name!, rest.length > 0);
      }
      return [...found].map(([name, folder]): DiskEntry => ({
        isDirectory: () => folder,
        isFile: () => !folder,
        isSymbolicLink: () => false,
        name,
      }));
    },
    lstat: async (path) => {
      const file = stat(path);
      if (!file && !holds(path)) throw failed("ENOENT", path);
      return {
        isDirectory: () => !file,
        isFile: () => Boolean(file),
        mtimeMs: file?.at ?? 0,
        size: file?.size ?? 0,
      };
    },
    mkdir: async (path) => {
      if (stat(path)) throw failed("EEXIST", path);
      inFolders(path);
    },
    readFile,
    readPart: async (path, from, to) =>
      (await readFile(path)).subarray(from, to),
    readSealed: async <T>(path: string) =>
      stat(path) ? unseal<T>(await readFile(path)) : null,
    rename: async (from, to) => {
      if (!stat(from)) {
        // A folder takes its files along.
        if (!holds(from)) throw failed("ENOENT", from);
        if (stat(to)) throw failed("ENOTDIR", to);
        if (holds(to)) throw failed("ENOTEMPTY", to);
        inFolders(to);
        storage.transactionSync(() => {
          for (const table of ["files", "pieces"])
            sql.exec(
              `UPDATE ${table} SET path = ? || substr(path, ?) WHERE path > ? AND path < ?`,
              to,
              from.length + 1,
              ...under(from),
            );
        });
        return;
      }
      if (from === to) return;
      free(to);
      storage.transactionSync(() => {
        remove(to);
        for (const table of ["files", "pieces"])
          sql.exec(`UPDATE ${table} SET path = ? WHERE path = ?`, to, from);
      });
    },
    rm: async (path, { recursive }) => {
      storage.transactionSync(() => {
        remove(path);
        if (recursive)
          for (const table of ["files", "pieces"])
            sql.exec(
              `DELETE FROM ${table} WHERE path > ? AND path < ?`,
              ...under(path),
            );
      });
    },
    rmdir: async (path) => {
      if (stat(path)) throw failed("ENOTDIR", path);
      if (holds(path)) throw failed("ENOTEMPTY", path);
    },
    unseal,
    writeFile,
    writeSealed: (path, value) =>
      writeFile(path, sealWith(key, JSON.stringify(value))),
  };
};
