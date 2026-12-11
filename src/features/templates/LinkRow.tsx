import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { messageOf } from "../data";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import "./templates.css";

// A shared bot's link: to open, and to copy.
export const LinkRow = ({ link }: { link: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="template-link">
      <a href={link} rel="noreferrer" target="_blank">
        {link.replace(/^https?:\/\//, "")}
      </a>
      <Hint label={copied ? "Copied" : "Copy"}>
        <button
          aria-label="Copy the link"
          className="icon-button"
          onClick={() =>
            void navigator.clipboard.writeText(link).then(
              () => setCopied(true),
              (error: unknown) => toastError(messageOf(error)),
            )
          }
          type="button"
        >
          {copied ? (
            <Check aria-hidden size={16} strokeWidth={1.5} />
          ) : (
            <Copy aria-hidden size={16} strokeWidth={1.5} />
          )}
        </button>
      </Hint>
    </div>
  );
};
