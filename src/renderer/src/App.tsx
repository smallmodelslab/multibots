import { useEffect, useRef, useState, type CSSProperties } from "react";

import { followPointerLight } from "@wrkrsh/glow/pointer";
import { arrange } from "@/features/bots/arrange";
import { Conversation } from "@/features/bots/Conversation";
import { Details } from "@/features/bots/Details";
import { markRead } from "@/features/bots/seen";
import { Sidebar } from "@/features/bots/Sidebar";
import { followVoiceChat } from "@/features/bots/voiceChat";
import { showBeside, useBeside } from "@/features/beside";
import {
  bridge,
  useAppState,
  useBots,
  useBotsFailure,
  useRuntime,
} from "@/features/data";
import type { ActionAt } from "@/features/feature";
import { followChannel } from "@/features/flags";
import {
  closeDetails,
  openBot,
  openDetails,
  openPane,
  startAt,
  usePlace,
} from "@/features/open";
import { Plugins } from "@/features/plugins/Plugins";
import { Settings } from "@/features/settings/Settings";
import {
  actions,
  AlwaysParts,
  BesidePanel,
  FeatureBotDetails,
  featurePane,
  openLink,
  useFeatureBots,
  useGroups,
} from "@/features/slots";
import { useShortcuts } from "@/features/shell/shortcuts";
import {
  SidebarResizer,
  useSidebarLayout,
} from "@/features/shell/SidebarControls";
import { Contained, failedToShow } from "@/features/shell/Contained";
import { RuntimeNotice, RuntimeScreen } from "@/features/shell/RuntimeScreen";
import { Toasts } from "@/features/shell/Toasts";
import { Confirmations } from "@/features/ui/confirm";

// The window as Grok Bot lays it out, with no bar along the top: the bots
// down the left, the chosen one's conversation, and its details beside it.
export const App = () => {
  const runtime = useRuntime();
  const state = useAppState();
  const bots = useBots();
  useEffect(() => followVoiceChat(bots), [bots]);
  const others = useFeatureBots();
  const layout = useSidebarLayout();
  const { botId, details, pane } = usePlace();
  const all = bots && [...bots, ...others.bots.map((each) => each.bot)];
  const arranged = arrange(all ?? [], useGroups());

  useEffect(() => followPointerLight(document), []);
  // A link opened before the bots are known waits for them.
  const [link, setLink] = useState<string | null>(null);
  useEffect(() => bridge.onLink(setLink), []);
  const channel = state?.channel;
  useEffect(() => {
    if (channel) followChannel(channel);
  }, [channel]);
  // The release works once it shows the runtime's state and the bots, or why
  // they couldn't be had, all of it: a part that failed to show then is
  // caught before this runs. What keeps the runtime from answering is
  // outside it, and says nothing of it.
  const botsFailure = useBotsFailure();
  const drawn = Boolean(state) && (bots !== null || botsFailure !== null);
  useEffect(() => {
    if (drawn && !failedToShow()) window.multibots.ready();
  }, [drawn]);

  const self = state?.hosts[0];
  const bot =
    all?.find(({ id }) => id === botId) ??
    (botId && others.coming(botId)
      ? null
      : (arranged.order[0] ?? all?.[0] ?? null));
  const shownId = bot?.id;
  useEffect(() => {
    if (shownId) startAt(shownId);
  }, [shownId]);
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
  // With less motion the column doesn't move, so no transition ends to let
  // go of it: it goes at once.
  else if (
    !beside &&
    closing.beside &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    setClosing({ beside: null, botId: undefined });

  useEffect(() => {
    if (!link || !bots) return;
    setLink(null);
    openLink(link, { bot, bots });
  }, [bot, bots, link]);

  const onFeature = state
    ? featurePane(pane, state, openPane, {
        onClose: closeDetails,
        onOpen: () => openDetails(),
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

  const at: ActionAt = {
    bot: shown,
    bots: all ?? [],
    hosts: state?.hosts ?? [],
    order: arranged.order,
  };
  useShortcuts(actions, at);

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
        layout.compact && "is-compact",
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
        <Contained>
          <Sidebar
            active={bot}
            arranged={arranged}
            at={at}
            bots={bots}
            compact={layout.compact}
            hosts={state.hosts}
            listed={others.bots}
            pane={pane}
            chatgptSignedIn={state.chatgpt.signedIn}
            grokSignedIn={state.grok.signedIn}
            update={state.update}
            user={state.user}
          />
        </Contained>
      </div>
      <main className="main">
        <Toasts />
        <RuntimeNotice status={runtime} />
        <Contained key={pane ?? bot?.id ?? ""}>
          {pane === "settings" ? (
            <Settings onSelect={({ id }) => openBot(id)} state={state} />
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
                openDetails();
              }}
              onSettings={() => openPane("settings")}
              other={other}
            />
          ) : null}
        </Contained>
      </main>
      <div className="details-slot" inert={!shownDetails && !shownBeside}>
        <Contained key={pane ?? bot?.id ?? ""}>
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
                onClose={closeDetails}
              />
            ) : bot && host ? (
              <Details
                bot={bot}
                host={host}
                key={bot.id}
                onClose={closeDetails}
              />
            ) : null)}
        </Contained>
      </div>
      <AlwaysParts at={at} bots={bots} hosts={state.hosts} shown={shown} />
      <Confirmations />
      <SidebarResizer
        onResize={layout.resize}
        onResizing={layout.setResizing}
      />
    </div>
  );
};
