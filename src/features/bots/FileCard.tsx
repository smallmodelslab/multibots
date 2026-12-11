import { bytes } from "@/lib/utils";
import type { Attachment, Bot } from "@wrkrsh/multibots-runtime";
import { bridge, messageOf } from "../data";
import { PaperclipIcon } from "../shell/icons";
import { toastError } from "../shell/Toasts";

// A file in a message, as a card that opens it from the bot's folder.
export const FileCard = ({
  bot,
  file,
}: {
  bot: Pick<Bot, "id">;
  file: Attachment;
}) => (
  <button
    className="file-card glow"
    disabled={!file.path}
    onClick={() =>
      bridge
        .openFile(bot.id, file.path)
        .catch((error: unknown) => toastError(messageOf(error)))
    }
    type="button"
  >
    <span aria-hidden="true" className="file-card-icon">
      <PaperclipIcon />
    </span>
    <span className="file-card-name">{file.name}</span>
    <span className="file-card-size">{bytes(file.size)}</span>
  </button>
);
