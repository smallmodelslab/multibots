import { Popover } from "@base-ui/react/popover";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import "./mentions.css";

// What `@` offers in a composer, such as a bot: its name is written after
// the `@`, and what reads the message goes by that.
export type Mention = {
  key: string;
  name: string;
  // What it is, beside its name.
  detail?: string;
  icon: ReactNode;
};

// The `@` being written at the caret, and what follows it so far. It opens a
// word, so an email address has none.
const writtenAt = (field: HTMLTextAreaElement) => {
  if (field.selectionStart !== field.selectionEnd) return null;
  const found = /(?:^|[\s(])@([^\n@]*)$/.exec(
    field.value.slice(0, field.selectionStart),
  );
  return found
    ? { at: field.selectionStart - found[1]!.length - 1, query: found[1]! }
    : null;
};

// Those a name's start, or one of its words', matches, the former first.
const matching = (mentions: Mention[], query: string) => {
  const wanted = query.toLowerCase();
  const starts: Mention[] = [];
  const within: Mention[] = [];
  for (const mention of mentions) {
    const name = mention.name.toLowerCase();
    if (name.startsWith(wanted)) starts.push(mention);
    else if (wanted && name.includes(` ${wanted}`)) within.push(mention);
  }
  return [...starts, ...within];
};

// Offers `mentions` over a composer while `@` is written in its `field`,
// which holds `text`: the arrows move among them, Enter or Tab writes one, and Escape leaves the `@`
// as it is. The composer gets `onKeyDown` and `onText`, and `picker` goes
// beside it.
export const useMentions = (
  field: RefObject<HTMLTextAreaElement | null>,
  text: string,
  mentions: Mention[],
) => {
  const [seen, setWritten] = useState<ReturnType<typeof writtenAt>>(null);
  // Nothing once the text changed under it, as when the message was sent.
  const written =
    seen && text.startsWith(`@${seen.query}`, seen.at) ? seen : null;
  const [chosen, setChosen] = useState(0);
  // An `@` that was dismissed, by where it is, or that one was picked for,
  // until its name is changed.
  const done = useRef<{ at: number; name: string } | null>(null);
  // Nor once the text no longer holds it, as in the next message.
  useEffect(() => {
    const past = done.current;
    if (past && !text.startsWith(`@${past.name}`, past.at)) done.current = null;
  }, [text]);
  const list = useId();
  const matches = written ? matching(mentions, written.query) : [];
  const open = matches.length > 0;
  const index = Math.min(chosen, matches.length - 1);
  // The last ones offered stay as the picker closes.
  const [last, setLast] = useState<Mention[]>([]);
  const shown = open ? matches : last;

  const look = () => {
    const now = field.current && writtenAt(field.current);
    if (
      now?.at !== done.current?.at ||
      !now?.query.startsWith(done.current?.name ?? "")
    )
      done.current = null;
    const next = now && done.current === null ? now : null;
    if (next?.at === written?.at && next?.query === written?.query) return;
    if (!next && open) setLast(matches);
    setWritten(next);
    setChosen(0);
  };
  const close = (name = "") => {
    done.current = written && { at: written.at, name };
    setLast(matches);
    setWritten(null);
  };
  const pick = ({ name }: Mention) => {
    const input = field.current;
    if (!input || !written) return;
    const { at } = written;
    close(name);
    input.focus();
    input.setSelectionRange(at, input.selectionStart);
    // As if typed, so it can be undone.
    document.execCommand("insertText", false, `@${name} `);
  };

  // The caret moving off the `@` closes it.
  const looking = useRef(look);
  looking.current = look;
  useEffect(() => {
    if (!open) return;
    const moved = () => looking.current();
    document.addEventListener("selectionchange", moved);
    return () => document.removeEventListener("selectionchange", moved);
  }, [open]);

  // The field keeps the focus, and says which is chosen.
  useEffect(() => {
    const input = field.current;
    if (!input || !open) return;
    input.setAttribute("aria-controls", list);
    input.setAttribute("aria-activedescendant", `${list}-${index}`);
    document
      .getElementById(`${list}-${index}`)
      ?.scrollIntoView({ block: "nearest" });
    return () => {
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    };
  }, [field, index, list, open]);

  return {
    onKeyDown: (event: KeyboardEvent) => {
      if (!open || event.nativeEvent.isComposing) return;
      const { key } = event;
      if (key === "ArrowDown" || key === "ArrowUp")
        setChosen(
          (index + (key === "ArrowDown" ? 1 : -1) + matches.length) %
            matches.length,
        );
      else if (key === "Escape") close();
      else if ((key === "Enter" || key === "Tab") && !event.shiftKey)
        pick(matches[index]!);
      else return;
      event.preventDefault();
    },
    // Once what was typed is in the field.
    onText: look,
    picker: (
      <Popover.Root
        onOpenChange={(next) => {
          if (!next) close();
        }}
        open={open}
      >
        <Popover.Portal>
          <Popover.Positioner
            align="start"
            anchor={() => field.current?.closest(".composer") ?? null}
            className="isolate z-50"
            side="top"
            sideOffset={6}
          >
            <Popover.Popup
              aria-label="Mention"
              className="mention-picker"
              finalFocus={false}
              id={list}
              initialFocus={false}
              render={<div role="listbox" />}
            >
              {shown.map((mention, at) => (
                // Pressed, it leaves the caret where it is; keys come from
                // the field.
                <div
                  aria-selected={at === index}
                  className="mention-option glow"
                  id={`${list}-${at}`}
                  key={mention.key}
                  onClick={() => pick(mention)}
                  onPointerDown={(event) => event.preventDefault()}
                  onPointerMove={() => setChosen(at)}
                  role="option"
                >
                  {mention.icon}
                  <span className="mention-name">{mention.name}</span>
                  {mention.detail ? (
                    <span className="mention-detail">{mention.detail}</span>
                  ) : null}
                </div>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    ),
  };
};
