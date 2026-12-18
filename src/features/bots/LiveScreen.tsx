import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { useShownLarge, viewScreen } from "./screen";

// Whether `element` can be seen: the window shown, and some of it in view,
// neither scrolled away nor in a closed panel.
const useSeen = (element: RefObject<Element | null>) => {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) =>
      setInView(entry!.intersectionRatio > 0),
    );
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, [element]);
  const shown = useSyncExternalStore(
    (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    () => !document.hidden,
  );
  return shown && inView;
};

// Another computer's screen, live, as its bots see and use it (./screen.ts).
// It shows while it can be seen, at the size it is shown,
// and none is shown large.
export const LiveScreen = ({ hostId }: { hostId: string }) => {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const shown = useSeen(frame);
  const seen = !useShownLarge() && shown;
  // Tries again a while after one failed, while it is seen.
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!seen || !problem) return;
    const again = setTimeout(() => setTries((tries) => tries + 1), 5000);
    return () => clearTimeout(again);
  }, [problem, seen]);

  useEffect(() => {
    if (!seen) return;
    setProblem(null);
    setLive(false);
    const view = viewScreen(
      hostId,
      video.current!,
      { live: () => setLive(true), problem: setProblem },
      30,
    );
    return view.close;
  }, [hostId, seen, tries]);

  return (
    <div
      className="live-screen"
      data-live={(live && !problem) || undefined}
      ref={frame}
    >
      <video autoPlay muted playsInline ref={video} />
      {problem || !live ? (
        <span className="live-screen-notice">{problem ?? "Connecting…"}</span>
      ) : null}
    </div>
  );
};
