import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";

import type { Card } from "@wrkrsh/multibots-runtime";
import type { Step } from "../../shared/features/takeover";
import {
  showLarge,
  viewScreen,
  type RemoteCursor,
  type ScreenView,
} from "../bots/screen";
import {
  botKey,
  call,
  messageOf,
  refresh,
  useAppState,
  useBotDetail,
} from "../data";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { controlScreen } from "./controls";
import { closeScreen, takeOpenScreen, type OpenScreen } from "./open";
import { hostOf, take, takeHold } from "./step";
import "./takeover.css";

// That computer's pointer, in its shape there, for this window's own.
const cursorOf = async (cursor: RemoteCursor) => {
  const image = new Image();
  image.src = `data:image/png;base64,${cursor.png}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  // No larger than a browser draws one.
  const sized = (length: number) =>
    Math.max(1, Math.min(128, Math.round(length)));
  canvas.width = sized(cursor.width);
  canvas.height = sized(cursor.height);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return `url("${canvas.toDataURL()}") ${Math.round(cursor.hotspot_x)} ${Math.round(cursor.hotspot_y)}, default`;
};

const letGo = (views: ScreenView[]) => {
  for (const view of views.splice(0)) view.close();
};

// The screen itself, watched, or with the user's mouse and keyboard on it
// once they want it and its computer gave it to them.
const Screen = ({
  hostId,
  onTaken,
  wanted,
}: {
  hostId: string;
  onTaken: (taken: boolean) => void;
  wanted: boolean;
}) => {
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [view, setView] = useState<ScreenView | null>(null);
  const [tries, setTries] = useState(0);
  const [live, setLive] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The view the user has the screen in, and those they had it in before they
  // tried again, which keep it theirs until the next has it.
  const having = useRef<ScreenView | null>(null);
  const kept = useRef<ScreenView[]>([]);
  const heard = useRef<{
    copied?: () => void;
    cursor?: (cursor: RemoteCursor | null) => void;
  }>({});

  useEffect(() => {
    setLive(false);
    setProblem(null);
    const views = kept.current;
    const player = video.current!;
    // Fit the element itself to the image so its letterbox belongs to the backdrop.
    const fit = () => {
      if (player.videoHeight)
        player.style.setProperty(
          "--screen-ratio",
          String(player.videoWidth / player.videoHeight),
        );
    };
    player.addEventListener("resize", fit);
    const opened = viewScreen(hostId, player, {
      clipboard: () => heard.current.copied?.(),
      cursor: (cursor) => heard.current.cursor?.(cursor),
      live: () => setLive(true),
      problem: setProblem,
      refused: (why) => console.error("The screen refused input:", why),
    });
    setView(opened);
    return () => {
      player.removeEventListener("resize", fit);
      setView(null);
      if (having.current === opened) {
        opened.leave();
        views.push(opened);
      } else opened.close();
    };
  }, [hostId, tries]);
  // After the view above is left, as the screen closes.
  useEffect(() => {
    const views = kept.current;
    return () => letGo(views);
  }, []);

  const taking = wanted && live && !problem;
  useEffect(() => {
    if (!taking || !view) return;
    let ended = false;
    let stop: (() => void) | null = null;
    const screen = stage.current!;
    take(hostId, view.session()!).then(
      () => {
        having.current = view;
        letGo(kept.current);
        if (ended) return;
        const controls = controlScreen(screen, video.current!, view);
        let shape = 0;
        heard.current = {
          copied: controls.copied,
          // Null while the video draws it.
          cursor: (cursor) => {
            if (!cursor) {
              shape += 1;
              screen.style.cursor = "none";
              return;
            }
            // Only where it is.
            if (!cursor.png) {
              if (screen.style.cursor === "none") screen.style.cursor = "";
              return;
            }
            const mine = (shape += 1);
            void cursorOf(cursor).then((shown) => {
              if (mine === shape) screen.style.cursor = shown;
            });
          },
        };
        view.ownCursor();
        screen.focus();
        onTaken(true);
        stop = () => {
          controls.stop();
          heard.current = {};
          screen.style.cursor = "";
          onTaken(false);
        };
      },
      (error: unknown) => {
        if (!ended) setProblem(messageOf(error));
      },
    );
    return () => {
      ended = true;
      stop?.();
    };
  }, [hostId, onTaken, taking, view]);

  return (
    <div
      aria-label="Screen"
      className="takeover-screen"
      data-live={(live && !problem) || undefined}
      ref={stage}
      role="application"
      tabIndex={-1}
    >
      <video autoPlay muted playsInline ref={video} />
      {problem ? (
        <div className="takeover-notice">
          {problem}
          <Button
            onClick={() => setTries((before) => before + 1)}
            size="sm"
            variant="secondary"
          >
            Try again
          </Button>
        </div>
      ) : live ? null : (
        <div className="takeover-notice">Connecting…</div>
      )}
    </div>
  );
};

// Another computer's screen over the whole window, to watch or to take over:
// its bots wait from then until the user is done, or closes it. What the bot
// asked them to do there is done once they are.
const ScreenDialog = ({
  onClosed,
  open,
  shown: { botId, cardId, host, taking },
}: {
  onClosed: () => void;
  open: boolean;
  shown: OpenScreen;
}) => {
  const hosts = useAppState()?.hosts ?? [];
  const detail = useBotDetail(botId);
  const [taken, setTaken] = useState(false);
  useEffect(() => (open ? showLarge() : undefined), [open]);
  const hold = takeHold(
    hosts.find(({ id }) => id === host.id),
    hosts,
    host.name,
  );
  const asked = (detail?.messages ?? []).flatMap(
    ({ cards = [], id: messageId }) =>
      (cards as Card<Step>[])
        .filter(
          ({ data, id, kind, state }) =>
            kind === "takeover" &&
            state === "waiting" &&
            (cardId ? id === cardId : hostOf(data, hosts)?.id === host.id),
        )
        .map(({ data, id }) => ({ cardId: id, messageId, step: data.step })),
  );
  const done = async () => {
    closeScreen();
    await Promise.all(
      asked.map(({ cardId, messageId }) =>
        call({
          botId,
          cardId,
          choice: "done",
          messageId,
          type: "card.decide",
        }).catch((error: unknown) => toastError(messageOf(error))),
      ),
    );
    await refresh(botKey(botId));
  };
  return (
    <Dialog.Root
      onOpenChange={(next, { reason }) => {
        // Escape is that computer's while the user has its screen.
        if (!next && !(reason === "escape-key" && taken)) closeScreen();
      }}
      onOpenChangeComplete={(next) => !next && onClosed()}
      open={open}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="whiteboard-backdrop" />
        <Dialog.Popup className="whiteboard-stage">
          <Dialog.Title className="sr-only">{host.name}</Dialog.Title>
          <Screen hostId={host.id} onTaken={setTaken} wanted={taking} />
          <div className="whiteboard-bar takeover-bar">
            <span className="takeover-said">
              {asked.length
                ? asked.map(({ step }) => step).join("\n")
                : taking
                  ? `Bots on ${host.name} wait until you're done`
                  : host.name}
            </span>
            {!taking && (
              <Hint label={hold}>
                <Button
                  disabled={hold !== null}
                  focusableWhenDisabled
                  onClick={takeOpenScreen}
                  size="sm"
                  variant="secondary"
                >
                  Take over
                </Button>
              </Hint>
            )}
            <Dialog.Close render={<Button size="sm" variant="ghost" />}>
              Exit
            </Dialog.Close>
            <Button
              onClick={(event) => {
                // Ignore the second click of a double-click on Take over.
                if (event.detail > 1) return;
                if (taking) void done();
                else closeScreen();
              }}
              size="sm"
            >
              Done
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default ScreenDialog;
