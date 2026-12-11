import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { Message } from "@wrkrsh/multibots-runtime";
import { messageElement } from "../messages/MessageActions";
import { messageShown, pointAt, useMessageAsked } from "../open";

// How many messages are drawn at first, and how many more each time the
// reader nears the first or the last of them.
const part = 100;
const near = 1200;

// Where the reader is in a bot's chat. Of a long one only a part is drawn:
// its newest messages, those about one opened from elsewhere, such as a
// search, and what the reader scrolls on to. It stays at the newest while the
// reader is there, whatever makes it taller.
export const useReading = (
  botId: string,
  messages: Pick<Message, "id">[] | undefined,
) => {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // How far it was scrolled.
  const was = useRef(0);
  const count = messages?.length ?? 0;
  // By their place in the chat; `to` is null for up to the newest, and
  // `from` until the reader goes anywhere, moving on a part at a time.
  const [drawn, setDrawn] = useState<{
    from: number | null;
    to: number | null;
  }>({ from: null, to: null });
  const from = drawn.from ?? Math.max(0, (Math.floor(count / part) - 1) * part);
  const { to } = drawn;

  // The first message in sight and where it is, which what is drawn above it
  // doesn't move.
  const held = useRef<{ element: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    const { element, top } = held.current ?? {};
    held.current = null;
    const scrolled = scroller.current!;
    if (atEnd.current) scrolled.scrollTop = scrolled.scrollHeight;
    else if (element?.isConnected)
      scrolled.scrollTop += element.getBoundingClientRect().top - top!;
  }, [from, to]);

  useEffect(() => {
    const element = scroller.current!;
    element.scrollTop = element.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const { clientHeight, scrollHeight, scrollTop } = scroller.current!;
    const left = scrollHeight - scrollTop - clientHeight;
    // Only going back leaves the newest: what just came puts them further off
    // too, until it is scrolled to.
    if (left < 48) atEnd.current = to === null;
    else if (scrollTop < was.current) atEnd.current = false;
    was.current = scrollTop;
    // What is being read stays drawn, however many more come.
    if (!atEnd.current && drawn.from === null) setDrawn({ from, to });
    if (scrollTop < near && from > 0 && !held.current) {
      const seen = scroller.current!.getBoundingClientRect().top;
      const element = [
        ...content.current!.querySelectorAll("[data-message-id]"),
      ].find((each) => each.getBoundingClientRect().bottom > seen);
      if (element)
        held.current = { element, top: element.getBoundingClientRect().top };
      setDrawn({ from: Math.max(0, from - part), to });
    } else if (left < near && to !== null)
      setDrawn({ from, to: to + part < count ? to + part : null });
  };

  const toNewest = useCallback(() => {
    atEnd.current = true;
    setDrawn({ from: null, to: null });
  }, []);

  // A message opened from elsewhere, once it is here.
  const asked = useMessageAsked(botId);
  useEffect(() => {
    if (!asked || !messages) return;
    const at = messages.findIndex(({ id }) => id === asked.id);
    if (at < 0) return;
    const first = Math.max(0, at - part / 2);
    const last = at + part / 2;
    const isDrawn = at >= from && at < (to ?? Infinity);
    // With enough drawn about it that going there draws no more.
    if (!isDrawn || first < from - part / 4) {
      setDrawn({
        from: first,
        to: isDrawn ? to : last < messages.length ? last : null,
      });
      return;
    }
    atEnd.current = false;
    const element = messageElement(asked.id);
    if (element) pointAt(element, asked.behavior);
    messageShown();
  }, [asked, from, messages, to]);

  return { content, from, onScroll, scroller, to, toNewest };
};
