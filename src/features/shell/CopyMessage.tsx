import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { messageOf } from "@/features/data";
import { Button } from "@/features/ui/button";
import { toastError } from "./Toasts";

// Copies all of what went wrong.
export const CopyMessage = ({ message }: { message: string }) => {
  // What was copied, so a new message isn't shown as copied.
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === message;
  return (
    <Button
      onClick={() =>
        void navigator.clipboard.writeText(message).then(
          () => setCopied(message),
          (error: unknown) => toastError(messageOf(error)),
        )
      }
      size="sm"
      type="button"
      variant="ghost"
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
      {/* As wide as the longer word, so nothing beside it moves. */}
      <span className="grid justify-items-start">
        <span aria-hidden className="invisible col-start-1 row-start-1">
          Copied
        </span>
        <span aria-live="polite" className="col-start-1 row-start-1">
          {done ? "Copied" : "Copy"}
        </span>
      </span>
    </Button>
  );
};
