import { laterSeen, type SeenBots } from "../attention";

// Notifications: whether a bot's are on, and how far the user has seen each
// bot, kept for all their computers, so each shows the same and none tells
// them what they saw on another.

// What is kept of a bot: its switch, once it was turned, and when; and how
// far its conversation was seen.
type Kept = { on?: boolean; at?: number; seen?: SeenBots[string] };
export type NotificationsKept = { [botId: string]: Kept };

// A bot's are on until it is turned off.
export const notifies = (kept: NotificationsKept, botId: string) =>
  kept[botId]?.on !== false;

// How far each bot was seen, as it is kept, and back.
export const keptSeen = (seen: SeenBots): NotificationsKept =>
  Object.fromEntries(
    Object.entries(seen).map(([botId, each]) => [botId, { seen: each }]),
  );
export const seenOf = (kept: NotificationsKept): SeenBots =>
  Object.fromEntries(
    Object.entries(kept).flatMap(([botId, { seen }]) =>
      seen ? [[botId, seen]] : [],
    ),
  );

// What is kept with what is later of the other; itself when none is.
export const withLater = (
  kept: NotificationsKept,
  other: NotificationsKept,
): NotificationsKept => {
  let made = kept;
  for (const [botId, theirs] of Object.entries(other)) {
    const ours = kept[botId];
    const turned = theirs.at !== undefined && theirs.at > (ours?.at ?? -1);
    const saw = theirs.seen && laterSeen(theirs.seen, ours?.seen);
    if (turned || saw)
      made = {
        ...made,
        [botId]: {
          ...ours,
          ...(turned && { at: theirs.at, on: theirs.on }),
          ...(saw && { seen: theirs.seen }),
        },
      };
  }
  return made;
};

// All are about every bot, answered by any server at once, not in the turn
// of the bot they name.
export type NotificationsCommands = {
  get: { input: null; result: NotificationsKept };
  turn: { input: { botId: string; on: boolean }; result: null };
  see: { input: SeenBots; result: null };
};

// What the window asks of the app itself (src/main/features).
export type NotificationsApp = {
  // The bot whose conversation is on screen, by id.
  shows: (botId: string | null) => void;
  // What the window saw of the bots, told to the user's servers once they are
  // at this computer: a window left open sees what nobody does.
  saw: (seen: SeenBots) => void;
};
