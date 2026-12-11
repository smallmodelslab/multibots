import type { Attachment } from "@wrkrsh/multibots-runtime";
import { partSize, sendLimits } from "../../shared/features/library";
import type { FilesSender } from "../feature";
import { library } from "./client";

const mb = 1024 * 1024;
const isImage = (file: File) => file.type.startsWith("image/");

const base64 = (part: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      done(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(part);
  });

// The files the user sends, each in parts, then the message with them.
export const carries: FilesSender = {
  refuse: (file, picked) => {
    const largest = isImage(file) ? sendLimits.image : sendLimits.file;
    if (file.size > largest)
      return `${file.name} is larger than ${largest / mb} MB.`;
    if (picked.length >= sendLimits.count)
      return `A message carries at most ${sendLimits.count} files.`;
    const images = [...picked, file]
      .filter(isImage)
      .reduce((sum, { size }) => sum + size, 0);
    return isImage(file) && images > sendLimits.images
      ? `A message carries at most ${sendLimits.images / mb} MB of images.`
      : null;
  },
  send: (bot, message) => library.call("send", message, bot.id),
  upload: async (bot, file, arrived) => {
    const whole = async (again: boolean): Promise<Attachment> => {
      const id = crypto.randomUUID();
      let at = 0;
      try {
        // An empty file has one part too.
        for (; ; at += partSize) {
          const data = file.size
            ? await base64(file.slice(at, at + partSize))
            : "";
          const { name, size, type } = file;
          const kept = await library.call(
            "upload",
            { at, data, id, name, size, type },
            bot.id,
          );
          arrived(Math.min(1, (at + partSize) / (size || 1)));
          if (kept) return kept;
        }
      } catch (error) {
        // Its server started again, or another writes the bot now: what came
        // before is gone with it.
        if (at && again) return whole(false);
        throw error;
      }
    };
    return whole(true);
  },
};
