import {
  Component,
  Fragment,
  Suspense,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";

import {
  cardHold,
  featuresName,
  type Attachment,
  type Bot,
  type BotDetail,
  type Card,
  type Host,
  type Message,
} from "@wrkrsh/multibots-runtime";
import { serializeError } from "@wrkrsh/client-log";
import type { AppState } from "../shared/bridge";
import { readLink } from "../shared/links";
import type { Beside } from "./beside";
import { botKey, bridge, call, messageOf, refresh, useAppState } from "./data";
import type {
  AlwaysProps,
  BotMenuProps,
  Action,
  BotGroup,
  CardProps,
  ComposerProps,
  DetailsTab,
  DialogProps,
  FeatureBot,
  FeaturePane,
  FilesLook,
  FilesProps,
  LibraryItem,
  PaneProps,
  SettingsProps,
  SidebarProps,
  WindowFeature,
} from "./feature";
import { features } from "./features";
import { CardAction, CardFrame } from "./bots/CardFrame";
import { FileCard } from "./bots/FileCard";
import { Markdown } from "./messages/Markdown";
import { openPane } from "./open";
import { windowActions } from "./shell/actions";
import { Hint } from "./shell/Hint";
import { toastError } from "./shell/Toasts";
import { MenuItem } from "./ui/menu";

// The features' places in the window (./feature.ts): each drawn where it
// belongs, and one that fails left out, with the rest of the window as it
// was.

const looks = new Map<
  string,
  { feature: string; Look: ComponentType<CardProps> }
>();
for (const feature of features)
  for (const [kind, Look] of Object.entries(feature.cards ?? {}))
    looks.set(kind, {
      feature: feature.name,
      Look: Look as unknown as ComponentType<CardProps>,
    });
const fileLooks = features.flatMap(({ files }) => (files ? [files] : []));
// How a link on a line of its own in a bot's message looks.
export const linkLook = features.find(({ link }) => link)?.link;
const libraries = features.flatMap(({ library }) => (library ? [library] : []));
const sections = features.flatMap(({ details = [], name }) =>
  details.map((section, index) => ({ ...section, key: `${name}:${index}` })),
);
const withScreen = features.filter(({ screen }) => screen);
const withComposer = features.filter(({ composer }) => composer);
const withSettings = features.filter(({ settings }) => settings);
const withSidebar = features.filter(({ sidebar }) => sidebar);
const withMark = features.filter(({ mark }) => mark);
const withMenu = features.filter(({ menu }) => menu);
const withPane = features.filter(({ pane }) => pane);
const mentioned = features.flatMap(({ mentions }) => mentions ?? []);
const finders = features.flatMap(({ found }) => found ?? []);
const withButton = withPane.filter(({ pane }) => pane!.Icon);
const withCreate = withPane.filter(({ create }) => create);
const always = features.filter(({ Always }) => Always);
const links = new Map<string, NonNullable<WindowFeature["links"]>[string]>();
for (const feature of features)
  for (const [name, follow] of Object.entries(feature.links ?? {})) {
    if (links.has(name)) throw new Error(`Two features have the link ${name}.`);
    links.set(name, follow);
  }
const withBots = features.flatMap(({ bots, name }) =>
  bots ? { bots, name } : [],
);
const dialogs = features.flatMap(({ dialogs = [], name }) =>
  dialogs.map((dialog, index) => ({ ...dialog, key: `${name}:${index}` })),
);
const bars = features.filter(({ conversation }) => conversation);
const groupings = features.flatMap(({ useGroups }) => useGroups ?? []);

// The runtime hears what this window can do, as it tells windows what it can:
// one of before features has nowhere to hear it.
void bridge
  .windowCan([featuresName, ...features.map(({ name }) => name)])
  .catch(() => {});

// A feature's part of the window: nothing until it is loaded, and its
// `fallback` once it failed, which goes to the log.
class Part extends Component<
  { children: ReactNode; fallback?: ReactNode; loading?: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override componentDidCatch(error: unknown) {
    bridge.reportError(serializeError(error));
  }
  override render() {
    const { children, fallback = null, loading = null } = this.props;
    return this.state.failed ? (
      fallback
    ) : (
      <Suspense fallback={loading}>{children}</Suspense>
    );
  }
}

// A card as plain words: one of a kind this window has no look for, or whose
// look failed. One that waits says what it takes to answer it.
const CardText = ({ card }: { card: Card }) =>
  card.state === "waiting" ? (
    <CardFrame
      actions={
        <CardAction
          deciding={false}
          hold="Update Multibots on this computer to answer this."
          onClick={() => {}}
        >
          Answer
        </CardAction>
      }
    >
      {card.text}
    </CardFrame>
  ) : (
    <div className="agent-bubble">
      <Markdown text={card.text} />
    </div>
  );

const FeatureCard = ({
  bot,
  card,
  feature,
  Look,
  message,
}: {
  bot: Bot;
  card: Card;
  feature: string;
  Look: ComponentType<CardProps>;
  message: Message;
}) => {
  const hosts = useAppState()?.hosts ?? [];
  const [deciding, setDeciding] = useState(false);
  // The card says what the user chose only once its server has it.
  const decide = async (choice: string, input?: unknown) => {
    setDeciding(true);
    try {
      await call({
        botId: bot.id,
        cardId: card.id,
        choice,
        input,
        messageId: message.id,
        type: "card.decide",
      });
    } catch (error) {
      toastError(messageOf(error));
    }
    await refresh(botKey(bot.id));
    setDeciding(false);
  };
  return (
    <Part
      fallback={<CardText card={card} />}
      loading={<CardFrame>{card.text}</CardFrame>}
    >
      <Look
        bot={bot}
        card={card}
        decide={(choice, input) => void decide(choice, input)}
        deciding={deciding}
        hold={cardHold(feature, bot, hosts)}
        message={message}
      />
    </Part>
  );
};

// A message's cards, each as its kind draws it.
export const MessageCards = ({
  bot,
  cards,
  message,
}: {
  bot: Bot;
  cards: Card[];
  message: Message;
}) =>
  cards.map((card) => {
    const look = looks.get(card.kind);
    return look ? (
      <FeatureCard
        bot={bot}
        card={card}
        feature={look.feature}
        key={card.id}
        Look={look.Look}
        message={message}
      />
    ) : (
      <CardText card={card} key={card.id} />
    );
  });

// What `@` offers in a bot's composer, of every feature; the features stay
// the same for as long as the window is open, and so do their hooks.
export const useOffered = (bot: Bot) =>
  mentioned.flatMap((mentions) => mentions(bot));

// What the search palette finds of the features' own, of every feature; as
// `useOffered`, their hooks stay the same.
export const useFound: NonNullable<WindowFeature["found"]> = (query, at) =>
  finders.flatMap((find) => find(query, at));

// The features' buttons in a bot's composer.
export const ComposerButtons = (props: ComposerProps) =>
  withComposer.map(({ composer: Button, name }) => (
    <Part key={name}>{Button ? <Button {...props} /> : null}</Part>
  ));
const lookOf = (file: Attachment) => fileLooks.find(({ takes }) => takes(file));

// The files of a message by what draws them, in order; one no feature takes,
// by none.
const byLook = (files: Attachment[]) => {
  const groups: { files: Attachment[]; look: FilesLook | undefined }[] = [];
  for (const file of files) {
    const look = lookOf(file);
    const last = groups.at(-1);
    if (last && last.look === look) last.files.push(file);
    else groups.push({ files: [file], look });
  }
  return groups;
};

const FileCards = ({ bot, files }: FilesProps) =>
  files.map((file) => (
    <FileCard bot={bot} file={file} key={file.path || file.name} />
  ));

// A message's files, each as the feature that takes its type draws it.
export const MessageFiles = ({ files, ...message }: FilesProps) => (
  <div className="message-files">
    {byLook(files).map(({ files: group, look }, index) => {
      const cards = <FileCards files={group} {...message} />;
      return look ? (
        <Part fallback={cards} key={index}>
          <look.Files files={group} {...message} />
        </Part>
      ) : (
        <Fragment key={index}>{cards}</Fragment>
      );
    })}
  </div>
);

// What the features that draw a message's files do with them, in its menu.
export const FilesMenu = ({ files, ...message }: FilesProps) =>
  fileLooks.map((look, index) => {
    const taken = files.filter((file) => lookOf(file) === look);
    return look.Menu && taken.length ? (
      <Part key={index}>
        <look.Menu files={taken} {...message} />
      </Part>
    ) : null;
  });

// Opens a file as the feature that draws its type does; null when none does.
export const openerOf = (file: Attachment) =>
  fileLooks.find(({ takes }) => takes(file))?.open ?? null;

// What brings the files of the user's messages to a bot, on a server with the
// feature that does.
export const sendsFiles = (bot: Bot, hosts: Host[]) =>
  features.find(({ carries, name }) => carries && !cardHold(name, bot, hosts))
    ?.carries ?? null;

// What the features add to a bot's library, one feature's after another's.
export const LibraryItems = ({
  children,
  from = libraries,
  items = [],
  ...of
}: {
  bot: Bot;
  children: (items: LibraryItem[]) => ReactNode;
  detail: BotDetail;
  from?: typeof libraries;
  items?: LibraryItem[];
}) => {
  const [next, ...rest] = from;
  return next ? (
    <ItemsOf {...of} from={rest} items={items} library={next}>
      {children}
    </ItemsOf>
  ) : (
    children(items)
  );
};
const ItemsOf = ({
  items,
  library,
  ...rest
}: Required<Parameters<typeof LibraryItems>[0]> & {
  library: (typeof libraries)[number];
}) => (
  <LibraryItems
    {...rest}
    items={[
      ...items,
      ...library.useItems({ bot: rest.bot, detail: rest.detail }),
    ]}
  />
);

// The features' sections under a tab of a bot's details, or over it.
export const DetailsSections = ({
  first = false,
  tab,
  ...bot
}: {
  first?: boolean;
  bot: Bot;
  detail: BotDetail;
  host: Host;
  tab: DetailsTab;
}) =>
  sections.map(({ Section, first: over = false, key, tab: under }) =>
    under === tab && over === first ? (
      <Part key={key}>
        <Section {...bot} />
      </Part>
    ) : null,
  );

// What the features add to a bot's live screen.
export const ScreenParts = (bot: { bot: Bot; detail: BotDetail; host: Host }) =>
  withScreen.map(({ name, screen: Screen }) => (
    <Part key={name}>{Screen ? <Screen {...bot} /> : null}</Part>
  ));

export const SettingsSections = (props: SettingsProps) =>
  withSettings.map(({ name, settings: Section }) => (
    <Part key={name}>{Section ? <Section {...props} /> : null}</Part>
  ));

// What a bot that answers a feature is doing (`Bot.workingOn`).
export const WorkingOn = ({ bot }: { bot: Bot }) => {
  const [feature, ...about] = bot.workingOn?.split(":") ?? [];
  const Working = features.find(({ name }) => name === feature)?.working;
  return Working ? (
    <Part>
      <Working about={about.join(":")} bot={bot} />
    </Part>
  ) : null;
};

export const BotMarks = ({
  bot,
  inCard = false,
}: {
  bot: Bot;
  inCard?: boolean;
}) =>
  withMark.map(({ name, mark: Mark }) => (
    <Part key={name}>{Mark ? <Mark bot={bot} inCard={inCard} /> : null}</Part>
  ));

export const BotMenuItems = (props: BotMenuProps) =>
  withMenu.map(({ name, menu: Items }) => (
    <Part key={name}>{Items ? <Items {...props} /> : null}</Part>
  ));

// A feature's panel beside a bot's conversation.
export const BesidePanel = ({
  beside,
  bot,
  onClose,
}: {
  beside: Beside;
  bot: Bot;
  onClose: () => void;
}) => {
  const Panel = features.find(({ name }) => name === beside.feature)?.beside;
  return Panel ? (
    <Part key={`${bot.id}:${beside.feature}:${beside.input}`}>
      <Panel bot={bot} input={beside.input} onClose={onClose} />
    </Part>
  ) : null;
};

// The bots of the features' own, each with its feature's parts for one; the
// features stay the same for as long as the window is open, and so do their
// hooks.
export type ListedBot = FeatureBot & {
  parts: NonNullable<WindowFeature["bots"]>;
};
export const useFeatureBots = () => {
  const each = withBots.map(({ bots, name }) => ({
    bots: bots.use(),
    name,
    parts: bots,
  }));
  return {
    bots: each.flatMap(({ bots, parts }) =>
      (bots ?? []).map((bot): ListedBot => ({ ...bot, parts })),
    ),
    // Whether it may be one of theirs yet to be known.
    coming: (botId: string) =>
      each.some(({ bots, name }) => !bots && botId.startsWith(`${name}-`)),
  };
};

export const FeatureBotDetails = ({
  bot: { bot, parts },
  onClose,
}: {
  bot: ListedBot;
  onClose: () => void;
}) => (
  <Part>
    <parts.Details bot={bot} onClose={onClose} />
  </Part>
);

export const FeatureBotCorner = ({
  bot: {
    bot,
    parts: { Corner },
  },
}: {
  bot: ListedBot;
}) => <Part>{Corner ? <Corner bot={bot} /> : null}</Part>;

// A feature's page, as the window names it, and the feature and place a name
// says.
const paneOf = (name: string, place?: string | null): FeaturePane =>
  `feature:${name}${place ? `:${place}` : ""}`;
const placeOf = (pane: string | null) => {
  const [kind, name, ...place] = pane?.split(":") ?? [];
  return kind === "feature" ? { name, place: place.join(":") || null } : null;
};
type OnPane = (pane: FeaturePane | null) => void;
const goer =
  (name: string, onPane: OnPane): PaneProps["onPlace"] =>
  (place) =>
    onPane(place === undefined ? null : paneOf(name, place));

export const SidebarSections = ({
  onPane,
  pane,
  ...props
}: Omit<SidebarProps, "onPlace" | "place"> & {
  onPane: OnPane;
  pane: string | null;
}) => {
  const at = placeOf(pane);
  return withSidebar.map(({ name, sidebar: Section }) => (
    <Part key={name}>
      {Section ? (
        <Section
          {...props}
          onPlace={goer(name, onPane)}
          place={at?.name === name ? at.place : undefined}
        />
      ) : null}
    </Part>
  ));
};

// The features' pages in the sidebar's New menu.
export const CreateItems = ({ onPane }: { onPane: OnPane }) =>
  withCreate.map(({ create, name }) => (
    <MenuItem key={name} onClick={() => onPane(paneOf(name))}>
      {create}
    </MenuItem>
  ));

// The features' dialogs in the sidebar's New menu, and the one picked, which
// is loaded by then.
export const DialogItems = ({
  hosts,
  onPick,
}: {
  hosts: Host[];
  onPick: (key: string) => void;
}) =>
  dialogs.map(({ hold, key, label }) => (
    <MenuItem hold={hold(hosts)} key={key} onClick={() => onPick(key)}>
      {label}
    </MenuItem>
  ));
export const FeatureDialog = ({
  picked,
  ...dialog
}: DialogProps & { picked: string }) => {
  const Dialog = dialogs.find(({ key }) => key === picked)?.Dialog;
  return Dialog ? (
    <Part key={picked}>
      <Dialog {...dialog} />
    </Part>
  ) : null;
};

// How the features group the bots in the sidebar. Which have groups is the
// same for the window's life, so each one's hook is called in its turn.
export const useGroups = (): BotGroup[] =>
  // oxlint-disable-next-line react-hooks/rules-of-hooks
  groupings.flatMap((useGrouping) => useGrouping());

// What they draw over the top of a conversation.
export const ConversationBars = (props: {
  bot: Bot;
  detail: BotDetail | undefined;
  messages: RefObject<HTMLElement | null>;
}) =>
  bars.map(({ conversation: Bar, name }) => (
    <Part key={name}>{Bar ? <Bar {...props} /> : null}</Part>
  ));

// All the window does at a keystroke or from the palette: its own actions,
// the features', and opening each one's page.
export const actions: Action[] = [
  ...windowActions,
  ...features.flatMap(({ actions: own = [] }) => own),
  ...withButton.flatMap(({ name, pane }): Action[] =>
    pane
      ? [
          {
            Icon: pane.Icon,
            id: `pane.${name}`,
            label: pane.label,
            palette: true,
            run: () => openPane(paneOf(name)),
          },
        ]
      : [],
  ),
];

// The buttons that open the features' pages, at the foot of the sidebar.
export const PaneButtons = ({ pane }: { pane: string | null }) =>
  withButton.map(({ name, pane: page }) =>
    page?.Icon ? (
      <Hint key={name} label={page.label}>
        <button
          aria-current={placeOf(pane)?.name === name ? "page" : undefined}
          aria-label={page.label}
          className="icon-button sidebar-round"
          onClick={() => openPane(paneOf(name))}
          type="button"
        >
          <page.Icon aria-hidden size={16} strokeWidth={1.5} />
        </button>
      </Hint>
    ) : null,
  );

// A feature's page, in place of a conversation, and what is beside it; null
// for a page of no feature's, and for one with nothing beside it.
export const featurePane = (
  pane: string | null,
  state: AppState,
  onPane: OnPane,
  details: { onClose: () => void; onOpen: () => void },
) => {
  const at = placeOf(pane);
  const found = withPane.find(({ name }) => name === at?.name);
  if (!at || !found) return null;
  const { Details, Pane } = found.pane!;
  const props = { onPlace: goer(found.name, onPane), place: at.place, state };
  return {
    details:
      Details && at.place ? (
        <Part key={pane}>
          <Details {...props} onClose={details.onClose} />
        </Part>
      ) : null,
    page: (
      <Part key={pane}>
        <Pane {...props} onOpenDetails={details.onOpen} />
      </Part>
    ),
  };
};

// The features' parts with no place of their own.
export const AlwaysParts = (props: AlwaysProps) =>
  always.map(({ Always, name }) => (
    <Part key={name}>{Always ? <Always {...props} /> : null}</Part>
  ));

// Does what a link opened from outside the app says, as its feature has it.
export const openLink = (
  link: string,
  app: Parameters<NonNullable<WindowFeature["links"]>[string]>[1],
) => {
  const asked = readLink(link);
  const follow = asked && links.get(asked.name);
  if (!follow) {
    toastError("Multibots can't open that link. It may take an update.");
    return;
  }
  try {
    follow(asked.params, app);
  } catch (error) {
    console.error(`The link ${asked.name} failed:`, error);
    toastError("Multibots couldn't open that link.");
  }
};
