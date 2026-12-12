import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import {
  commentsText,
  uploadLimits,
  type Attachment,
  type Bot,
  type BotDetail,
  type Message,
} from "@wrkrsh/multibots-runtime";
import { botKey, call, messageOf, patch, refresh } from "../data";
import type { FilesSender } from "../feature";
import { upload } from "../files";
import { textOf } from "../messages/MessageActions";
import { toastError } from "../shell/Toasts";
import type { Pending } from "./comments";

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

export type Outgoing = {
  comments: Pending[];
  files: File[];
  replied?: Message;
  text: string;
};

// What didn't reach a bot, until its composer takes it back, once it can: the
// user may be elsewhere by the time it fails. The last first, as each goes
// before what is there.
const unsent = new Map<string, Outgoing[]>();
export const useUnsent = (
  botId: string,
  can: boolean,
  take: (outgoing: Outgoing) => void,
) => {
  const back = useEffectEvent(take);
  const last = useSyncExternalStore(subscribe, () => unsent.get(botId)?.at(-1));
  useEffect(() => {
    const held = unsent.get(botId);
    if (!can || !last || held?.at(-1) !== last) return;
    unsent.set(botId, held.slice(0, -1));
    back(last);
    changed();
  }, [botId, can, last]);
};

// The files a bot has of a message that didn't reach it, not to send them
// again with it.
const had = new WeakMap<File, { botId: string; kept: Attachment }>();

const turns = new Map<string, Promise<unknown>>();

let sent = 0;
export const sendMessage = (
  bot: Bot,
  sender: FilesSender | null,
  outgoing: Outgoing,
) => {
  const { files, replied, text } = outgoing;
  const comments = outgoing.comments.map(
    ({ key: _key, ...comment }) => comment,
  );
  const said = comments.length ? { comments } : {};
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
    ...said,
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
    try {
      let say: () => Promise<Message>;
      if (sender && files.length) {
        const kept: Attachment[] = [];
        for (const [index, file] of files.entries()) {
          const arrived = (part: number) => {
            parts.set(attachments[index]!, part);
            changed();
          };
          const there = had.get(file);
          if (there?.botId === bot.id) {
            kept.push(there.kept);
            arrived(1);
            continue;
          }
          const one = await sender.upload(bot, file, arrived);
          had.set(file, { botId: bot.id, kept: one });
          kept.push(one);
        }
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
      for (const file of files) had.delete(file);
    } catch (error) {
      unsent.set(bot.id, [...(unsent.get(bot.id) ?? []), outgoing]);
      left();
      void refresh(botKey(bot.id));
      toastError(messageOf(error));
    }
  };
  turns.set(bot.id, (turns.get(bot.id) ?? Promise.resolve()).then(send));
};
