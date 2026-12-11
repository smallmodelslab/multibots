import { lazy, useEffect } from "react";

import { can } from "@wrkrsh/multibots-runtime";
import { unread } from "../../shared/attention";
import {
  seenOf,
  type NotificationsApp,
  type NotificationsCommands,
} from "../../shared/features/notifications";
import { webLink } from "../../shared/links";
import { markRead, markUnread, takeSeen, useSeen } from "../bots/seen";
import { writeTo } from "../compose";
import { bridge, featureClient } from "../data";
import type { AlwaysProps, WindowFeature } from "../feature";
import { openBot } from "../open";
import { toastError } from "../shell/Toasts";
import { MenuItem } from "../ui/menu";

const name = "notifications";
export const notifications = featureClient<NotificationsCommands>(name);

// The longest message a link puts in the box.
const longest = 1_000;

const app = <K extends keyof NotificationsApp>(
  command: K,
  input: Parameters<NotificationsApp[K]>[0],
) => void bridge.appFeature(name, command, input).catch(() => {});

// What the user saw on their other computers, once a server keeps it.
const Elsewhere = () => {
  const kept = notifications.use("get", null);
  useEffect(() => {
    if (kept) takeSeen(seenOf(kept));
  }, [kept]);
  return null;
};

// Tells the app which conversation is on screen, so it isn't notified of,
// and what the window saw.
const Following = ({ hosts, shown }: AlwaysProps) => {
  const id = shown?.id ?? null;
  useEffect(() => app("shows", id), [id]);
  const seen = useSeen();
  useEffect(() => app("saw", seen), [seen]);
  return hosts.some((host) => host.server && can(host, name)) ? (
    <Elsewhere />
  ) : null;
};

const BotItems: NonNullable<WindowFeature["menu"]> = ({ bot }) => {
  const seen = useSeen()[bot.id];
  return (
    <>
      {unread(bot, seen) ? (
        <MenuItem onClick={() => markRead(bot)}>Mark as read</MenuItem>
      ) : (
        <MenuItem onClick={() => markUnread(bot)}>Mark as unread</MenuItem>
      )}
      <MenuItem
        onClick={() =>
          void navigator.clipboard
            .writeText(webLink({ id: bot.id }))
            .catch(() => toastError("The link couldn't be copied."))
        }
      >
        Copy link
      </MenuItem>
    </>
  );
};

export const notificationsWindow: WindowFeature = {
  Always: Following,
  details: [
    {
      Section: lazy(() => import("./NotificationsSection")),
      tab: "details",
    },
  ],
  links: {
    // A bot's chat, with a message in the box for the user to send. Without
    // an id, the one the window shows.
    prompt: (params, { bot, bots }) => {
      const id = params.get("id");
      const to = id ? bots.find((each) => each.id === id) : bot;
      if (!to) {
        toastError(
          id
            ? "That link's bot isn't one of yours, or was deleted."
            : "That link is for a bot, and you have none yet.",
        );
        return;
      }
      openBot(to.id);
      const text = params.get("text")?.slice(0, longest).trim();
      if (text && !writeTo(to.id, text))
        toastError(
          `You have an unsent message to ${to.name}, so the link's text wasn't added.`,
        );
    },
  },
  menu: BotItems,
  name,
};
