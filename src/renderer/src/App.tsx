import { useEffect, useRef, useState, type CSSProperties } from "react";

import { followPointerLight } from "@wrkrsh/glow/pointer";
import { Conversation } from "@/features/bots/Conversation";
import { Details } from "@/features/bots/Details";
import { markRead } from "@/features/bots/seen";
import { type Pane, Sidebar } from "@/features/bots/Sidebar";
import { followVoiceChat } from "@/features/bots/voiceChat";
import { showBeside, useBeside } from "@/features/beside";
import { bridge, useAppState, useBots, useRuntime } from "@/features/data";
import { followChannel } from "@/features/flags";
import { onOpenBot } from "@/features/open";
import { Plugins } from "@/features/plugins/Plugins";
import { Settings } from "@/features/settings/Settings";
import {
  AlwaysParts,
  BesidePanel,
  FeatureBotDetails,
  featurePane,
  openLink,
  useFeatureBots,
} from "@/features/slots";
import {
  SidebarResizer,
  useSidebarLayout,
} from "@/features/shell/SidebarControls";
import { RuntimeNotice, RuntimeScreen } from "@/features/shell/RuntimeScreen";
import { Toasts } from "@/features/shell/Toasts";
import { Confirmations } from "@/features/ui/confirm";
import type { Bot } from "@wrkrsh/multibots-runtime";

type Chosen = Pick<Bot, "id">;

const remembered = <T,>(key: string, fallback: T): T => {
  try {
    const saved = localStorage.getItem(key);
    return saved === null ? fallback : (JSON.parse(saved) as T);
  } catch {
    return fallback;
  }
};

// The window as Grok Bot lays it out, with no bar along the top: the bots
// down the left, the chosen one's conversation, and its details beside it.
export const App = () => {
  const runtime = useRuntime();
  const state = useAppState();
  const bots = useBots();
  useEffect(() => followVoiceChat(bots), [bots]);
  const others = useFeatureBots();
  const layout = useSidebarLayout();
  const [chosen, setChosen] = useState<Chosen | null>(() =>
    remembered("openbots.chosen", null),
  );
  // A place of a feature's, such as a group chat, is come back to as a
  // conversation is.
  const [pane, setPane] = useState<Pane | null>(() =>
    remembered("openbots.place", null),
  );
  const [details, setDetails] = useState(() =>
    remembered("openbots.details", true),
  );

  const select = ({ id }: Pick<Bot, "id">) => {
    setChosen({ id });
    setPane(null);
  };
  useEffect(() => onOpenBot((id) => select({ id })), []);

  useEffect(() => followPointerLight(document), []);
  // A link opened before the bots are known waits for them.
  const [link, setLink] = useState<string | null>(null);
  useEffect(() => bridge.onLink(setLink), []);
  const channel = state?.channel;
  useEffect(() => {
    if (channel) followChannel(channel);
  }, [channel]);
  // The release works once it shows the runtime's state. What keeps the
  // runtime from answering is outside it, and says nothing of it.
  const drawn = Boolean(state);
  useEffect(() => {
    if (drawn) window.multibots.ready();
  }, [drawn]);
  useEffect(
    () => localStorage.setItem("openbots.chosen", JSON.stringify(chosen)),
    [chosen],
  );
  useEffect(
    () => localStorage.setItem("openbots.details", JSON.stringify(details)),
    [details],
  );
  useEffect(
    () =>
      localStorage.setItem(
        "openbots.place",
        JSON.stringify(pane?.startsWith("feature:") ? pane : null),
      ),
    [pane],
  );

  const self = state?.hosts[0];
  const all = bots && [...bots, ...others.bots.map((each) => each.bot)];
  const bot =
    all?.find((each) => each.id === chosen?.id) ??
    (chosen && others.coming(chosen.id)
      ? null
      : (all?.find((each) => each.pinnedAt !== null) ?? all?.[0] ?? null));
  const other = others.bots.find((each) => each.bot.id === bot?.id);
  const host = state?.hosts.find((each) => each.id === bot?.server);
  const beside = useBeside(bot?.id);
  // What was beside the conversation stays while its column closes.
  const [closing, setClosing] = useState<{
    beside: typeof beside;
    botId: string | undefined;
  }>({ beside: null, botId: undefined });
  if (beside && (closing.beside !== beside || closing.botId !== bot?.id))
    setClosing({ beside, botId: bot?.id });

  useEffect(() => {
    if (!link || !bots) return;
    setLink(null);
    openLink(link, { bot, bots });
  }, [bot, bots, link]);

  const onFeature = state
    ? featurePane(pane, state, setPane, {
        onClose: () => setDetails(false),
        onOpen: () => setDetails(true),
      })
    : null;
  // A page of a feature's this window no longer has is no page.
  const conversation = !pane || (!onFeature && pane.startsWith("feature:"));
  // Its conversation on screen, while the window has the user's attention,
  // means its newest message is seen: as each comes, and on coming to it, so
  // marking it unread meanwhile holds.
  const shown = conversation ? bot : null;
  const onScreen = useRef(shown);
  onScreen.current = shown;
  const newest = shown && `${shown.id} ${shown.last?.id}`;
  useEffect(() => {
    if (!newest) return;
    const see = () =>
      document.hasFocus() && onScreen.current && markRead(onScreen.current);
    see();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [newest]);

  // Until the runtime first answers; after, what the window showed stays as
  // the connection comes and goes.
  if (!state || !self) return <RuntimeScreen status={runtime} />;
  const mac = window.multibots.platform === "darwin";
  const shownBeside = Boolean(conversation && beside);
  const shownDetails = Boolean(
    details &&
    (conversation ? !beside && bot && (host || other) : onFeature?.details),
  );
  const panel =
    beside ??
    (!shownDetails && closing.botId === bot?.id ? closing.beside : null);
  return (
    <div
      className={[
        "app",
        mac && "is-mac",
        layout.resizing && "is-sidebar-resizing",
        shownDetails && "has-details",
        shownBeside && "has-beside",
      ]
        .filter(Boolean)
        .join(" ")}
      onTransitionEnd={({ currentTarget, target }) => {
        // Its columns', which the column beside the conversation is.
        if (target === currentTarget && !beside && closing.beside)
          setClosing({ beside: null, botId: undefined });
      }}
      style={{ "--sidebar-width": `${layout.width}px` } as CSSProperties}
    >
      <div className="sidebar-slot">
        <Sidebar
          active={bot}
          bots={bots}
          hosts={state.hosts}
          listed={others.bots}
          onPane={setPane}
          onSelect={select}
          pane={pane}
          signedIn={state.chatgpt.signedIn}
          update={state.update}
          user={state.user}
        />
      </div>
      <main className="main">
        <Toasts />
        <RuntimeNotice status={runtime} />
        {pane === "settings" ? (
          <Settings onSelect={select} state={state} />
        ) : pane === "plugins" ? (
          <Plugins state={state} />
        ) : onFeature ? (
          onFeature.page
        ) : bot ? (
          <Conversation
            bot={bot}
            host={host}
            key={bot.id}
            onOpenDetails={() => {
              showBeside(bot.id, null);
              setDetails(true);
            }}
            onSettings={() => setPane("settings")}
            other={other}
          />
        ) : null}
      </main>
      <div className="details-slot" inert={!shownDetails && !shownBeside}>
        {onFeature?.details ??
          (panel && bot ? (
            <BesidePanel
              beside={panel}
              bot={bot}
              onClose={() => showBeside(bot.id, null)}
            />
          ) : other ? (
            <FeatureBotDetails
              bot={other}
              key={other.bot.id}
              onClose={() => setDetails(false)}
            />
          ) : bot && host ? (
            <Details
              bot={bot}
              host={host}
              key={bot.id}
              onClose={() => setDetails(false)}
            />
          ) : null)}
      </div>
      <AlwaysParts bots={bots} hosts={state.hosts} shown={shown} />
      <Confirmations />
      <SidebarResizer
        onResize={layout.resize}
        onResizing={layout.setResizing}
      />
    </div>
  );
};
