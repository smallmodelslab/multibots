import type { Attachment, Bot } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { toastError } from "../shell/Toasts";

// Copies an image as a PNG, which is all the clipboard takes.
const asPng = async (botId: string, { path, type }: Attachment) => {
  const image = new Blob([await bridge.readFile(botId, path)], { type });
  if (type === "image/png") return image;
  const drawn = new Image();
  drawn.src = URL.createObjectURL(image);
  try {
    await drawn.decode();
    const canvas = new OffscreenCanvas(drawn.naturalWidth, drawn.naturalHeight);
    canvas.getContext("2d")!.drawImage(drawn, 0, 0);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    URL.revokeObjectURL(drawn.src);
  }
};

export const copyImage = (bot: Pick<Bot, "id">, file: Attachment) =>
  void navigator.clipboard
    .write([new ClipboardItem({ "image/png": asPng(bot.id, file) })])
    .catch((error: unknown) => toastError(messageOf(error)));

export const save = (bot: Pick<Bot, "id">, file: Attachment) =>
  void bridge
    .saveFiles(bot.id, [file.path])
    .catch((error: unknown) => toastError(messageOf(error)));
