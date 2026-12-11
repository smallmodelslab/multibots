import { useState } from "react";

import { bytes } from "@/lib/utils";
import type { Attachment, Bot } from "@wrkrsh/multibots-runtime";
import { useArrived } from "../bots/sending";
import { bridge, useBotDetail } from "../data";
import type { FilesProps } from "../feature";
import { CardButton, CardFace } from "./Card";
import { formatOf } from "./formats/kinds";
import { iconOf } from "./kinds";
import { botFile, useViewer } from "./viewing";

// An image's picture, or its kind's icon.
export const FileMark = ({
  file,
  url,
}: {
  file: { name: string; type?: string };
  url: string | null;
}) => {
  const [failed, setFailed] = useState<string | null>(null);
  const Icon = iconOf(file.name, file.type);
  return url && url !== failed && formatOf(file.name, file.type) === "image" ? (
    <img
      alt=""
      decoding="async"
      loading="lazy"
      onError={() => setFailed(url)}
      src={url}
    />
  ) : (
    <Icon size={16} strokeWidth={1.5} />
  );
};

// A file in a message: on its way to the bot, how much of it is there; then
// a card that previews it.
const FileCard = ({ bot, file }: { bot: Bot; file: Attachment }) => {
  const arrived = useArrived(file);
  const { view, viewer } = useViewer();
  const changed = useBotDetail(bot.id)?.files.find(
    ({ path }) => path === file.path,
  )?.modifiedAt;
  const sending = !file.path;
  return (
    <>
      <CardButton
        disabled={sending}
        onClick={() => view(botFile(bot, file, changed))}
      >
        <CardFace
          about={
            sending && arrived > 0 && arrived < 1
              ? `${Math.round(arrived * 100)}% of ${bytes(file.size)}`
              : bytes(file.size)
          }
          mark={
            <FileMark
              file={file}
              url={sending ? null : bridge.fileUrl(bot.id, file.path, changed)}
            />
          }
          name={file.name}
        />
        {sending ? (
          <span
            aria-hidden="true"
            className="result-card-arrived"
            style={{ scale: `${arrived} 1` }}
          />
        ) : null}
      </CardButton>
      {viewer}
    </>
  );
};

export const Files = ({ bot, files }: FilesProps) =>
  files.map((file, index) => (
    <FileCard bot={bot} file={file} key={file.path || index} />
  ));
