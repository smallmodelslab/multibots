import { useEffect, useState } from "react";

const leaveMs = 140;

// Whether something is drawn: while it is open, and for a moment after, when
// it is `leaving` (`.is-leaving` fades it).
export const usePresence = (open: boolean) => {
  const [there, setThere] = useState(open);
  if (open && !there) setThere(true);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setThere(false), leaveMs);
    return () => clearTimeout(timer);
  }, [open]);
  return { leaving: there && !open, there: there || open };
};
