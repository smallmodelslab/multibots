import { groupName } from "../../shared/features/groups";
import type { WindowFeature } from "../feature";
import { openPane } from "../open";
import { GroupAvatar } from "./GroupAvatar";
import { groups, membersOf } from "./groups";

// The group chats the search palette finds: by their name, or a member's.
export const useFoundGroups: NonNullable<WindowFeature["found"]> = (
  query,
  { bots },
) => {
  const list = groups.use("list", null);
  if (!query || !list) return [];
  return list.flatMap((group) => {
    const members = membersOf(group, bots);
    const name = groupName(group, bots);
    const names = members.map((bot) => bot.name);
    return query.in([name, ...names].join(" "))
      ? [
          {
            // One without a name is titled by its members already.
            detail: group.name ? names.join(", ") : undefined,
            group: "Group chats",
            icon: <GroupAvatar bots={members} size={24} />,
            key: group.id,
            name,
            run: () => openPane(`feature:groups:${group.id}`),
          },
        ]
      : [];
  });
};
