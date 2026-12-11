import type { Bot } from "@wrkrsh/multibots-runtime";
import type { BotGroup } from "../feature";

// When a bot last did something, which orders each list, newest first.
const activity = (bot: Bot) => bot.last?.at ?? bot.createdAt;
const newestFirst = (bots: Bot[]) =>
  bots.sort((a, b) => activity(b) - activity(a));

// The bots as the sidebar shows them: the pinned ones, those in no group,
// and each feature's groups, a bot in the first that has it. One in a group
// at the foot is nowhere else; one pinned is with the pinned ones.
export type Arranged = {
  pinned: Bot[];
  listed: Bot[];
  groups: { group: BotGroup; bots: Bot[] }[];
  // Every bot in sight, from the top down.
  order: Bot[];
};

export const arrange = (bots: Bot[], groups: BotGroup[]): Arranged => {
  const held = new Map<string, Bot[]>(groups.map(({ key }) => [key, []]));
  const pinned: Bot[] = [];
  const listed: Bot[] = [];
  for (const bot of bots) {
    const group = groups.find(({ has }) => has(bot));
    if (group?.foot) held.get(group.key)!.push(bot);
    else if (bot.pinnedAt !== null) pinned.push(bot);
    else if (group) held.get(group.key)!.push(bot);
    else listed.push(bot);
  }
  pinned.sort((a, b) => a.pinnedAt! - b.pinnedAt!);
  newestFirst(listed);
  const shown = groups.map((group) => ({
    bots: newestFirst(held.get(group.key)!),
    group,
  }));
  return {
    groups: shown,
    listed,
    order: [
      ...pinned,
      ...listed,
      ...shown.flatMap(({ bots, group }) => (group.closed ? [] : bots)),
    ],
    pinned,
  };
};
