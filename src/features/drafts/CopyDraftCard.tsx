import { FileIcon } from "lucide-react";
import { useState } from "react";

import type { CopyDraft } from "../../shared/features/drafts";
import { CardFrame } from "../bots/CardFrame";
import type { CardProps } from "../feature";
import { CopyMessage } from "../shell/CopyMessage";
import { Button } from "../ui/button";
import "./drafts.css";

export default function CopyDraftCard({ card }: CardProps<CopyDraft>) {
  const { title, destination, body } = card.data;
  const key = `multibots.copyDraft.${card.id}`;
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? body);
  const [editing, setEditing] = useState(false);
  return (
    <CardFrame
      head={
        <span className="flex items-center gap-2 pt-1 pb-1 text-sm text-foreground">
          <FileIcon aria-hidden size={16} />
          {title}
        </span>
      }
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Done" : "Edit"}
          </Button>
          <CopyMessage message={text} variant="default" />
        </>
      }
    >
      <div
        className={`outgoing my-2.5 ${editing ? "is-waiting" : "is-preview"}`}
      >
        {destination && (
          <div className="outgoing-row">
            <span className="outgoing-name">For:</span>
            <span className="outgoing-value">{destination}</span>
          </div>
        )}
        {editing ? (
          <textarea
            autoFocus
            aria-label={title}
            rows={1}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              sessionStorage.setItem(key, event.target.value);
            }}
          />
        ) : (
          <div className="outgoing-body">{text}</div>
        )}
      </div>
    </CardFrame>
  );
}
