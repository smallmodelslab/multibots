import { lazy, Suspense, useState } from "react";

import { useOpenScreen } from "./open";

const ScreenDialog = lazy(() => import("./ScreenDialog"));

// The screen open over the window (./open.ts), drawn as it was while it
// closes.
export const TakeoverOverlay = () => {
  const open = useOpenScreen();
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const shown = open ?? last;
  return shown ? (
    <Suspense>
      <ScreenDialog
        key={shown.id}
        onClosed={() => setLast(null)}
        open={open !== null}
        shown={shown}
      />
    </Suspense>
  ) : null;
};
