import {
  EllipsisIcon,
  GlobeIcon,
  LayoutGridIcon,
  NotebookTextIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { bytes } from "@/lib/utils";
import {
  cardHold,
  fileType,
  type Attachment,
  type Bot,
  type BotDetail,
} from "@wrkrsh/multibots-runtime";
import { attachedIn } from "../../shared/features/library";
import { daysAgo } from "../../shared/preview";
import { featureKey } from "../../shared/store";
import { Section } from "../bots/Section";
import { bridge, messageOf, patch, refresh, useAppState } from "../data";
import { useRevealAsked } from "../open";
import type { LibraryItem } from "../feature";
import { Hint, Overflowing } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { LibraryItems, openerOf } from "../slots";
import { Button } from "../ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import { Tabs } from "../ui/tabs";
import { library } from "./client";
import { FileMark } from "./FileCard";
import { linksOf, placeOf } from "./links";
import { botFile, useViewer, type Viewed } from "./viewing";

// What a bot made and sent, newest first, what the user pinned over the rest
// (Grok Bot's Library).

type Type = LibraryItem["type"] | "media" | "link" | "file";
type Item = Omit<LibraryItem, "type"> & {
  type: Type;
  icon: ReactNode;
  // A short fact about it.
  about?: string;
};

const filters = [
  ["all", "All"],
  ["page", "Pages"],
  ["media", "Media"],
  ["link", "Links"],
  ["file", "Files"],
  ["app", "Apps"],
  ["pinned", "Pinned"],
] as const satisfies [Type | "all" | "pinned", string][];
type Filter = (typeof filters)[number][0];

const icon = { size: 16, strokeWidth: 1.5 };
const act = (done: Promise<unknown>) =>
  void done.catch((error: unknown) => toastError(messageOf(error)));

const isMedia = ({ type }: Attachment) => /^(?:image|video)\//.test(type);

// The bot's own files and links, as the library lists them.
const ownItems = (
  bot: Bot,
  detail: BotDetail,
  view: (file: Viewed) => void,
): Item[] => {
  // What the user sent is theirs, until the bot sends it back.
  const sent = new Set(
    detail.messages.flatMap(({ files = [] }) => files.map(({ path }) => path)),
  );
  const files = detail.files
    .filter(({ path }) => !path.startsWith(attachedIn) || sent.has(path))
    .map(({ modifiedAt, path, size }) => ({
      changed: modifiedAt,
      file: {
        name: path.slice(path.lastIndexOf("/") + 1),
        path,
        size,
        type: fileType(path),
      },
    }));
  const media = files.map(({ file }) => file).filter(isMedia);
  return [
    ...files.map(({ changed, file }): Item => {
      const opener = openerOf(file);
      const viewed = botFile(bot, file, changed);
      const open = () => view(viewed);
      return {
        about: bytes(file.size),
        at: changed,
        icon: (
          <FileMark
            file={file}
            url={bridge.fileUrl(bot.id, file.path, changed)}
          />
        ),
        id: `file:${file.path}`,
        menu: (
          <>
            <MenuItem onClick={() => act(viewed.open!())}>
              Open in its app
            </MenuItem>
            <MenuItem onClick={() => act(viewed.save())}>Save…</MenuItem>
          </>
        ),
        name: file.name,
        open: !opener
          ? open
          : isMedia(file)
            ? () => opener(bot, media, media.indexOf(file))
            : () => opener(bot, [file], 0),
        type: isMedia(file) ? "media" : "file",
      };
    }),
    ...linksOf(detail.messages).map(({ at, name, url }): Item => ({
      about:
        name === placeOf(url)
          ? undefined
          : new URL(url).hostname.replace(/^www\./, ""),
      at,
      icon: <GlobeIcon {...icon} />,
      id: `link:${url}`,
      name,
      open: () => window.open(url, "_blank", "noreferrer"),
      type: "link",
    })),
  ];
};

const Row = ({
  hold,
  item: { about, icon: shown, id, mark, menu, name, open },
  onPin,
  pinned,
}: {
  // Why it can't be pinned, or null when it can.
  hold: string | null;
  item: Item;
  onPin: (id: string, pinned: boolean) => void;
  pinned: boolean;
}) => (
  <li className="library-row" data-reveal={id}>
    <button className="details-row glow" onClick={open} type="button">
      <span aria-hidden="true" className="library-mark">
        {shown}
      </span>
      <Overflowing className="min-w-0 truncate">{name}</Overflowing>
      {mark}
      {about ? <span className="library-about">{about}</span> : null}
    </button>
    <Menu>
      <MenuTrigger
        aria-label={`More actions for ${name}`}
        className="icon-button library-more"
      >
        <EllipsisIcon aria-hidden size={16} />
      </MenuTrigger>
      <MenuContent align="end">
        <Hint label={hold} side="left">
          <MenuItem
            aria-disabled={hold !== null || undefined}
            closeOnClick={hold === null}
            onClick={() => {
              if (hold === null) onPin(id, !pinned);
            }}
          >
            {pinned ? "Unpin" : "Pin"}
          </MenuItem>
        </Hint>
        {menu}
      </MenuContent>
    </Menu>
  </li>
);

// A heading's items, five at a time.
const step = 5;
const Group = ({
  items,
  title,
  ...row
}: {
  items: Item[];
  title: string;
} & Omit<Parameters<typeof Row>[0], "item">) => {
  const [shown, setShown] = useState(step);
  // Down to one searched for, which shows once drawn.
  const asked = useRevealAsked();
  const at = items.findIndex(({ id }) => id === asked);
  if (at >= shown) setShown(Math.ceil((at + 1) / step) * step);
  return (
    <Section title={title}>
      <ul className="library-rows">
        {items.slice(0, shown).map((item) => (
          <Row item={item} key={item.id} {...row} />
        ))}
      </ul>
      {items.length > shown ? (
        <Button
          className="-ml-2 self-start px-2"
          onClick={() => setShown(shown + step)}
          size="sm"
          variant="ghost"
        >
          Show more
        </Button>
      ) : null}
    </Section>
  );
};

const Listed = ({ bot, items }: { bot: Bot; items: Item[] }) => {
  const hosts = useAppState()?.hosts ?? [];
  const hold = cardHold("library", bot, hosts);
  const kept = library.use("pins", null, bot.id);
  const settled = library.useSettled("pins", null, bot.id);
  const [filter, setFilter] = useState<Filter>("all");
  const asked = useRevealAsked();
  const isPinned = ({ id }: Item) => kept?.includes(id) ?? false;
  const onPin = (id: string, pinned: boolean) => {
    // Shown at once, ahead of its server.
    const key = featureKey("library", "pins", bot.id);
    patch<string[]>(key, (ids) =>
      pinned ? [id, ...ids] : ids.filter((each) => each !== id),
    );
    library.call("pin", { id, pinned }, bot.id).catch((error: unknown) => {
      void refresh(key);
      toastError(messageOf(error));
    });
  };
  if (!items.length)
    return (
      <p className="m-0 text-muted-foreground">
        What {bot.name} makes and sends you shows here.
      </p>
    );
  // Known first, so no row moves up to Pinned.
  if (!settled && hold === null) return null;
  const has = (each: Filter) =>
    each === "all" ||
    (each === "pinned"
      ? items.some(isPinned)
      : items.some(({ type }) => type === each));
  const there = filters.filter(([each]) => has(each));
  // The last of a kind went while it alone was shown.
  if (!has(filter)) setFilter("all");
  const on = has(filter) ? filter : "all";
  const of = items
    .filter(
      (item) =>
        on === "all" || (on === "pinned" ? isPinned(item) : item.type === on),
    )
    .toSorted((a, b) => b.at - a.at);
  // One searched for, which the filter on hides.
  if (
    on !== "all" &&
    items.some(({ id }) => id === asked) &&
    !of.some(({ id }) => id === asked)
  )
    setFilter("all");
  const now = Date.now();
  const rest = of.filter((item) => !isPinned(item));
  const within = (from: number, to: number) =>
    rest.filter(({ at }) => {
      const days = daysAgo(at, now);
      return days >= from && days < to;
    });
  const groups: [title: string, items: Item[], pinned: boolean][] = [
    ["Pinned", of.filter(isPinned), true],
    ["Today", within(-Infinity, 1), false],
    ["This week", within(1, 7), false],
    ["Older", within(7, Infinity), false],
  ];
  return (
    <>
      {there.length > 2 ? (
        <Tabs
          className="library-filters"
          onChange={setFilter}
          tabs={there}
          value={on}
        />
      ) : null}
      {groups.map(([title, inIt, pinned]) =>
        inIt.length ? (
          <Group
            hold={hold}
            items={inIt}
            key={`${on}:${title}`}
            onPin={onPin}
            pinned={pinned}
            title={title}
          />
        ) : null,
      )}
    </>
  );
};

const Library = ({ bot, detail }: { bot: Bot; detail: BotDetail }) => {
  const { view, viewer } = useViewer();
  // Its links are read from all it said, so only as that changes.
  const own = useMemo(
    () => ownItems(bot, detail, view),
    // oxlint-disable-next-line react/exhaustive-deps
    [bot.id, detail.files, detail.messages],
  );
  return (
    <>
      <LibraryItems bot={bot} detail={detail}>
        {(added) => (
          <Listed
            bot={bot}
            items={[
              ...own,
              ...added.map((item): Item => ({
                ...item,
                icon:
                  item.type === "app" ? (
                    <LayoutGridIcon {...icon} />
                  ) : (
                    <NotebookTextIcon {...icon} />
                  ),
              })),
            ]}
          />
        )}
      </LibraryItems>
      {viewer}
    </>
  );
};
export default Library;
