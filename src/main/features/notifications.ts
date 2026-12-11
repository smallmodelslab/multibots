import { app, Notification, powerMonitor } from "electron";

import type { Bot } from "@wrkrsh/multibots-runtime";
import {
  unread,
  usingScreen,
  waits,
  type SeenBots,
} from "../../shared/attention";
import {
  keptSeen,
  notifies,
  seenOf,
  withLater,
  type NotificationsApp,
  type NotificationsKept,
} from "../../shared/features/notifications";
import { linkTo } from "../../shared/links";
import { botPreview } from "../../shared/preview";
import type { AppFeature } from "../feature";

// Tells the user, on the computer they are at, when a bot has answered or
// waits for them: a system notification that opens the bot, unless its
// conversation is on screen in front of them, they saw it on another
// computer, or they turned the bot's off. Every open app hears of every bot,
// whichever server runs it, so each tells once.

const name = "notifications";
// How long the computer is left alone before the user isn't at it, and how
// often it is looked whether they are back while something waits for them.
const awaySeconds = 120;
const backMs = 5_000;
// A bot that asks something goes on with its run; one still running this long
// after is told of at once, rather than with its answer.
const askedMs = 10_000;
// What another computer of theirs has in front of them is told of here first:
// it has this long to say they saw it.
const seenMs = 1_000;
// Changes to the bots come in bursts.
const burstMs = 150;

// A system that can't say counts as used.
const atComputer = () =>
  ["active", "unknown"].includes(powerMonitor.getSystemIdleState(awaySeconds));

// What a window saw that it knows when of. One of before it kept that
// (`at` 0) is the window's own: which of two is later can't be told.
const dated = (saw: SeenBots | null) =>
  keptSeen(
    Object.fromEntries(
      Object.entries(saw ?? {}).filter(([, { at }]) => at > 0),
    ),
  );

export const notifications: AppFeature = {
  name,
  start: (host) => {
    // Windows shows those of an app it knows by its shortcut's name for it
    // (`appId`, electron-builder.config.mjs).
    if (process.platform === "win32" && app.isPackaged)
      app.setAppUserModelId("com.multibots");
    let bots: Bot[] = [];
    let kept: NotificationsKept = {};
    let shown: string | null = null;
    // When a bot last used this computer's screen: its clicks and keys count
    // as the user's, who may be nowhere near.
    let used = -Infinity;
    // What each bot last said and how much of it waited, when last looked:
    // what came before the app first looked is no news.
    const known = new Map<string, { last?: string; waits: number }>();
    // The bots with news to tell: when one asked something, and when there was
    // nothing more to wait for from it. `again` is what it asks once more
    // without a word, as of a draft that couldn't be sent: its message may be
    // seen, so it is news until nothing waits.
    const news = new Map<
      string,
      { again: boolean; asked: number | null; ready: number | null }
    >();
    const posted = new Map<
      string,
      { again: boolean; notification: Notification }
    >();
    // What the window saw, once it says, and whether the servers are being
    // told.
    let saw: SeenBots | null = null;
    let telling = false;

    const withdraw = (botId: string) => {
      const each = posted.get(botId);
      posted.delete(botId);
      each?.notification.close();
    };

    const post = (bot: Bot, again: boolean) => {
      withdraw(bot.id);
      const asks = waits(bot).join(". ");
      const said = botPreview(bot).slice(0, 300);
      const subtitled = process.platform === "darwin";
      const notification = new Notification({
        body: subtitled || !asks ? said : `${asks}\n${said}`,
        ...(subtitled && asks && { subtitle: asks }),
        title: bot.name,
      });
      const forget = () => {
        if (posted.get(bot.id)?.notification === notification)
          posted.delete(bot.id);
      };
      notification.on("click", () => {
        forget();
        host.open(linkTo("prompt", { id: bot.id }));
      });
      // One Windows took off the screen is still in its notification center,
      // to click or withdraw.
      notification.on("close", ({ reason }) => {
        if (reason !== "timedOut") forget();
      });
      notification.on("failed", (_event, error) => {
        forget();
        host.error("A notification couldn't be shown.", { error });
      });
      posted.set(bot.id, { again, notification });
      notification.show();
    };

    const inFront = (bot: Bot) =>
      shown === bot.id && Boolean(host.window()?.isFocused());

    let timer: ReturnType<typeof setTimeout> | null = null;
    // Tells what there is to tell, and looks again later for what must wait.
    const tell = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const here = Date.now() - used > awaySeconds * 1_000 && atComputer();
      let again = Infinity;
      if (withLater(kept, dated(saw)) !== kept) {
        if (here) void tellServers();
        else again = backMs;
      }
      const seen = here ? withLater(kept, keptSeen(saw ?? {})) : kept;
      const over = (bot: Bot, asksAgain: boolean) =>
        inFront(bot) ||
        (asksAgain ? !waits(bot).length : !unread(bot, seen[bot.id]?.seen));
      const listed = new Set(bots.map(({ id }) => id));
      for (const botId of [...news.keys(), ...posted.keys()])
        if (!listed.has(botId)) {
          news.delete(botId);
          withdraw(botId);
        }
      for (const bot of bots) {
        const told = posted.get(bot.id);
        if (told && over(bot, told.again)) withdraw(bot.id);
        const fresh = news.get(bot.id);
        if (!fresh) continue;
        // In a voice chat, they hear it.
        if (bot.call || over(bot, fresh.again) || !notifies(kept, bot.id)) {
          news.delete(bot.id);
          continue;
        }
        // At work in a group chat, it has said here what it had to.
        if (bot.working && !bot.workingOn) {
          if (fresh.asked === null) continue;
          const left = fresh.asked + askedMs - Date.now();
          if (left > 0) {
            again = Math.min(again, left);
            continue;
          }
        }
        if (!here) {
          again = Math.min(again, backMs);
          continue;
        }
        fresh.ready ??= Date.now();
        const left = fresh.ready + seenMs - Date.now();
        if (left > 0) {
          again = Math.min(again, left);
          continue;
        }
        news.delete(bot.id);
        post(bot, fresh.again);
      }
      if (again < Infinity) timer = setTimeout(tell, again);
      // As the sidebar marks them, once the window says what it saw.
      if (saw)
        app.setBadgeCount(
          bots.filter(
            (bot) => waits(bot).length || unread(bot, seen[bot.id]?.seen),
          ).length,
        );
    };

    // Tells the servers what the window saw; what they can't be told now
    // waits for the next change.
    const tellServers = async () => {
      const told = saw;
      if (telling || !told) return;
      telling = true;
      try {
        await host.call({
          feature: name,
          input: seenOf(dated(told)),
          name: "see",
          type: "feature",
        });
        kept = withLater(kept, dated(told));
      } catch {
        return;
      } finally {
        telling = false;
      }
      if (saw !== told) tell();
    };

    let looking: Promise<void> | null = null;
    // Which is to be read again: the bots, or what is kept of them.
    const stale = { bots: false, kept: false };
    const look = async () => {
      while (stale.bots || stale.kept) {
        await new Promise((wait) => setTimeout(wait, burstMs));
        if (stale.kept) {
          stale.kept = false;
          // With no server that keeps it, every bot's are on.
          kept = await (
            host.call({
              feature: name,
              name: "get",
              type: "feature",
            }) as Promise<NotificationsKept>
          ).catch(() => kept);
        }
        if (stale.bots) {
          stale.bots = false;
          bots = await host.call({ type: "bots.list" });
          const self = host.hosts().find((each) => each.self)?.id;
          for (const bot of bots) {
            if (bot.server === self && bot.working === usingScreen)
              used = Date.now();
            const before = known.get(bot.id);
            const now = {
              last: bot.last?.id,
              waits: (bot.drafts ?? 0) + (bot.waiting ?? 0),
            };
            known.set(bot.id, now);
            if (!before) continue;
            if (now.waits > before.waits)
              news.set(bot.id, {
                again:
                  now.last === before.last && news.get(bot.id)?.again !== false,
                asked: Date.now(),
                ready: null,
              });
            // What another bot wrote to it is for it to answer.
            else if (now.last !== before.last && !bot.last?.from)
              news.set(bot.id, {
                asked: null,
                ready: null,
                ...news.get(bot.id),
                again: false,
              });
          }
        }
        tell();
      }
    };
    host.onChange(({ botId, feature, whiteboard }) => {
      if (whiteboard || (feature && feature !== name)) return;
      if (feature || !botId) stale.kept = true;
      if (!feature) stale.bots = true;
      // What fails, as with no server online, is read again when one is.
      looking ??= look()
        .catch(() => {})
        .finally(() => {
          looking = null;
        });
    });

    return {
      saw: (seen) => {
        saw = seen;
        tell();
      },
      shows: (botId) => {
        shown = botId;
        tell();
      },
    } satisfies NotificationsApp;
  },
};
