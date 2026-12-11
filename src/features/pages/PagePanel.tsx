import { Check } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import type {
  FromPage,
  PageInfo,
  Picked,
  ToPage,
} from "../../shared/features/pages";
import { frameSandbox } from "../../shared/frame";
import { changeComments, useComments } from "../bots/comments";
import { bridge, useBotDetail } from "../data";
import { Composer } from "../shell/Composer";
import { Hint } from "../shell/Hint";
import { CloseIcon, TrashIcon } from "../shell/icons";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import {
  commentKey,
  failed,
  isOn,
  pages,
  partOf,
  useHold,
  usePages,
} from "./pages";
import "./pages.css";

const mac = bridge.platform === "darwin";
const commentShortcut = mac ? "⇧⌘C" : "Ctrl+Shift+C";

// A part a page says the user picked, in the shape and the size it is taken
// in, whatever the page sent; null for what is none.
const pickedFrom = (said: unknown): Picked | null => {
  const { at, html, name, path, words } = Object(said) as {
    [K in keyof Picked]?: unknown;
  };
  const line = (value: unknown, length: number) =>
    typeof value === "string"
      ? value.replace(/\s+/g, " ").trim().slice(0, length)
      : "";
  const { height, left, top, width } = Object(at) as {
    [K in keyof Picked["at"]]?: unknown;
  };
  const box = [height, left, top, width].map(Number);
  if (!line(path, 1) || !box.every(Number.isFinite)) return null;
  return {
    at: { height: box[0]!, left: box[1]!, top: box[2]!, width: box[3]! },
    html: line(html, 301),
    name: line(name, 80) || "this part",
    path: line(path, 500),
    words: line(words, 501),
  };
};

const frameOf = (bot: Bot, page: PageInfo) =>
  `${bridge.frames}pages/${bot.id}/${page.id}?v=${page.layoutAt}`;

// A page beside its bot's conversation: its name, which the user may change,
// a comment on any part of it, and who may open it.
export default function PagePanel({
  bot,
  input: id,
  onClose,
}: {
  bot: Bot;
  input: string;
  onClose: () => void;
}) {
  const all = usePages(bot);
  const hold = useHold(bot);
  const page = all?.find((each) => each.id === id);
  const [commenting, setCommenting] = useState(false);
  const toggle = useCallback(() => setCommenting((on) => !on), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (mac ? event.metaKey : event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "c"
      ) {
        event.preventDefault();
        toggle();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [toggle]);
  return (
    <aside
      className="page-panel"
      style={{ "--bot-hue": bot.hue } as CSSProperties}
    >
      <header className="page-top">
        {page ? (
          <>
            <Title bot={bot} hold={hold} key={page.title} page={page} />
            <Hint
              label="Comment on a part of the page"
              shortcut={commentShortcut}
            >
              <Button
                aria-pressed={commenting}
                onClick={toggle}
                size="sm"
                variant={commenting ? "secondary" : "outline"}
              >
                {commenting ? "Done commenting" : "Comment"}
              </Button>
            </Hint>
            <Share bot={bot} hold={hold} page={page} />
          </>
        ) : (
          <span className="page-title" />
        )}
        <Hint label="Close">
          <button
            aria-label="Close"
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <CloseIcon />
          </button>
        </Hint>
      </header>
      {page ? (
        <Frame
          bot={bot}
          commenting={commenting}
          onCommenting={setCommenting}
          page={page}
        />
      ) : all || hold ? (
        <p className="page-missing">{hold ?? "This page was deleted."}</p>
      ) : null}
    </aside>
  );
}

const Title = ({
  bot,
  hold,
  page,
}: {
  bot: Bot;
  hold: string | null;
  page: PageInfo;
}) => {
  const [title, setTitle] = useState(page.title);
  return (
    <Hint label={hold}>
      <input
        aria-label="Title"
        className="page-title"
        maxLength={100}
        onBlur={() => {
          const next = title.trim();
          if (!next || next === page.title) {
            setTitle(page.title);
            return;
          }
          pages
            .call("rename", { page: page.id, title: next }, bot.id)
            .catch((error: unknown) => {
              setTitle(page.title);
              failed(error);
            });
        }}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setTitle(page.title);
            // Left once it shows its old name, which changes nothing.
            requestAnimationFrame(() => (event.target as HTMLElement).blur());
          }
        }}
        readOnly={hold !== null}
        spellCheck={false}
        value={title}
      />
    </Hint>
  );
};

// Who may open the page: the user alone, or anyone with its link, which
// shows each change to it until it is the user's alone again.
const Share = ({
  bot,
  hold,
  page,
}: {
  bot: Bot;
  hold: string | null;
  page: PageInfo;
}) => {
  const { id, shared } = page;
  const [busy, setBusy] = useState<"share" | "unshare" | null>(null);
  const set = (next: "share" | "unshare") => {
    if (busy || hold) return;
    setBusy(next);
    void pages
      .call(next, id, bot.id)
      .catch(failed)
      .finally(() => setBusy(null));
  };
  const open = (act: (url: string) => void) => () => {
    if (shared) act(shared.url);
  };
  const noLink = shared ? null : "Share it with anyone with the link first";
  const mark = (on: boolean, pending: boolean) =>
    pending ? (
      <Spinner className="page-mark size-3.5" spinning />
    ) : on ? (
      <Check aria-hidden="true" className="page-mark" size={14} />
    ) : null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="sm" variant="outline">
            Share
          </Button>
        }
      />
      <MenuContent align="end" className="page-share">
        <Hint label={hold} side="left">
          <MenuItem
            aria-disabled={hold !== null}
            closeOnClick={false}
            onClick={() => {
              if (shared) set("unshare");
            }}
          >
            Private to you
            {mark(!shared && busy !== "share", busy === "unshare")}
          </MenuItem>
        </Hint>
        <Hint label={hold} side="left">
          <MenuItem
            aria-disabled={hold !== null}
            closeOnClick={false}
            onClick={() => {
              if (!shared) set("share");
            }}
          >
            Anyone with the link
            {mark(
              Boolean(shared) && busy === null,
              busy === "share" && !shared,
            )}
          </MenuItem>
        </Hint>
        <MenuSeparator />
        {shared && !shared.current ? (
          <Hint
            label={
              hold ?? "The link still shows the page before its last change"
            }
            side="left"
          >
            <MenuItem
              aria-disabled={hold !== null}
              closeOnClick={false}
              onClick={() => set("share")}
            >
              Update what the link shows
              {mark(false, busy === "share")}
            </MenuItem>
          </Hint>
        ) : null}
        <Hint label={noLink} side="left">
          <MenuItem
            aria-disabled={!shared}
            closeOnClick={Boolean(shared)}
            onClick={open(
              (url) => void navigator.clipboard.writeText(url).catch(failed),
            )}
          >
            Copy link
          </MenuItem>
        </Hint>
        <Hint label={noLink} side="left">
          <MenuItem
            aria-disabled={!shared}
            closeOnClick={Boolean(shared)}
            onClick={open((url) => window.open(url))}
          >
            Open in browser
          </MenuItem>
        </Hint>
        <MenuSeparator />
        <Hint label={hold} side="left">
          <MenuItem
            aria-disabled={hold !== null}
            closeOnClick={hold === null}
            onClick={() => {
              if (hold === null)
                void bridge
                  .savePdf(frameOf(bot, page), page.title)
                  .catch(failed);
            }}
          >
            Save as PDF…
          </MenuItem>
        </Hint>
      </MenuContent>
    </Menu>
  );
};

// The page itself, the bot's own, in a frame that reaches nothing
// (src/shared/frame.ts). What it says is taken as the bot's word: it opens
// nothing and runs nothing that the user didn't just press for.
const Frame = ({
  bot,
  commenting,
  onCommenting,
  page,
}: {
  bot: Bot;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  page: PageInfo;
}) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const { routines = [] } = useBotDetail(bot.id) ?? {};
  const comments = useComments(bot.id).filter((each) => isOn(page.id, each));
  const marked = JSON.stringify(comments.map(partOf));
  const [ready, setReady] = useState(0);
  // Whether the page has come, and how often the user asked for it again.
  const [state, setState] = useState<"failed" | "loading" | "shown">("loading");
  const [tries, setTries] = useState(0);
  const late = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(late.current), []);
  const [picked, setPicked] = useState<Picked | null>(null);
  const top = useRef(0);
  const tell = useCallback(
    (message: ToPage) =>
      frame.current?.contentWindow?.postMessage(message, "*"),
    [],
  );

  const hear = useRef<(said: FromPage) => void>(() => {});
  useEffect(() => {
    hear.current = (said) => {
      if (said.type === "ready") {
        // A new layout opens where the one before was.
        if (top.current) tell({ top: top.current, type: "scroll" });
        clearTimeout(late.current);
        setState("shown");
        setReady((count) => count + 1);
      } else if (said.type === "scrolled") {
        if (typeof said.top !== "number") return;
        const moved = said.top - top.current;
        top.current = said.top;
        setPicked(
          (now) =>
            now && { ...now, at: { ...now.at, top: now.at.top - moved } },
        );
      } else if (said.type === "key") {
        if (said.key === "comment") onCommenting(!commenting);
        else if (picked) setPicked(null);
        else if (commenting) onCommenting(false);
      } else if (said.type === "picked") {
        if (commenting) setPicked(pickedFrom(said.picked));
      } else if (
        !navigator.userActivation.isActive ||
        document.activeElement !== frame.current
      ) {
        // Not pressed in it: the page asks for it by itself.
      } else if (said.type === "open") {
        // Any press lets the page say this, not only one of a link, so the
        // user sees where it leads, and what it would tell whoever is there.
        const url = String(said.url);
        if (!/^(https?|mailto):/.test(url) || url.length > 2000) return;
        void confirm({
          action: "Open",
          detail: url,
          harmless: true,
          title: "Open this link?",
        }).then((yes) => yes && window.open(url));
      } else if (said.type === "run") {
        const routine = routines.find(({ id }) => id === said.routine);
        if (!routine) {
          failed(new Error("The routine this button runs is gone."));
          return;
        }
        void confirm({
          action: "Run",
          harmless: true,
          title: `Run “${routine.title}” on ${bot.name}?`,
        })
          .then(
            (yes) =>
              yes &&
              pages.call("run", { page: page.id, routine: routine.id }, bot.id),
          )
          .catch(failed);
      }
    };
  });
  useEffect(() => {
    const onMessage = ({ data, source }: MessageEvent) => {
      if (
        source &&
        source === frame.current?.contentWindow &&
        Object(data) === data
      )
        hear.current(data as FromPage);
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, []);

  // New numbers are handed to the page as it is; a new layout loads it anew.
  const shown = useRef({ at: page.at, layoutAt: page.layoutAt });
  useEffect(() => {
    const { at, layoutAt } = shown.current;
    shown.current = { at: page.at, layoutAt: page.layoutAt };
    if (page.layoutAt !== layoutAt) {
      setPicked(null);
      clearTimeout(late.current);
      setState("loading");
    } else if (page.at !== at)
      pages
        .call("data", page.id, bot.id)
        .then((data) => tell({ data, type: "data" }))
        .catch(failed);
  }, [bot.id, page.at, page.id, page.layoutAt, tell]);

  useEffect(() => {
    if (!commenting) setPicked(null);
    if (ready)
      tell({
        marked: JSON.parse(marked) as string[],
        on: commenting,
        type: "commenting",
      });
  }, [commenting, marked, ready, tell]);

  return (
    <div className="page-frame">
      <iframe
        key={tries}
        onLoad={() => {
          // One that came has said so by now, or is about to.
          late.current = setTimeout(
            () => setState((now) => (now === "shown" ? now : "failed")),
            1000,
          );
        }}
        ref={frame}
        sandbox={frameSandbox}
        src={frameOf(bot, page)}
        title={page.title}
      />
      {state === "shown" ? null : (
        <div className="page-missing">
          {state === "loading" ? (
            <Spinner />
          ) : (
            <>
              This page can’t be shown now.
              <Button
                onClick={() => {
                  setState("loading");
                  setTries((count) => count + 1);
                }}
                size="sm"
                variant="outline"
              >
                Try again
              </Button>
            </>
          )}
        </div>
      )}
      {picked ? (
        <CommentBox
          bot={bot}
          key={commentKey(page.id, picked.path, picked.words)}
          onDone={() => setPicked(null)}
          page={page}
          picked={picked}
        />
      ) : null}
    </div>
  );
};

// What the user says of the part they picked, under it: kept over the
// composer with the other comments until their next message to the bot.
const CommentBox = ({
  bot,
  onDone,
  page,
  picked: { at, html, name, path, words },
}: {
  bot: Bot;
  onDone: () => void;
  page: PageInfo;
  picked: Picked;
}) => {
  const key = commentKey(page.id, path, words);
  const before = useComments(bot.id).find((each) => each.key === key);
  const [text, setText] = useState(before?.text ?? "");
  const remove = () => {
    changeComments(bot.id, (all) => all.filter((each) => each.key !== key));
    onDone();
  };
  return (
    <div
      className="page-comment"
      style={
        {
          "--left": `${at.left}px`,
          "--top": `${at.top + at.height + 10}px`,
        } as CSSProperties
      }
    >
      <Composer
        autoFocus
        canSend={Boolean(text.trim())}
        label={`Comment on ${name}`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onDone();
          }
        }}
        onSend={() => {
          const said = text.trim();
          if (!said) return;
          const comment = {
            feature: "pages",
            key,
            on: name,
            part: `On your page "${page.title}" (${page.id}). What the page, not the user, says of the part: ${JSON.stringify({ html, path, ...(words && { words }) })}`,
            text: said,
          };
          changeComments(bot.id, (all) =>
            all.some((each) => each.key === key)
              ? all.map((each) => (each.key === key ? comment : each))
              : [...all, comment],
          );
          onDone();
        }}
        onText={setText}
        placeholder={`Comment on ${name}`}
        text={text}
        trailing={
          before ? (
            <Hint label="Remove comment">
              <button
                aria-label="Remove comment"
                className="icon-button"
                onClick={remove}
                type="button"
              >
                <TrashIcon />
              </button>
            </Hint>
          ) : null
        }
        variant="small"
      />
    </div>
  );
};
