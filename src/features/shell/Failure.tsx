import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/features/ui/button";

// What failed, to select or copy whole, and trying again.
export const Failure = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => Promise<unknown>;
}) => {
  const [retrying, setRetrying] = useState(false);
  // What was copied, so a new failure isn't shown as copied.
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <>
      <p className="failure-message">{message}</p>
      <div className="failure-actions">
        <Button
          onClick={() =>
            void navigator.clipboard
              .writeText(message)
              .then(() => setCopied(message))
          }
          size="sm"
          variant="ghost"
        >
          {copied === message ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">
            {copied === message ? "Copied" : "Copy"}
          </span>
        </Button>
        <Button
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void onRetry().finally(() => setRetrying(false));
          }}
          size="sm"
        >
          Try again
        </Button>
      </div>
    </>
  );
};
