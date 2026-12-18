import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { messageOf } from "@/features/data";
import { Button } from "@/features/ui/button";
import { toastError } from "./Toasts";

// Copies all of a message, such as what went wrong. `outline` gives the button
// its own edge, for where nothing around it does.
export const CopyMessage = ({
  message,
  variant = "ghost",
}: {
  message: string;
  variant?: "default" | "ghost" | "outline";
}) => {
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
      variant={variant}
    >
      {/* As wide as the longer word, so nothing beside it moves. */}
      <span className="grid justify-items-center">
        <span aria-hidden className="invisible col-start-1 row-start-1 pl-5">
          Copied
        </span>
        <span className="col-start-1 row-start-1 flex items-center gap-1">
          {done ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{done ? "Copied" : "Copy"}</span>
        </span>
      </span>
    </Button>
  );
};
