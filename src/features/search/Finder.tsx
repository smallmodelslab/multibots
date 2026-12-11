import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useMemo, useState, type RefObject } from "react";

import { cn } from "@/lib/utils";
import type { Bot, BotDetail, Message } from "@wrkrsh/multibots-runtime";
import { lineWith, matcher, wordsPattern } from "../../shared/features/search";
import { composing } from "../bots/composing";
import { messageElement } from "../messages/MessageActions";
import { openMessage } from "../open";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { usePresence } from "../shell/usePresence";
import { finding } from "./open";

// Where some words are in the messages that are drawn, by the message's id:
// what the reader sees of each, across its bold and linked parts, and none of
// the buttons over it.
const placesOf = (words: RegExp, messages: HTMLElement) => {
  const pattern = new RegExp(words, "gi");
  const places = new Map<string, Range[]>();
  for (const message of messages.querySelectorAll<HTMLElement>(
    "[data-message-id]",
  )) {
    const ranges: Range[] = [];
    const texts: { node: Node; from: number }[] = [];
    let all = "";
    const walker = document.createTreeWalker(
      message,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      (node) =>
        node.nodeType === Node.TEXT_NODE
          ? NodeFilter.FILTER_ACCEPT
          : (node as Element).matches(
                ".message-bar-track, .message-reactions, .card-head",
              )
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP,
    );
    while (walker.nextNode()) {
      texts.push({ from: all.length, node: walker.currentNode });
      all += walker.currentNode.nodeValue ?? "";
    }
    for (const match of all.matchAll(pattern)) {
      // The text each end is in.
      const of = (at: number) => texts.findLast(({ from }) => from <= at)!;
      const start = of(match.index);
      const last = match.index + match[0].length;
      const end = of(last - 1);
      const range = document.createRange();
      range.setStart(start.node, match.index - start.from);
      range.setEnd(end.node, last - end.from);
      ranges.push(range);
    }
    if (ranges.length) places.set(message.dataset.messageId!, ranges);
  }
  return places;
};

// The messages with some words, the newest first.
const look = (said: Message[] | undefined, words: string) => {
  const each = matcher(words);
  const word = each && wordsPattern(words.trim());
  return {
    ids: each
      ? (said ?? [])
          .flatMap((message) =>
            word!.test(lineWith(message, each) ?? "") ? message.id : [],
          )
          .reverse()
      : [],
    word,
  };
};

const Field = ({
  bot,
  detail,
  leaving,
  messages,
}: {
  bot: Bot;
  leaving: boolean;
  detail: BotDetail | undefined;
  messages: RefObject<HTMLElement | null>;
}) => {
  const [words, setWords] = useState("");
  // The message shown, by its id: the newest with the words, then those
  // stepped to.
  const [shown, setShown] = useState<string | null>(null);
  const said = detail?.messages;
  const { ids, word } = useMemo(() => look(said, words), [said, words]);
  const nth = Math.max(0, shown ? ids.indexOf(shown) : 0);
  const now = ids[nth];

  // Lights them where they are drawn, and again as others are.
  useEffect(() => {
    const element = messages.current!;
    const light = () => {
      const places = word
        ? placesOf(word, element)
        : new Map<string, Range[]>();
      CSS.highlights.set(
        "finder",
        new Highlight(...[...places.values()].flat()),
      );
      CSS.highlights.set(
        "finder-now",
        new Highlight(...((now && places.get(now)) || [])),
      );
    };
    light();
    const observer = new MutationObserver(light);
    observer.observe(element, { childList: true });
    return () => {
      observer.disconnect();
      CSS.highlights.delete("finder");
      CSS.highlights.delete("finder-now");
    };
  }, [messages, now, said, word]);
  // Goes to a message when it is asked for, and stays wherever the reader goes
  // from there.
  const show = (id: string | undefined, of: RegExp | null) => {
    setShown(id ?? null);
    if (!id) return;
    const element = messageElement(id);
    // Of those not drawn, the conversation draws the ones about it.
    if (!element) return openMessage(bot.id, id);
    const scroller = messages.current!.parentElement!;
    const place =
      (of && placesOf(of, element.parentElement!).get(id)?.[0]) ?? element;
    const { bottom, top } = place.getBoundingClientRect();
    const seen = scroller.getBoundingClientRect();
    // Clear of what floats over the conversation's top, and its fades.
    if (top < seen.top + 110 || bottom > seen.bottom - 30)
      scroller.scrollTop += top - seen.top - seen.height / 2;
  };
  const step = (by: number) =>
    ids.length && show(ids[(nth + by + ids.length) % ids.length], word);
  const hold = ids.length
    ? null
    : words.trim()
      ? "No message here has that"
      : "Write what to find first";
  const close = () => {
    finding.set(null);
    composing()?.focus();
  };
  return (
    <div
      className={cn("finder", leaving && "is-leaving")}
      inert={leaving}
      role="search"
    >
      <input
        aria-label="Find in this chat"
        autoFocus
        className="finder-field"
        onChange={(event) => {
          const next = event.currentTarget.value;
          const found = look(said, next);
          setWords(next);
          show(found.ids[0], found.word);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
          else if (event.key === "Enter" && !event.nativeEvent.isComposing)
            step(event.shiftKey ? -1 : 1);
          else return;
          event.preventDefault();
        }}
        placeholder="Find in this chat"
        value={words}
      />
      <span className="finder-count" role="status">
        {words.trim()
          ? ids.length
            ? `${nth + 1} of ${ids.length}`
            : "None"
          : null}
      </span>
      <div className="finder-steps">
        <Hint
          label={hold ?? "Older"}
          shortcut={hold ? undefined : "↩"}
          side="bottom"
        >
          <button
            aria-disabled={!ids.length || undefined}
            aria-label="Older"
            className="icon-button"
            onClick={() => step(1)}
            type="button"
          >
            <ChevronUp aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
        <Hint
          label={hold ?? "Newer"}
          shortcut={hold ? undefined : "⇧↩"}
          side="bottom"
        >
          <button
            aria-disabled={!ids.length || undefined}
            aria-label="Newer"
            className="icon-button"
            onClick={() => step(-1)}
            type="button"
          >
            <ChevronDown aria-hidden size={16} strokeWidth={1.5} />
          </button>
        </Hint>
        <Hint label="Close" shortcut="Esc" side="bottom">
          <button
            aria-label="Close"
            className="icon-button"
            onClick={close}
            type="button"
          >
            <CloseIcon />
          </button>
        </Hint>
      </div>
    </div>
  );
};

// Finds words in the chat on screen, over its top: the newest first, then
// older ones.
export const Finder = ({
  bot,
  detail,
  messages,
}: {
  bot: Bot;
  detail: BotDetail | undefined;
  messages: RefObject<HTMLElement | null>;
}) => {
  const open = finding.use() === bot.id;
  // Leaving the chat ends it.
  useEffect(
    () => () => {
      if (finding.get() === bot.id) finding.set(null);
    },
    [bot.id],
  );
  const { leaving, there } = usePresence(open);
  return there ? (
    <Field bot={bot} detail={detail} leaving={leaving} messages={messages} />
  ) : null;
};
