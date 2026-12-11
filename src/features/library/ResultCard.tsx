import { FileTextIcon, SheetIcon } from "lucide-react";

import type { Result } from "../../shared/features/library";
import type { CardProps } from "../feature";
import { CardButton, CardFace } from "./Card";
import { useViewer, type Viewed } from "./viewing";

const endings: { [K in Result["format"]]: string } = {
  csv: "csv",
  json: "json",
  markdown: "md",
  text: "txt",
};

const asFile = ({ format, text, title }: Result, id: string): Viewed => {
  const bytes = new TextEncoder().encode(text);
  const name = `${title.replace(/[/\\:]/g, "-")}.${endings[format]}`;
  return {
    copy: () => navigator.clipboard.writeText(text),
    name,
    // The preview may give what it reads away to a worker.
    read: async () => bytes.slice().buffer,
    save: async () => {
      const url = URL.createObjectURL(new Blob([bytes]));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    size: bytes.length,
    url: `result:${id}`,
  };
};

// What a tool gave the bot, which opens whole.
export const ResultCard = ({ card }: CardProps<Result>) => {
  const { view, viewer } = useViewer();
  const { format, text, title } = card.data;
  const lines = text.trim().split("\n").length;
  const rows = lines - 1;
  const Icon = format === "csv" ? SheetIcon : FileTextIcon;
  return (
    <>
      <CardButton onClick={() => view(asFile(card.data, card.id))}>
        <CardFace
          about={
            format === "csv"
              ? `${rows} ${rows === 1 ? "row" : "rows"}`
              : `${lines} ${lines === 1 ? "line" : "lines"}`
          }
          mark={<Icon size={16} strokeWidth={1.5} />}
          name={title}
        />
      </CardButton>
      {viewer}
    </>
  );
};
