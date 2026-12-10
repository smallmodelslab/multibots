import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/features/ui/button";

// Copies all of what went wrong.
export const CopyMessage = ({ message }: { message: string }) => {
  // What was copied, so a new message isn't shown as copied.
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <Button
      onClick={() =>
        void navigator.clipboard
          .writeText(message)
          .then(() => setCopied(message))
      }
      size="sm"
      type="button"
      variant="ghost"
    >
      {copied === message ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{copied === message ? "Copied" : "Copy"}</span>
    </Button>
  );
};
