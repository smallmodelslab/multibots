import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";

// A card in a bot's conversation, as every kind lays one out: what it is
// about, over what it says, then why it failed, and its answers until the
// user gives one. `muted` greys what it says, as of one that came to nothing.
export const CardFrame = ({
  actions,
  children,
  error,
  head,
  muted,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  error?: ReactNode;
  head?: ReactNode;
  muted?: boolean;
  // What hovering its head shows.
  title?: string;
}) => (
  <div className={cn("agent-bubble card", muted && "is-muted")}>
    {head ? (
      <div className="card-head" title={title}>
        {head}
      </div>
    ) : null}
    <div className="card-text">{children}</div>
    {error ? <div className="card-error">{error}</div> : null}
    {actions ? <div className="card-actions">{actions}</div> : null}
  </div>
);

// One of a card's answers: disabled while another is on its way, and while
// something holds it, which its hint says.
export const CardAction = ({
  children,
  deciding,
  hint = null,
  hold,
  onClick,
  quiet,
}: {
  children: ReactNode;
  deciding: boolean;
  // What else it does, for one whose name can't say.
  hint?: string | null;
  hold: string | null;
  onClick: () => void;
  // The answer that does nothing, beside the one that does.
  quiet?: boolean;
}) => (
  <Hint label={hold ?? hint}>
    <Button
      disabled={deciding || hold !== null}
      focusableWhenDisabled
      onClick={onClick}
      size="sm"
      variant={quiet ? "outline" : undefined}
    >
      {children}
    </Button>
  </Hint>
);
