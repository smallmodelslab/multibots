import { Dialog } from "@base-ui/react/dialog";
import {
  ChevronDown,
  Clock,
  Link,
  Search,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { cn } from "@/lib/utils";
import {
  marked,
  matcher,
  type Matcher,
  type SearchCommands,
  type SearchResult,
} from "../../shared/features/search";
import { listTime } from "../../shared/preview";
import { BotAvatar } from "../bots/BotAvatar";
import { focusComposer } from "../bots/composing";
import { featureClient, messageOf } from "../data";
import type { ActionAt } from "../feature";
import { openBot } from "../open";
import { FileIcon } from "../shell/icons";
import { keysLabel } from "../shell/shortcuts";
import { actions, useFound } from "../slots";
import { searching } from "./open";

const client = featureClient<SearchCommands>("search");

// How long the user stops typing before the chats are searched.
const settledMs = 60;

type Answer = {
  query: string;
  result: SearchResult | null;
  failure: string | null;
};

// What the chats have of what is searched for: what they had of the words
// before, until they answer.
const useAnswer = (query: string) => {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [looking, setLooking] = useState(false);
  const now = useRef(query);
  useEffect(() => {
    now.current = query;
    setLooking(false);
    if (!query) return setAnswer(null);
    const timer = setTimeout(() => {
      const settle = (next: Omit<Answer, "query">) =>
        now.current === query && setAnswer({ query, ...next });
      client.call("find", { query }).then(
        (result) => settle({ failure: null, result }),
        (error: unknown) => settle({ failure: messageOf(error), result: null }),
      );
    }, settledMs);
    return () => clearTimeout(timer);
  }, [query]);
  const older = () => {
    const before = answer?.result;
    if (!before || looking || answer.query !== query) return;
    setLooking(true);
    client
      .call("older", { query, reached: before.reached })
      .then(
        ({ links, messages, reached }) => {
          if (now.current !== query) return;
          const had = new Set(
            before.links.map(({ botId, url }) => `${botId} ${url}`),
          );
          setAnswer({
            failure: null,
            query,
            result: {
              ...before,
              links: [
                ...before.links,
                ...links.filter(
                  ({ botId, url }) => !had.has(`${botId} ${url}`),
                ),
              ],
              messages: [...before.messages, ...messages],
              reached,
            },
          });
        },
        (error: unknown) =>
          now.current === query &&
          setAnswer({ failure: messageOf(error), query, result: before }),
      )
      .finally(() => now.current === query && setLooking(false));
  };
  return { answer, looking, older };
};

// Text with the words that were searched for in it marked.
const Marked = ({ found, text }: { found: Matcher | null; text: string }) =>
  found
    ? marked(text, found).map(({ found: on, text: part }, index) =>
        on ? <mark key={index}>{part}</mark> : part,
      )
    : text;

const Glyph = ({ Icon }: { Icon: LucideIcon }) => (
  <Icon aria-hidden size={16} strokeWidth={1.5} />
);

type Row = {
  key: string;
  // Its kind, which heads the first of it.
  group: string;
  icon: ReactNode;
  title: ReactNode;
  // Under its title.
  detail?: ReactNode;
  // At its end.
  aside?: string | null;
  // It stays open.
  stays?: boolean;
  hold?: string | null;
  run: () => void;
};

// How many of a kind show until the rest are asked for, so each kind has its
// place on the first page of them.
const shownOf: Record<string, number> = {
  Files: 3,
  Links: 3,
  Messages: 5,
  Routines: 3,
};

const nameOfFile = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const PaletteList = ({ at }: { at: ActionAt }) => {
  const [text, setText] = useState("");
  const query = text.trim();
  const found = matcher(query);
  const { answer, looking, older } = useAnswer(query);
  const result = answer?.result ?? null;
  const [chosen, setChosen] = useState(0);
  const [entered, setEntered] = useState<string | null>(null);
  const [whole, setWhole] = useState<string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const now = Date.now();
  const botOf = (botId: string) => at.bots.find((bot) => bot.id === botId);

  // The bots as the sidebar has them, then the hidden ones that match, those
  // whose name starts with what was typed first.
  const starts = ({ name }: Bot) =>
    Number(found!.words.some((word) => name.search(word) === 0));
  const bots = found
    ? [...new Set([...at.order, ...at.bots])]
        .filter(({ name }) => found.in(name))
        .sort((a, b) => starts(b) - starts(a))
    : at.order;
  // And what the features have beside them, such as group chats.
  const featured = useFound(found, at);

  const inChat = (
    group: "Files" | "Links" | "Messages" | "Routines",
    items: {
      botId: string;
      key: string;
      row: (bot: Bot) => Omit<Row, "group" | "key">;
    }[],
  ): Row[] => {
    const all = items.flatMap(({ botId, key, row }): Row[] => {
      const bot = botOf(botId);
      return bot ? [{ group, key: `${group}:${key}`, ...row(bot) }] : [];
    });
    if (whole.includes(group) || all.length <= shownOf[group]!) return all;
    return [
      ...all.slice(0, shownOf[group]),
      {
        group,
        icon: <Glyph Icon={ChevronDown} />,
        key: `${group}:more`,
        run: () => setWhole([...whole, group]),
        stays: true,
        title: `Show more ${group.toLowerCase()}`,
      },
    ];
  };
  const messages = inChat(
    "Messages",
    (result?.messages ?? []).map((message) => ({
      botId: message.botId,
      key: `${message.botId}:${message.messageId}`,
      row: (bot) => ({
        aside: listTime(message.at, now),
        detail: <Marked found={found} text={message.text} />,
        icon: <BotAvatar bot={bot} size={24} />,
        run: () => openBot(bot.id, { messageId: message.messageId! }),
        title: message.from
          ? `${message.from} to ${bot.name}`
          : message.to
            ? `${bot.name} to ${message.to}`
            : message.role === "user"
              ? `You to ${bot.name}`
              : bot.name,
      }),
    })),
  );
  const canLookOlder =
    result !== null &&
    answer?.query === query &&
    (result.reached.messages !== null || result.reached.links !== null);

  const rows: Row[] = [
    ...bots.map((bot): Row => ({
      group: "Bots",
      icon: <BotAvatar bot={bot} size={24} />,
      key: `bot:${bot.id}`,
      run: () => openBot(bot.id),
      title: <Marked found={found} text={bot.name} />,
    })),
    ...featured.map(({ detail, group, icon, key, name, run }): Row => ({
      detail,
      group,
      icon,
      key: `${group}:${key}`,
      run,
      title: <Marked found={found} text={name} />,
    })),
    ...actions
      .filter(({ label, palette, run }) =>
        palette && run ? !found || found.in(label) : false,
      )
      .map(({ hold, Icon, id: action, keys, label, run }): Row => ({
        aside: keys?.[0] ? keysLabel(keys[0]) : null,
        group: "Actions",
        hold: hold?.(at) ?? null,
        icon: Icon ? <Glyph Icon={Icon} /> : null,
        key: `action:${action}`,
        run: () => run!(at, 0),
        title: <Marked found={found} text={label} />,
      })),
    ...messages,
    // Where the older ones it finds will be.
    ...(canLookOlder && !messages.at(-1)?.stays
      ? [
          {
            aside: looking ? "Searching" : "Searched recent messages",
            group: "Messages",
            icon: <Glyph Icon={Search} />,
            key: "older",
            run: () => {
              setWhole([...whole, "Messages"]);
              older();
            },
            stays: true,
            title: "Search older",
          } satisfies Row,
        ]
      : []),
    ...inChat(
      "Files",
      (result?.files ?? []).map((file) => ({
        botId: file.botId,
        key: `${file.botId}:${file.path}`,
        row: (bot) => ({
          aside: listTime(file.at, now),
          detail: bot.name,
          icon: <FileIcon />,
          run: () =>
            openBot(bot.id, {
              messageId: file.messageId ?? undefined,
              reveal: `file:${file.path}`,
              tab: "library",
            }),
          title: (
            <Marked
              found={found}
              text={
                found?.in(nameOfFile(file.path))
                  ? nameOfFile(file.path)
                  : file.path
              }
            />
          ),
        }),
      })),
    ),
    ...inChat(
      "Links",
      (result?.links ?? []).map((link) => ({
        botId: link.botId,
        key: `${link.botId}:${link.url}`,
        row: (bot) => ({
          aside: listTime(link.at, now),
          detail: link.title ? (
            <Marked found={found} text={link.url.replace(/^https?:\/\//, "")} />
          ) : (
            bot.name
          ),
          icon: <Glyph Icon={Link} />,
          run: () => openBot(bot.id, { messageId: link.messageId! }),
          title: (
            <Marked
              found={found}
              text={link.title ?? link.url.replace(/^https?:\/\//, "")}
            />
          ),
        }),
      })),
    ),
    ...inChat(
      "Routines",
      (result?.routines ?? []).map((routine) => ({
        botId: routine.botId,
        key: `${routine.botId}:${routine.id}`,
        row: (bot) => ({
          detail: bot.name,
          icon: <Glyph Icon={Clock} />,
          run: () =>
            openBot(bot.id, {
              reveal: `routine:${routine.id}`,
              tab: "details",
            }),
          title: <Marked found={found} text={routine.title} />,
        }),
      })),
    ),
  ];
  const current = Math.min(chosen, rows.length - 1);

  const choose = (next: number) => {
    setChosen(next);
    list.current
      ?.querySelector(`[data-row="${next}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const take = (row: Row | undefined) => {
    if (!row || row.hold) return;
    if (!row.stays) searching.set(false);
    row.run();
  };
  // What the chats have is still of the words before: Enter waits for what
  // they have of these.
  const stale = query !== "" && answer?.query !== query;
  // All but what the chats answer with is known here.
  const isHere = (row: Row | undefined) =>
    row !== undefined && !(row.group in shownOf);
  const enter = useEffectEvent(() => {
    setEntered(null);
    take(rows[0]);
  });
  useEffect(() => {
    if (entered !== null && entered === query && !stale) enter();
  }, [entered, query, stale]);
  return (
    <>
      <input
        aria-activedescendant={rows.length ? `${id}-${current}` : undefined}
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-expanded
        aria-label="Search"
        autoFocus
        className="palette-field"
        onChange={(event) => {
          setText(event.currentTarget.value);
          setChosen(0);
          setEntered(null);
          setWhole([]);
          if (list.current) list.current.scrollTop = 0;
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const step = event.key === "ArrowDown" ? 1 : -1;
            if (rows.length)
              choose((current + step + rows.length) % rows.length);
          } else if (event.key === "Enter") {
            if (stale && current <= 0 && !isHere(rows[0])) setEntered(query);
            else take(rows[current]);
          } else if (
            event.key.toLowerCase() === "k" &&
            (event.metaKey || event.ctrlKey)
          )
            // It has the focus while it closes, too.
            searching.set(!searching.get());
          else return;
          event.preventDefault();
        }}
        placeholder="Search bots, messages, files, links and routines"
        role="combobox"
        spellCheck={false}
        value={text}
      />
      <div className="palette-list" id={`${id}-list`} ref={list} role="listbox">
        {rows.map((row, index) => (
          <div key={row.key} role="presentation">
            {row.group !== rows[index - 1]?.group ? (
              <div className="palette-group">{row.group}</div>
            ) : null}
            <div
              aria-disabled={row.hold ? true : undefined}
              aria-selected={index === current}
              className={cn("palette-row", row.detail && "is-tall")}
              data-row={index}
              id={`${id}-${index}`}
              onClick={() => take(row)}
              onPointerMove={() => index !== current && setChosen(index)}
              role="option"
            >
              <span className="palette-icon">{row.icon}</span>
              <span className="palette-text">
                <span className="palette-title">{row.title}</span>
                {row.detail ? (
                  <span className="palette-detail">{row.detail}</span>
                ) : null}
              </span>
              {(row.hold ?? row.aside) ? (
                <span className="palette-aside">{row.hold ?? row.aside}</span>
              ) : null}
            </div>
          </div>
        ))}
        {answer?.failure ? (
          <p className="palette-note" role="status">
            {answer.failure}
          </p>
        ) : !rows.length && answer?.query === query ? (
          <p className="palette-note" role="status">
            Nothing found
          </p>
        ) : null}
      </div>
    </>
  );
};

// Search over everything: the bots, what the window can do, and across every
// chat the messages, files, links and routines, each opened where it is.
const Palette = ({ at }: { at: ActionAt }) => {
  const open = searching.use();
  // Anew each time, even opened again before it was gone.
  const [was, setWas] = useState({ open, times: 0 });
  if (was.open !== open) setWas({ open, times: was.times + (open ? 1 : 0) });
  return (
    <Dialog.Root onOpenChange={searching.set} open={open}>
      <Dialog.Portal>
        <Dialog.Backdrop className="palette-backdrop" />
        <Dialog.Viewport className="palette-viewport">
          <Dialog.Popup className="palette" finalFocus={focusComposer}>
            <Dialog.Title className="sr-only">Search</Dialog.Title>
            <PaletteList at={at} key={was.times} />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default Palette;
