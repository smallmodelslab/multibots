import { tool } from "ai";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

import { fileType, type Attachment } from "@wrkrsh/multibots-runtime";
import {
  attachedIn,
  partSize,
  resultFormats,
  sendLimits,
  type LibraryCommands,
  type LinkPreview,
  type Result,
} from "../../shared/features/library";
import { defineCard, defineFeature, type FeatureHost } from "../features";
import { tooMuch } from "../route";

// The library and results: the files a bot sends and the user sends it, read
// and written in parts, what a tool gave it shown as a card, the library's
// pins, and what the pages it links to say they are.

// A file in a bot's folder on this server, by its path there.
const fileIn = async (
  host: FeatureHost,
  botId: string,
  path: string,
): Promise<{ at: string; file: Attachment }> => {
  const { folder } = host.bot(botId);
  const at = resolve(folder, path);
  if (!at.startsWith(folder + sep))
    throw new Error(`${path} is outside the bot's folder.`);
  const info = await host.disk.lstat(at).catch(() => null);
  if (!info?.isFile()) throw new Error(`${path} isn't there.`);
  return {
    at,
    file: {
      name: basename(at),
      path: relative(folder, at).split(sep).join("/"),
      size: info.size,
      type: fileType(at),
    },
  };
};

// The files on their way here, by their ids: one whose next part doesn't come
// is let go.
type Arriving = { data: Buffer; got: number; gone: NodeJS.Timeout };
const arriving = new Map<string, Arriving>();
const arrivesWithin = 10 * 60_000;

const tooLarge = (name: string, limit: number) =>
  new Error(`${name} is larger than ${limit / (1024 * 1024)} MB.`);

// What the user pinned, by when they did or took it back, so a server that
// was away brings no pin back.
type Pins = { [id: string]: { at: number; pinned: boolean } };

// A page's title, description and picture, as it gives them to be linked to,
// from its start. A page may be made to be slow to read: what looks for them
// passes over it once.
const linkWithin = 5000;
const pageStart = 512 * 1024;
const entities: { [name: string]: string } = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};
const decoded = (text: string) =>
  text
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, dec, hex, name) => {
      if (name) return entities[(name as string).toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : Number.parseInt(hex as string, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
const linkPreview = (page: string, url: string): LinkPreview => {
  const metas = new Map<string, string>();
  for (const [tag] of page.matchAll(/<meta\s[^<>]*>/gi)) {
    const said = new Map<string, string>();
    for (const [, name, double, single, bare] of tag.matchAll(
      /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
    ))
      said.set(name!.toLowerCase(), double ?? single ?? bare ?? "");
    const name = (said.get("property") ?? said.get("name"))?.toLowerCase();
    const content = decoded(said.get("content") ?? "");
    if (name && content && !metas.has(name)) metas.set(name, content);
  }
  const of = (...names: string[]) =>
    names.map((name) => metas.get(name)).find(Boolean) ?? null;
  const image = of("og:image", "twitter:image");
  const at = image && URL.canParse(image, url) ? new URL(image, url) : null;
  return {
    description: of("og:description", "description", "twitter:description"),
    image: at?.protocol === "https:" ? at.href : null,
    title:
      of("og:title", "twitter:title") ??
      (decoded(/<title[^<>]*>([^<]*)/i.exec(page)?.[1] ?? "") || null),
  };
};

export const library = defineFeature<LibraryCommands>({
  cards: {
    result: defineCard<Result>({
      text: ({ data }) => `${data.title}\n\n${data.text.slice(0, 2000)}`,
    }),
  },
  commands: {
    link: async ({ url }) => {
      if (!/^https:\/\//i.test(url))
        throw new Error("Only secure pages are previewed.");
      const signal = AbortSignal.timeout(linkWithin);
      const response = await fetch(url, {
        headers: { accept: "text/html" },
        signal,
      });
      if (
        !response.ok ||
        !/html/.test(response.headers.get("content-type") ?? "")
      )
        return { description: null, image: null, title: null };
      let page = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body ?? []) {
        page += decoder.decode(chunk as Uint8Array, { stream: true });
        if (page.length > pageStart || /<\/head>/i.test(page)) break;
      }
      return linkPreview(page, response.url || url);
    },
    pin: async ({ id, pinned }, { botId, host }) => {
      await host.bot(botId!).update<Pins>("library.json", {}, (pins) => ({
        ...pins,
        [id]: { at: Math.max(Date.now(), (pins[id]?.at ?? 0) + 1), pinned },
      }));
      return null;
    },
    pins: async (_input, { botId, host }) =>
      Object.entries(await host.bot(botId!).read<Pins>("library.json", {}))
        .filter(([, { pinned }]) => pinned)
        .toSorted(([, a], [, b]) => b.at - a.at)
        .map(([id]) => id),
    read: async ({ from, path }, { botId, host }) => {
      const { at, file } = await fileIn(host, botId!, path);
      const part = await host.disk.readPart(at, from, from + partSize);
      return { data: part.toString("base64"), size: file.size };
    },
    send: async ({ comments, files, replyTo, text }, { botId, host }) => {
      if (files.length > sendLimits.count)
        throw new Error(`A message carries at most ${sendLimits.count} files.`);
      const attachments = await Promise.all(
        files.map(async ({ path, type }) => {
          if (!path.startsWith(attachedIn))
            throw new Error(`${path} wasn't sent.`);
          const { file } = await fileIn(host, botId!, path);
          return { ...file, type: type || file.type };
        }),
      );
      const images = attachments
        .filter(({ type }) => type.startsWith("image/"))
        .reduce((sum, { size }) => sum + size, 0);
      if (images > sendLimits.images)
        throw tooLarge("What the images come to", sendLimits.images);
      return host.receive(botId!, { attachments, comments, replyTo, text });
    },
    upload: async ({ at, data, id, name, size, type }, { botId, host }) => {
      const key = `${botId}/${id}`;
      if (at === 0) {
        const limit = type.startsWith("image/")
          ? sendLimits.image
          : sendLimits.file;
        if (size > host.largest) throw tooMuch(host.name, host.largest);
        if (!(size >= 0 && size <= limit)) throw tooLarge(name, limit);
        clearTimeout(arriving.get(key)?.gone);
        arriving.set(key, {
          data: Buffer.alloc(size),
          gone: setTimeout(() => arriving.delete(key), arrivesWithin),
          got: 0,
        });
      }
      const file = arriving.get(key);
      const part = Buffer.from(data, "base64");
      if (!file || file.got !== at || at + part.length > file.data.length)
        throw new Error(`${name} didn't come whole. Send it again.`);
      part.copy(file.data, at);
      file.got += part.length;
      clearTimeout(file.gone);
      if (file.got < file.data.length) {
        file.gone = setTimeout(() => arriving.delete(key), arrivesWithin);
        return null;
      }
      arriving.delete(key);
      const kept = await host
        .bot(botId!)
        .add(`${attachedIn}${name.split(/[\\/]/).at(-1) || "file"}`, file.data);
      return { ...kept, type: type || kept.type };
    },
  },
  // Each pin as it was last changed.
  merge: (_file, older, newer) => {
    const was = older as Pins;
    const now = newer as Pins;
    const lacks = Object.entries(was).filter(
      ([id, { at }]) => at > (now[id]?.at ?? 0),
    );
    return lacks.length ? { ...now, ...Object.fromEntries(lacks) } : undefined;
  },
  // Files of its folder and results, shown in its own conversation.
  harmless: { send_files: true, show_result: true },
  name: "library",
  anytime: ["link", "pins", "read"],
  prompt: () =>
    "When a file you made is what the user asked for, send it with send_files, then say in your reply what it is. Asked to revise one, change that file and send it again rather than making a copy. A link you hand over goes on a line of its own, where they see it as a card.",
  tools: (run) => ({
    send_files: tool({
      description:
        "Sends the user files from your folder, as cards in your conversation they open, preview and save: documents, spreadsheets, slides, images, videos, audio, code.",
      execute: async ({ paths }) => {
        const files = await Promise.all(
          paths.map(async (path) => {
            const { folder } = run;
            const { file } = await fileIn(
              run.host,
              run.botId,
              isAbsolute(path) ? relative(folder, path) : path,
            );
            return file;
          }),
        );
        // On every server before the message that shows them.
        await run.host.bot(run.botId).scan();
        await run.show(
          files,
          `Sent ${files.map(({ name }) => name).join(", ")}`,
        );
        return "Sent.";
      },
      inputSchema: z.object({
        paths: z
          .array(z.string())
          .min(1)
          .max(sendLimits.count)
          .describe("The files' paths, in your folder."),
      }),
    }),
    show_result: tool({
      description:
        "Shows the user what a tool gave you, as a card that opens it whole: a table, a query's rows, a command's output. For the evidence behind your reply, not the reply itself; send what is longer, or theirs to keep, as a file.",
      execute: async ({ format, text, title }) => {
        await run.card<Result>("result", { format, text, title });
        return "Shown.";
      },
      inputSchema: z.object({
        format: z.enum(resultFormats),
        text: z.string().min(1).max(20_000),
        title: z
          .string()
          .min(1)
          .max(120)
          .describe("What it is, in a few words."),
      }),
    }),
  }),
  quiet: ["link", "pins", "read", "upload"],
});
