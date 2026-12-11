import { Dialog } from "@base-ui/react/dialog";
import { Check, Download, Pause, Play } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createRoot } from "react-dom/client";

import { cn } from "@/lib/utils";
import type { Attachment, Bot } from "@wrkrsh/multibots-runtime";
import { bridge } from "../data";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { ToastProvider, Toasts } from "../shell/Toasts";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import { TooltipProvider } from "../ui/tooltip";
import { save } from "./copy";
import { MediaMenu } from "./Media";
import "./media.css";

// Images and videos of a bot's, full screen over the window.

type Shown = { bot: Pick<Bot, "id">; files: Attachment[]; index: number };

const isVideo = ({ type }: Attachment) => type.startsWith("video/");

const Gone = ({ name }: { name: string }) => (
  <p className="viewer-gone">{name} couldn't be loaded.</p>
);

// An image as large as fits; clicked, as large as it is, or twice what fits
// when that is more, where it was clicked, and scrolled about from there.
const Picture = ({ bot, file }: { bot: Shown["bot"]; file: Attachment }) => {
  const [broken, setBroken] = useState(false);
  const [zoom, setZoom] = useState<{
    width: number;
    x: number;
    y: number;
  } | null>(null);
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const scroller = image.current?.closest(".viewer-stage");
    if (!zoom || !image.current || !scroller) return;
    scroller.scrollLeft =
      zoom.x * image.current.offsetWidth - scroller.clientWidth / 2;
    scroller.scrollTop =
      zoom.y * image.current.offsetHeight - scroller.clientHeight / 2;
  }, [zoom]);
  if (broken) return <Gone name={file.name} />;
  return (
    <MediaMenu bot={bot} className="viewer-item" file={file}>
      {/* The keyboard's Enter and Space zoom it as a click does. */}
      <button
        aria-label={zoom ? "Zoom out" : "Zoom in"}
        className={cn("viewer-image", zoom && "is-zoomed")}
        onClick={(event) => {
          const { current } = image;
          if (zoom || !current) return setZoom(null);
          const box = current.getBoundingClientRect();
          const pointed = event.detail > 0;
          setZoom({
            width: Math.max(
              current.naturalWidth / window.devicePixelRatio,
              box.width * 2,
            ),
            x: pointed ? (event.clientX - box.left) / box.width : 0.5,
            y: pointed ? (event.clientY - box.top) / box.height : 0.5,
          });
        }}
        type="button"
      >
        <img
          alt={file.name}
          onError={() => setBroken(true)}
          ref={image}
          src={bridge.fileUrl(bot.id, file.path)}
          style={zoom ? { width: zoom.width } : undefined}
        />
      </button>
    </MediaMenu>
  );
};

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

const speeds = [2, 1.5, 1, 0.5];

// A video, playing, with its controls below it.
const Player = ({ bot, file }: { bot: Shown["bot"]; file: Attachment }) => {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function follow() {
      setAt(video.current?.currentTime ?? 0);
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  const toggle = () =>
    playing
      ? video.current?.pause()
      : void video.current?.play().catch(() => {});
  if (broken) return <Gone name={file.name} />;
  return (
    <div className="viewer-player">
      <MediaMenu bot={bot} className="viewer-item" file={file}>
        <video
          autoPlay
          onClick={toggle}
          onDurationChange={(event) =>
            setLength(event.currentTarget.duration || 0)
          }
          onError={() => setBroken(true)}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
          onSeeked={(event) => setAt(event.currentTarget.currentTime)}
          ref={video}
          src={bridge.fileUrl(bot.id, file.path)}
        />
      </MediaMenu>
      <div className="viewer-controls">
        <Hint label={playing ? "Pause" : "Play"}>
          <button
            aria-label={playing ? "Pause" : "Play"}
            className="icon-button"
            onClick={toggle}
            type="button"
          >
            {playing ? (
              <Pause
                aria-hidden
                fill="currentColor"
                size={16}
                strokeWidth={0}
              />
            ) : (
              <Play aria-hidden fill="currentColor" size={16} strokeWidth={0} />
            )}
          </button>
        </Hint>
        <span className="viewer-time">{clock(at)}</span>
        <input
          aria-label="Seek"
          aria-valuetext={`${clock(at)} of ${clock(length)}`}
          className="viewer-seek"
          max={length || 1}
          min={0}
          onChange={(event) => {
            const next = Number(event.currentTarget.value);
            setAt(next);
            if (video.current) video.current.currentTime = next;
          }}
          step={0.05}
          style={{ "--played": length ? at / length : 0 } as object}
          type="range"
          value={at}
        />
        <span className="viewer-time">{clock(length)}</span>
        <Menu>
          <Hint label="Speed">
            <MenuTrigger
              aria-label={`Speed, ${speed}×`}
              className="viewer-speed glow"
            >
              {speed}×
            </MenuTrigger>
          </Hint>
          <MenuContent align="end" className="viewer-menu min-w-24" side="top">
            {speeds.map((each) => (
              <MenuItem
                key={each}
                onClick={() => {
                  setSpeed(each);
                  if (video.current) video.current.playbackRate = each;
                }}
              >
                {each}×
                {each === speed ? (
                  <Check aria-label="Chosen" className="ml-auto" size={14} />
                ) : null}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>
    </div>
  );
};

const Viewer = ({
  onClose,
  open,
  shown: { bot, files, index },
}: {
  onClose: () => void;
  open: boolean;
  shown: Shown;
}) => {
  const [at, setAt] = useState(index);
  const file = files[at]!;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [at]);
  const popup = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const { target } = event;
    // What is drawn apart from it, as the speed menu, keeps its own keys.
    if (!(target instanceof HTMLElement) || !popup.current?.contains(target))
      return;
    if (event.key === " " && !target.closest("button, input")) {
      event.preventDefault();
      const video = popup.current.querySelector<HTMLVideoElement>(
        ".viewer-player video",
      );
      if (video?.paused) void video.play().catch(() => {});
      else video?.pause();
      return;
    }
    const step =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    // The seek bar's own arrows seek.
    if (!step || target instanceof HTMLInputElement) return;
    event.preventDefault();
    setAt(Math.min(files.length - 1, Math.max(0, at + step)));
  };
  return (
    <Dialog.Root onOpenChange={(next) => !next && onClose()} open={open}>
      <Dialog.Portal>
        <Dialog.Popup
          aria-label={file.name}
          className="viewer"
          initialFocus={popup}
          onKeyDown={onKeyDown}
          ref={popup}
        >
          <div className="viewer-bar">
            <Hint label="Download" side="bottom">
              <button
                aria-label="Download"
                className="icon-button"
                onClick={() => save(bot, file)}
                type="button"
              >
                <Download aria-hidden size={16} strokeWidth={1.5} />
              </button>
            </Hint>
            <Hint label="Close" side="bottom">
              <Dialog.Close aria-label="Close" className="icon-button">
                <CloseIcon />
              </Dialog.Close>
            </Hint>
          </div>
          {/* A click beside what it shows closes it, as Escape does. */}
          <div
            className="viewer-stage"
            onClick={(event) => {
              if (
                event.target instanceof HTMLElement &&
                event.currentTarget.contains(event.target) &&
                !event.target.closest(
                  "button, video, .viewer-controls, .viewer-gone",
                )
              )
                onClose();
            }}
          >
            {isVideo(file) ? (
              <Player bot={bot} file={file} key={file.path} />
            ) : (
              <Picture bot={bot} file={file} key={file.path} />
            )}
          </div>
          {files.length > 1 ? (
            <div className="viewer-strip" ref={strip}>
              {files.map((each, position) => (
                <button
                  aria-current={position === at ? "true" : undefined}
                  aria-label={each.name}
                  className="viewer-thumbnail"
                  key={each.path}
                  onClick={() => setAt(position)}
                  type="button"
                >
                  {isVideo(each) ? (
                    <video
                      muted
                      preload="metadata"
                      src={bridge.fileUrl(bot.id, each.path)}
                    />
                  ) : (
                    <img
                      alt=""
                      decoding="async"
                      loading="lazy"
                      src={bridge.fileUrl(bot.id, each.path)}
                    />
                  )}
                </button>
              ))}
            </div>
          ) : null}
          {/* The window's own are behind it. */}
          <Toasts />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

// It is drawn apart from the window's own tree, made when first opened, so
// any part of the window opens it.
let root: ReturnType<typeof createRoot> | null = null;
let opened = 0;

// Shows images and videos of a bot's library full screen, from the one at
// `index`.
export const openViewer = (
  bot: Pick<Bot, "id">,
  files: Attachment[],
  index: number,
) => {
  root ??= createRoot(document.createElement("div"));
  const shown = { bot, files, index };
  const key = (opened += 1);
  const draw = (open: boolean) =>
    root!.render(
      <ToastProvider>
        <TooltipProvider delay={400}>
          <Viewer
            key={key}
            onClose={() => draw(false)}
            open={open}
            shown={shown}
          />
        </TooltipProvider>
      </ToastProvider>,
    );
  draw(true);
};
