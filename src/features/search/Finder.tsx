import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useMemo, useState, type RefObject } from "react";

import type { Bot, BotDetail } from "@wrkrsh/multibots-runtime";
import { lineWith, wordsPattern } from "../../shared/features/search";
import { composing } from "../bots/composing";
import { messageElement } from "../messages/MessageActions";
import { openMessage } from "../open";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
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
          : (node as Element).matches(".message-bar-track, .message-reactions")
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

const Field = ({
  bot,
  detail,
  messages,
}: {
  bot: Bot;
  detail: BotDetail | undefined;
  messages: RefObject<HTMLElement | null>;
}) => {
  const [words, setWords] = useState("");
  // Which of the messages with them is shown, counted from the newest.
  const [shown, setShown] = useState(0);
  const said = detail?.messages;
  const found = useMemo(() => {
    const word = words.trim() ? wordsPattern(words.trim()) : null;
    const looked = word && { in: (text: string) => word.test(text) };
    return {
      ids: looked
        ? (said ?? [])
            .flatMap((message) => (lineWith(message, looked) ? message.id : []))
            .reverse()
        : [],
      word,
    };
  }, [said, words]);
  const { ids } = found;
  const nth = Math.min(shown, ids.length - 1);
  const now = ids[nth];

  // Lights them where they are drawn, and again as others are.
  useEffect(() => {
    const element = messages.current!;
    const light = () => {
      const places = found.word
        ? placesOf(found.word, element)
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
  }, [found, messages, now]);
  useEffect(() => {
    if (!now) return;
    const element = messageElement(now);
    // Of those not drawn, the conversation draws the ones about it.
    if (!element) return openMessage(bot.id, now);
    const scroller = messages.current!.parentElement!;
    const place =
      (found.word &&
        placesOf(found.word, element.parentElement!).get(now))?.[0] ?? element;
    const { bottom, top } = place.getBoundingClientRect();
    const seen = scroller.getBoundingClientRect();
    // Clear of what floats over the conversation's top, and its fades.
    if (top < seen.top + 110 || bottom > seen.bottom - 30)
      scroller.scrollTop += top - seen.top - seen.height / 2;
  }, [found, messages, now]);

  const step = (by: number) =>
    ids.length && setShown((nth + by + ids.length) % ids.length);
  const close = () => {
    finding.set(null);
    composing()?.focus();
  };
  return (
    <div className="finder" role="search">
      <input
        aria-label="Find in this chat"
        autoFocus
        className="finder-field"
        onChange={(event) => {
          setWords(event.currentTarget.value);
          setShown(0);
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
      <Hint label="Older" shortcut="↩" side="bottom">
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
      <Hint label="Newer" shortcut="⇧↩" side="bottom">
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
  return open ? <Field bot={bot} detail={detail} messages={messages} /> : null;
};
