import { tool, type ToolSet } from "ai";
import { createHash, randomUUID } from "node:crypto";
import {
  basename,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  sep,
} from "node:path";
import { z } from "zod";

import { uploadLimits } from "@wrkrsh/multibots-runtime";
import type {
  CopyDraft,
  DraftCard,
  DraftEdit,
  DraftFile,
  DraftsCommands,
} from "../../shared/features/drafts";
import {
  defineCard,
  defineFeature,
  type FeatureHost,
  type Outgoing,
  type Run,
  type Sent,
} from "../features";
import { MaybeSent } from "../plugins";
import { draftingByApp, sendByApp } from "./appMessages";

// The messages bots write to someone for the user (`run.send`): each waits in
// the bot's conversation as a card the user changes, sends or discards. Once
// they turn drafts off for a bot, on a card, what they ask it to send goes
// out at once, and what it writes unasked, as in a routine, still waits.

// What a bot keeps: whether drafts are off, and the drafts being sent or
// sent, the last of them, so that none goes out twice.
type Mark = "replaced" | "sending" | "sent";
type Kept = { off?: boolean; sends?: { [cardId: string]: Mark } };
const file = "drafts.json";

// Marks a draft once, for whoever comes first, and settles with the mark it
// had if one did: so one being sent is not replaced, nor the other way round.
const claim = async (
  host: FeatureHost,
  botId: string,
  id: string,
  as: Mark,
) => {
  let was: Mark | undefined;
  await host.bot(botId).update<Kept>(file, {}, (kept) => {
    was = kept.sends?.[id];
    return was ? kept : marked(kept, id, as);
  });
  return was;
};
const marked = (
  { sends = {}, ...rest }: Kept,
  id: string,
  as: Mark | null,
): Kept => {
  const { [id]: _, ...others } = sends;
  return {
    ...rest,
    sends: Object.fromEntries([
      ...Object.entries(others).slice(-20),
      ...(as ? [[id, as] as const] : []),
    ]),
  };
};

const isOff = async (host: FeatureHost, botId: string) =>
  Boolean((await host.bot(botId).read<Kept>(file, {})).off);
const direct = async (run: Run) =>
  run.asked() !== null && (await isOff(run.host, run.botId));

// The types of the files people send; the others go as bytes.
const types: { [extension: string]: string } = {
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  gif: "image/gif",
  html: "text/html",
  ics: "text/calendar",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  m4a: "audio/mp4",
  md: "text/markdown",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  pdf: "application/pdf",
  png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  svg: "image/svg+xml",
  txt: "text/plain",
  wav: "audio/wav",
  webp: "image/webp",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};
const typeOf = (name: string) =>
  types[extname(name).slice(1).toLowerCase()] ?? "application/octet-stream";

const hashOf = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
const read = (host: FeatureHost, botId: string, path: string) =>
  host.disk
    .readFile(join(host.bot(botId).folder, path))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });

// The files a bot names, in its folder, as they are now.
const filesOf = async (run: Run, paths: string[]) => {
  const { botId, folder, host } = run;
  if (paths.length > uploadLimits.count)
    throw new Error(`A message carries at most ${uploadLimits.count} files.`);
  const found: { data: Buffer; file: DraftFile }[] = [];
  for (const given of paths) {
    // With the same path on every server.
    const path = normalize(isAbsolute(given) ? relative(folder, given) : given)
      .split(sep)
      .join("/");
    if (path.startsWith("..") || isAbsolute(path))
      throw new Error(`${given} isn't in your folder. Copy it there first.`);
    const data = await read(host, botId, path);
    if (!data) throw new Error(`There is no ${given} in your folder.`);
    if (data.length > uploadLimits.bytes)
      throw new Error(
        `${given} is larger than ${uploadLimits.bytes / (1024 * 1024)} MB.`,
      );
    found.push({
      data,
      file: {
        hash: hashOf(data),
        name: basename(path),
        path,
        size: data.length,
      },
    });
  }
  return found;
};

// A draft the bot writes again: the one before goes, if it still waits.
const replace = async (host: FeatureHost, botId: string, id: string) => {
  const was = await claim(host, botId, id, "replaced");
  if (was === "sending" || was === "sent")
    throw new Error(
      `Nothing was written: the draft it was to replace ${was === "sent" ? "was already sent" : "is being sent, or may have been"}. Tell the user, and write it without replaces_draft if they still want it.`,
    );
  // One that is gone, or that the user discarded, is in no one's way.
  await host.cards
    .change<DraftCard>(botId, id, ({ data, state }) =>
      state === "waiting"
        ? { data: { ...data, outcome: "replaced" }, state: "done" }
        : {},
    )
    .catch(() => {});
};

const drafts = async (message: Outgoing, run: Run) => {
  const { files = [], replaces, waits, ...written } = message;
  const { botId, host } = run;
  const found = await filesOf(run, files);
  if (replaces) await replace(host, botId, replaces);
  // One the user would be asked about waits for them too.
  if (
    !waits &&
    (await direct(run)) &&
    (await run.allows("send_message", { ...written, files }))
  ) {
    const sent = await host
      .send(botId, {
        ...written,
        files: found.map(({ data, file: { name } }) => ({
          data,
          name,
          type: typeOf(name),
        })),
        id: randomUUID(),
      })
      .catch((error: unknown) => {
        throw error instanceof MaybeSent
          ? new Error(maybe(written.app))
          : error;
      });
    return sent ?? "Sent.";
  }
  const card = await run.card<DraftCard>("outgoing", {
    ...written,
    files: found.map(({ file }) => file),
    from: { id: host.id, name: host.name },
  });
  return {
    draft: card.id,
    status: `Not sent. It waits in this conversation as a draft, for the user to review, change, and send or discard there; you are told what came of it when you next run.`,
  };
};

// What the user made of a draft, but for what can't be changed.
const edited = (card: DraftCard, input: unknown) => {
  const { edited: was, error: _, ...data } = card;
  const edit = input as Partial<DraftEdit> | undefined;
  const free = (part: "bcc" | "body" | "cc" | "files" | "subject" | "to") =>
    edit?.[part] !== undefined && !data.fixed?.includes(part);
  const next: DraftCard = {
    ...data,
    ...(free("to") ? { to: edit!.to } : {}),
    ...(free("cc") ? { cc: edit!.cc } : {}),
    ...(free("bcc") ? { bcc: edit!.bcc } : {}),
    ...(free("subject") ? { subject: edit!.subject } : {}),
    ...(free("body") ? { body: edit!.body } : {}),
    ...(free("files")
      ? { files: data.files.filter(({ path }) => edit!.files!.includes(path)) }
      : {}),
  };
  const said = ({
    bcc = [],
    body,
    cc = [],
    files,
    subject = "",
    to,
  }: DraftCard) =>
    JSON.stringify([to, cc, bcc, subject, body, files.map(({ path }) => path)]);
  return was || said(next) !== said(data) ? { ...next, edited: true } : next;
};

// Its files as they are now, marked where they are no longer what the user
// was shown.
const look = async (host: FeatureHost, botId: string, files: DraftFile[]) => {
  const found = await Promise.all(
    files.map(async (file) => {
      const { changed: _, ...was } = file;
      const data = await read(host, botId, was.path);
      if (!data) return { file: { ...was, changed: "gone" as const } };
      const hash = hashOf(data);
      return hash === was.hash
        ? { data, file: was }
        : {
            file: {
              ...was,
              changed: "changed" as const,
              hash,
              size: data.length,
            },
          };
    }),
  );
  return {
    changed: found.some(
      ({ file: { changed } }: { file: DraftFile }) => changed,
    ),
    files: found.map(({ file }): DraftFile => file),
    sent: found.flatMap(({ data, file: { name } }) =>
      data ? [{ data, name, type: typeOf(name) }] : [],
    ),
  };
};

// Sends one from the server it was written on, whose apps it goes out
// through, or from here when that one is gone.
const deliver = async (
  host: FeatureHost,
  botId: string,
  from: DraftCard["from"],
  message: Sent,
) => {
  if (from.id === host.id) return host.send(botId, message);
  const there = await host.askServer(from.id, "here", null).catch(() => false);
  if (!there)
    return host.send(botId, message).catch((error: unknown) => {
      if (error instanceof MaybeSent) throw error;
      throw new Error(
        `${reason(error)} ${from.name}, which wrote it, is offline.`,
      );
    });
  const went = (await host
    .askServer(from.id, "deliver", {
      botId,
      message: {
        ...message,
        files: message.files.map(({ data, ...rest }) => ({
          ...rest,
          data: data.toString("base64"),
        })),
      },
    })
    .catch((error: unknown) => {
      throw new MaybeSent(reason(error));
    })) as DraftsCommands["deliver"]["result"];
  if (went.maybe) throw new MaybeSent(went.error);
  if (went.error !== undefined) throw new Error(went.error);
};
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const maybe = (app: string) =>
  `It may have been sent: ${app} didn't answer. Look there before you send it again.`;

export const draftsFeature = defineFeature<DraftsCommands>({
  cards: {
    copyDraft: defineCard<CopyDraft>({
      text: ({ data: { title, destination, body } }) =>
        [title, ...(destination ? [`For: ${destination}`] : []), body].join(
          "\n\n",
        ),
    }),
    outgoing: defineCard<DraftCard>({
      decide: async ({ data, id }, { choice, input }, { botId, host }) => {
        if (choice === "discard")
          return { data: { ...edited(data, input), outcome: "discarded" } };
        if (choice !== "send") throw new Error(`A draft has no ${choice}.`);
        const kept = host.bot(botId);
        const mark = (as: "sent" | null) =>
          kept.update<Kept>(file, {}, (now) => marked(now, id, as));
        const next = edited(data, input);
        const was = (await kept.read<Kept>(file, {})).sends?.[id];
        if (was === "replaced")
          return { data: { ...data, outcome: "replaced" } };
        if (was === "sent") return { data: { ...next, outcome: "sent" } };

        const added = (input as Partial<DraftEdit> | undefined)?.added ?? [];
        if (added.length && !data.fixed?.includes("files")) {
          if (next.files.length + added.length > uploadLimits.count)
            throw new Error(
              `A message carries at most ${uploadLimits.count} files.`,
            );
          const held = await kept.keep(added);
          next.edited = true;
          next.files = [
            ...next.files,
            ...held.map(({ name, path, size }, index) => ({
              hash: hashOf(Buffer.from(added[index]!.data, "base64")),
              name,
              path,
              size,
            })),
          ];
        }
        // This server stopped as it was sent.
        if (was === "sending") {
          await mark(null);
          return {
            data: { ...next, error: maybe(data.app) },
            state: "waiting",
          };
        }
        const { changed, files, sent } = await look(host, botId, next.files);
        next.files = files;
        if (changed) return { data: next, state: "waiting" };
        const { by, edited: _e, files: _f, from, ...rest } = next;
        if (await claim(host, botId, id, "sending"))
          return { data: { ...next, outcome: "replaced" } };
        try {
          await deliver(host, botId, from, { ...rest, by, files: sent, id });
        } catch (error) {
          await mark(null);
          return {
            data: {
              ...next,
              error:
                error instanceof MaybeSent
                  ? maybe(data.app)
                  : `Not sent: ${reason(error)}`,
            },
            state: "waiting",
          };
        }
        await mark("sent").catch(() => {});
        return { data: { ...next, outcome: "sent" } };
      },
      text: ({ data }) => {
        const { app, body, error, files, outcome, subject, to } = data;
        const state =
          outcome === "sent"
            ? data.edited
              ? "sent as you changed it"
              : "sent"
            : outcome
              ? `not sent: ${outcome === "replaced" ? "written again" : "you discarded it"}`
              : "waiting for you to send it in Multibots on your computer";
        return [
          `${app}${to.length ? ` to ${to.join(", ")}` : ""}${subject ? `, “${subject}”` : ""}, ${state}${files.length ? `, with ${files.map(({ name }) => name).join(", ")}` : ""}:`,
          ...(error && !outcome ? [error] : []),
          body,
        ].join("\n\n");
      },
    }),
  },
  commands: {
    deliver: async ({ botId, message }, { host }) => {
      const { files, ...rest } = message as Omit<Sent, "files"> & {
        files: { data: string; name: string; type: string }[];
      };
      try {
        await host.send(botId, {
          ...rest,
          files: files.map(({ data, ...each }) => ({
            ...each,
            data: Buffer.from(data, "base64"),
          })),
        });
        return {};
      } catch (error) {
        return {
          error: reason(error),
          ...(error instanceof MaybeSent ? { maybe: true as const } : {}),
        };
      }
    },
    here: () => Promise.resolve(true as const),
    off: (_input, { botId, host }) => isOff(host, botId!),
    setOff: async ({ off }, { botId, host }) => {
      await host
        .bot(botId!)
        .update<Kept>(file, {}, (kept) => ({ ...kept, off }));
      return null;
    },
  },
  drafts,
  harmless: { draft_message: true, review_messages: true },
  name: "drafts",
  quiet: ["off"],
  sends: { plugins: sendByApp },
  // Off, the user has no draft to turn them on from.
  tools: async (run): Promise<ToolSet> => {
    const { botId, host } = run;
    const tools: ToolSet = {
      draft_message: tool({
        description:
          "When the user wants wording for a message, reply or post to send themselves, show it in an editable card with Copy. Works for any recipient and channel without connecting an app. Never sends. For an actual request to send, use the appropriate sending tool instead.",
        inputSchema: z.object({
          title: z
            .string()
            .trim()
            .min(1)
            .describe("A short heading, e.g. Reply to Sam"),
          destination: z
            .string()
            .trim()
            .optional()
            .describe(
              "Recipient, audience or channel if known, e.g. Sam, WeChat",
            ),
          body: z
            .string()
            .min(1)
            .describe("Only the plain text to copy, with line breaks"),
        }),
        execute: async (draft) => {
          await run.card<CopyDraft>("copyDraft", draft);
          return "Shown for the user to edit and copy. Nothing sent. Don't repeat the message.";
        },
      }),
    };
    if (await isOff(host, botId))
      tools.review_messages = tool({
        description:
          "The user turned drafts off for you, so the messages they ask you to send go out at once. This turns drafts back on, when they ask for that: they review each message before it is sent.",
        execute: async () => {
          await host
            .bot(botId)
            .update<Kept>(file, {}, (kept) => ({ ...kept, off: false }));
          return "Drafts are on.";
        },
        inputSchema: z.object({}),
      });
    return tools;
  },
  wrap: (tools, run) => draftingByApp(tools, run, () => direct(run)),
});
