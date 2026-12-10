import { useState } from "react";

import { Button } from "@/features/ui/button";
import { CopyMessage } from "./CopyMessage";

// What failed, to select or copy whole, and trying again.
export const Failure = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => Promise<unknown>;
}) => {
  const [retrying, setRetrying] = useState(false);
  return (
    <>
      <p className="failure-message">{message}</p>
      <div className="failure-actions">
        <CopyMessage message={message} />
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
