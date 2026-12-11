import { Copy, Download, Play } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { Attachment, Bot } from "@wrkrsh/multibots-runtime";
import { FileCard } from "../bots/FileCard";
import { bridge, useBotDetail } from "../data";
import type { FilesProps } from "../feature";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
} from "../ui/menu";
import { copyImage, save } from "./copy";
import { mediaWindow } from "./window";
import "./media.css";

const isImage = ({ type }: Attachment) => type.startsWith("image/");

// What right-clicking an image or a video does with it, in place of what its
// message's menu does.
export const MediaMenu = ({
  bot,
  children,
  className,
  file,
}: {
  bot: Pick<Bot, "id">;
  children: ReactNode;
  className?: string;
  file: Attachment;
}) => (
  <div className={className} onContextMenu={(event) => event.stopPropagation()}>
    <ContextMenu>
      <ContextMenuTrigger className="media-menu">{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-40">
        {isImage(file) ? (
          <MenuItem onClick={() => copyImage(bot, file)}>
            <Copy aria-hidden size={16} />
            Copy image
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => save(bot, file)}>
          <Download aria-hidden size={16} />
          {isImage(file) ? "Save image…" : "Save video…"}
        </MenuItem>
      </ContextMenuContent>
    </ContextMenu>
  </div>
);

// One that can't be shown, such as one deleted since, is the card any other
// file is.
const Thumbnail = ({
  bot,
  file,
  onOpen,
}: {
  bot: Bot;
  file: Attachment;
  onOpen: () => void;
}) => {
  const [broken, setBroken] = useState(false);
  const { height, name, path, width } = file;
  const url = bridge.fileUrl(bot.id, path);
  if (broken) return <FileCard bot={bot} file={file} />;
  return (
    <MediaMenu bot={bot} className="media-item" file={file}>
      <button
        aria-label={`Open ${name}`}
        className="media-thumbnail"
        onClick={onOpen}
        // Its place is kept while it loads, when its size is known.
        style={
          width && height
            ? {
                aspectRatio: width / height,
                width: `min(${width}px, var(--side) * ${width / height})`,
              }
            : undefined
        }
        type="button"
      >
        {isImage(file) ? (
          <img alt={name} onError={() => setBroken(true)} src={url} />
        ) : (
          <>
            <video
              muted
              onError={() => setBroken(true)}
              preload="metadata"
              src={url}
            />
            <span aria-hidden="true" className="media-play">
              <Play fill="currentColor" size={20} strokeWidth={0} />
            </span>
          </>
        )}
      </button>
    </MediaMenu>
  );
};

// A message's images and videos, each opening the viewer among all the
// conversation's.
export default function Media({ bot, files }: FilesProps) {
  const detail = useBotDetail(bot.id);
  const open = (file: Attachment) => {
    const all = (detail?.messages ?? [])
      .flatMap((message) => message.files ?? message.attachments ?? [])
      .filter(mediaWindow.files!.takes);
    const at = all.findIndex(({ path }) => path === file.path);
    void import("./viewer").then(({ openViewer }) =>
      at === -1 ? openViewer(bot, [file], 0) : openViewer(bot, all, at),
    );
  };
  return (
    <div className={cn("media", files.length > 1 && "is-many")}>
      {files.map((file) => (
        <Thumbnail
          bot={bot}
          file={file}
          key={file.path}
          onOpen={() => open(file)}
        />
      ))}
    </div>
  );
}

// Copies a message's image, from the message's menu.
export const CopyItem = ({ bot, files }: FilesProps) => {
  const [file, ...more] = files;
  return file && !more.length && isImage(file) ? (
    <MenuItem onClick={() => copyImage(bot, file)}>
      <Copy aria-hidden size={16} />
      Copy image
    </MenuItem>
  ) : null;
};
