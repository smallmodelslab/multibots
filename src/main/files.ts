import { BrowserWindow, dialog, protocol, type CustomScheme } from "electron";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { fileType } from "@wrkrsh/multibots-runtime";
import type { Connection } from "@wrkrsh/multibots-runtime/connect";

import { filesScheme } from "../shared/bridge";
import type { LibraryCommands } from "../shared/features/library";

// The files in the bots' folders, as the window shows, opens and saves them:
// from this server's own copy, or in parts from the server writing the bot,
// on a computer with server mode off or for a file too large to be copied
// here.

// A page shows one straight from a URL (`fileUrl` in src/shared/bridge.ts),
// streamed, so a long video starts at once and seeks. No page may read one
// this way, only show it: an HTML file's scripts run apart from the window
// and can't reach another file.
// What its scheme may do, for `protocol.registerSchemesAsPrivileged`.
export const filesPrivileged: CustomScheme = {
  privileges: { secure: true, standard: true, stream: true },
  scheme: filesScheme,
};
const apart =
  "sandbox allow-scripts; default-src 'self' 'unsafe-inline' data: blob: https:; connect-src 'none'; form-action 'none'";

// A file's bytes from `from` up to `to`, or its end.
type Found = {
  size: number;
  // Where it is on this computer, when it is.
  local: string | null;
  stream: (from?: number, to?: number) => Readable;
};

export const botFiles = (
  connected: () => Promise<Connection>,
  // Where copies of files of other computers go for an app to open.
  opened: string,
) => {
  const find = async (botId: string, path: string): Promise<Found> => {
    const runtime = await connected();
    const local = await runtime.call("localPath", botId, path);
    const here = local && (await stat(local).catch(() => null));
    if (here && here.isFile())
      return {
        local,
        size: here.size,
        stream: (from = 0, to = here.size) =>
          to > from
            ? createReadStream(local, { end: to - 1, start: from })
            : Readable.from([]),
      };
    type Read = LibraryCommands["read"];
    const part = async (from: number): Promise<Read["result"]> => {
      const input: Read["input"] = { from, path };
      return (await runtime.call("call", {
        botId,
        feature: "library",
        input,
        name: "read",
        type: "feature",
      })) as Read["result"];
    };
    // A server of before the library gives it whole.
    const first = await part(0).catch(async () => {
      const data = (await runtime.call("call", {
        botId,
        path,
        type: "file.read",
      })) as string;
      return { data, size: Buffer.byteLength(data, "base64") };
    });
    const start = Buffer.from(first.data, "base64");
    const { size } = first;
    return {
      local: null,
      size,
      stream: (from = 0, to = size) =>
        Readable.from(
          (async function* () {
            for (let at = from; at < to;) {
              const chunk =
                at < start.length
                  ? start.subarray(at)
                  : Buffer.from((await part(at)).data, "base64");
              if (!chunk.length) throw new Error("That file was cut short.");
              yield chunk.subarray(0, to - at);
              at += chunk.length;
            }
          })(),
          { objectMode: false },
        ),
    };
  };

  // Keeps a copy of it at `to`.
  const copy = async (file: Found, to: string) => {
    if (file.local) await copyFile(file.local, to);
    else await pipeline(file.stream(), createWriteStream(to));
  };

  const serve = async (request: Request) => {
    const { hostname, pathname } = new URL(request.url);
    const path = decodeURIComponent(pathname.slice(1));
    const file = await find(hostname, path);
    const type = fileType(path);
    const headers: Record<string, string> = {
      "accept-ranges": "bytes",
      "content-security-policy":
        type === "text/html" ? apart : "sandbox; default-src 'none'",
      "content-type": type.startsWith("text/")
        ? `${type}; charset=utf-8`
        : type,
      "x-content-type-options": "nosniff",
    };
    const answer = (from: number, to: number, status: number) =>
      new Response(
        Readable.toWeb(file.stream(from, to)) as unknown as ReadableStream,
        {
          headers: { ...headers, "content-length": String(to - from) },
          status,
        },
      );
    const asked = /^bytes=(\d*)-(\d*)$/.exec(
      request.headers.get("range") ?? "",
    );
    if (!asked || (!asked[1] && !asked[2])) return answer(0, file.size, 200);
    const from = asked[1]
      ? Number(asked[1])
      : Math.max(0, file.size - Number(asked[2]));
    const to =
      asked[1] && asked[2]
        ? Math.min(file.size, Number(asked[2]) + 1)
        : file.size;
    if (from >= to)
      return new Response(null, {
        headers: { "content-range": `bytes */${file.size}` },
        status: 416,
      });
    headers["content-range"] = `bytes ${from}-${to - 1}/${file.size}`;
    return answer(from, to, 206);
  };

  // Where `name` goes in a folder, numbered when it is taken.
  const free = async (folder: string, name: string) => {
    const extension = extname(name);
    const stem = name.slice(0, name.length - extension.length);
    for (let copy = 1; ; copy += 1) {
      const path = join(
        folder,
        copy > 1 ? `${stem} ${copy}${extension}` : name,
      );
      if (!(await stat(path).catch(() => null))) return path;
    }
  };

  return {
    // Answers the window's URLs; once the app is ready.
    serve: () =>
      protocol.handle(filesScheme, (request) =>
        serve(request).catch(() => new Response(null, { status: 404 })),
      ),
    // In memory of its own: what goes to the window is all of the memory a
    // view is on, which small buffers share.
    read: async (botId: string, path: string, most = Infinity) => {
      const { size, stream } = await find(botId, path);
      return new Uint8Array(
        Buffer.concat(await stream(0, Math.min(size, most)).toArray()),
      );
    },
    // Where an app can open it: its copy here, or one in the data folder,
    // which only the user reads, kept until the app starts again.
    toOpen: async (botId: string, path: string) => {
      const file = await find(botId, path);
      if (file.local) return file.local;
      const to = resolve(opened, botId, path);
      if (!to.startsWith(opened + sep))
        throw new Error("That file is outside the bot's folder.");
      await mkdir(dirname(to), { recursive: true });
      await copy(file, to);
      return to;
    },
    // Saves them where the user picks: one under a name of theirs, several
    // in a folder. Settles with whether they picked.
    save: async (botId: string, paths: string[]) => {
      const window = BrowserWindow.getFocusedWindow();
      const [only, ...more] = paths;
      if (only === undefined) return false;
      if (!more.length) {
        const options = { defaultPath: basename(only) };
        const { filePath } = await (window
          ? dialog.showSaveDialog(window, options)
          : dialog.showSaveDialog(options));
        if (!filePath) return false;
        await copy(await find(botId, only), filePath);
        return true;
      }
      const options = {
        buttonLabel: "Save",
        properties: ["openDirectory" as const, "createDirectory" as const],
      };
      const { filePaths } = await (window
        ? dialog.showOpenDialog(window, options)
        : dialog.showOpenDialog(options));
      const [folder] = filePaths;
      if (!folder) return false;
      for (const path of paths)
        await copy(await find(botId, path), await free(folder, basename(path)));
      return true;
    },
  };
};
