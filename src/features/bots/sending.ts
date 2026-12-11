import { useSyncExternalStore } from "react";

import {
  commentsText,
  uploadLimits,
  type Attachment,
  type Bot,
  type BotDetail,
  type Message,
} from "@wrkrsh/multibots-runtime";
import { botKey, call, patch } from "../data";
import type { FilesSender } from "../feature";
import { upload } from "../files";
import { textOf } from "../messages/MessageActions";

// What the user sends a bot, on its way there: its files first, as
// the feature that sends them does (`FilesSender`), then the message. A bot's
// go one after another, so it reads them in the order they were sent.

// The messages whose files are still on their way, by bot, at the end of its
// conversation until they are there.
const none: Message[] = [];
const waiting = new Map<string, Message[]>();
// How much of a file is there, from 0 to 1.
const parts = new WeakMap<Attachment, number>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useSending = (botId: string) =>
  useSyncExternalStore(subscribe, () => waiting.get(botId) ?? none);
export const useArrived = (file: Attachment) =>
  useSyncExternalStore(subscribe, () => parts.get(file) ?? 0);

const wait = (botId: string, change: (messages: Message[]) => Message[]) => {
  waiting.set(botId, change(waiting.get(botId) ?? none));
  changed();
};

// Why a file can't go with those picked before it, where it is sent whole.
const refuseWhole: FilesSender["refuse"] = (file, picked) =>
  file.size > uploadLimits.bytes
    ? `${file.name} is larger than ${uploadLimits.bytes / (1024 * 1024)} MB.`
    : picked.length >= uploadLimits.count
      ? `A message carries at most ${uploadLimits.count} files.`
      : null;

// The files picked that can go, after those already there, and why the rest
// can't.
export const fitting = (
  sender: FilesSender | null,
  picked: File[],
  already: File[],
) => {
  const refuse = sender?.refuse ?? refuseWhole;
  const files = [...already];
  const refused = new Set<string>();
  for (const file of picked) {
    const why = refuse(file, files);
    if (why) refused.add(why);
    else files.push(file);
  }
  return { files, refused: [...refused] };
};

const turns = new Map<string, Promise<unknown>>();

let sent = 0;
export const sendMessage = (
  bot: Bot,
  sender: FilesSender | null,
  {
    comments,
    files,
    replied,
    text,
  }: {
    comments: NonNullable<Message["comments"]>;
    files: File[];
    replied?: Message;
    text: string;
  },
) => {
  const attachments = files.map((file): Attachment => ({
    name: file.name,
    path: "",
    size: file.size,
    type: file.type,
  }));
  const pending: Message = {
    at: Date.now(),
    id: `pending-${Date.now()}-${(sent += 1)}`,
    role: "user",
    text: text || commentsText(comments),
    ...(comments.length && { comments }),
    ...(replied && {
      replyTo: {
        messageId: replied.id,
        role: replied.role,
        from: replied.from?.name,
        text: textOf(replied),
      },
    }),
    ...(attachments.length && { attachments }),
  };
  wait(bot.id, (messages) => [...messages, pending]);
  const send = async () => {
    const left = () =>
      wait(bot.id, (messages) => messages.filter((each) => each !== pending));
    const replyTo = replied?.id;
    const said = comments.length ? { comments } : {};
    try {
      let say: () => Promise<Message>;
      if (sender && files.length) {
        const kept: Attachment[] = [];
        for (const [index, file] of files.entries())
          kept.push(
            await sender.upload(bot, file, (part) => {
              parts.set(attachments[index]!, part);
              changed();
            }),
          );
        say = () => sender.send(bot, { files: kept, replyTo, text, ...said });
      } else {
        const uploads = await Promise.all(files.map(upload));
        say = () =>
          call({
            botId: bot.id,
            replyTo,
            text,
            type: "bot.send",
            uploads,
            ...said,
          });
      }
      // The conversation, read again as it changes, has it from here on.
      patch<BotDetail | null>(botKey(bot.id), (detail) =>
        detail
          ? { ...detail, messages: [...detail.messages, pending] }
          : detail,
      );
      left();
      await say();
    } catch (error) {
      left();
      throw error;
    }
  };
  const turn = (turns.get(bot.id) ?? Promise.resolve())
    .catch(() => {})
    .then(send);
  turns.set(bot.id, turn);
  return turn;
};
