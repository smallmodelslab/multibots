import { useEffect } from "react";

import {
  emptyRoster,
  mergeRosters,
  type Roster,
  type RosterCommands,
  type Section,
} from "../../shared/features/roster";
import { featureKey } from "../../shared/store";
import type { Bot } from "@wrkrsh/multibots-runtime";
import { pin } from "../bots/pin";
import { cell, rememberedCell } from "../cell";
import { featureClient, messageOf, patch, refresh } from "../data";
import { toastError } from "../shell/Toasts";

// How the user organised their bots, as the servers keep it, and changing it.

const client = featureClient<RosterCommands>("roster");
const key = featureKey("roster", "get", null, null);

// As it last was here, shown until a server answers, so no hidden bot shows
// while the window opens.
const known = rememberedCell<Roster>("multibots.roster", emptyRoster);

export const useRoster = () => {
  const kept = client.use("get", null);
  const before = known.use();
  useEffect(() => {
    if (kept) known.set(kept);
  }, [kept]);
  return kept ?? before;
};

// Shown at once, then kept by the servers.
const change = (changed: Partial<Roster>) => {
  known.set(mergeRosters(known.get(), changed));
  patch<Roster>(key, (kept) => mergeRosters(kept, changed));
  client.call("change", changed).catch((error: unknown) => {
    void refresh(key);
    toastError(messageOf(error));
  });
};

// Later than what it replaces, whichever computer's clock that was by.
const later = (entry: { at: number } | undefined) =>
  Math.max(Date.now(), (entry?.at ?? 0) + 1);

// The section whose name is being written.
export const naming = cell<string | null>(null);

// Moves a bot to a section, or with null to none. One that was pinned is
// taken down from the top, or it would stay there.
export const move = (bot: Bot, section: string | null, made?: Section) => {
  if (bot.pinnedAt !== null) pin(bot, false);
  change({
    moved: { [bot.id]: { at: later(known.get().moved[bot.id]), section } },
    ...(section && made && { sections: { [section]: made } }),
  });
};

export const moveToNew = (bot: Bot) => {
  const id = crypto.randomUUID();
  const at = Date.now();
  move(bot, id, { at, createdAt: at, name: "New section" });
  naming.set(id);
};

const changeSection = (id: string, to: { name: string } | { gone: true }) => {
  const section = known.get().sections[id];
  if (section)
    change({ sections: { [id]: { ...section, ...to, at: later(section) } } });
};
export const rename = (id: string, name: string) => changeSection(id, { name });
// Its bots go back to the list.
export const remove = (id: string) => changeSection(id, { gone: true });

export const hide = (botId: string, hidden: boolean) =>
  change({
    hidden: { [botId]: { at: later(known.get().hidden[botId]), hidden } },
  });

// The sections there are, oldest first.
export const sectionsOf = ({ sections }: Roster) =>
  Object.entries(sections)
    .flatMap(([id, section]) => (section.gone ? [] : [{ id, ...section }]))
    .sort((a, b) => a.createdAt - b.createdAt);
