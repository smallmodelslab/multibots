import { useEffect, useRef, useState } from "react";

import { groupName, type Group } from "../../shared/features/groups";
import { listTime, previewOf } from "../../shared/preview";
import { avatarSize, ChatRow, ChatRowPlaceholders } from "../bots/ChatRow";
import { useFeatureHold } from "../data";
import type { SidebarProps } from "../feature";
import {
  createHoverCard,
  HoverCardBody,
  HoverCardLine,
} from "../shell/HoverCard";
import { confirm } from "../ui/confirm";
import { GroupAvatar } from "./GroupAvatar";
import { failed, groups, membersOf, useSeen, writing } from "./groups";

const cards = createHoverCard();

const remove = async (group: Group, name: string) => {
  if (
    await confirm({
      action: "Delete",
      detail: "Its messages and files go with it. Its bots stay.",
      title: `Delete ${name}?`,
    })
  )
    groups.call("delete", { groupId: group.id }).catch(failed);
};

// How many there were, whose place is held until they are known.
const countKey = "openbots.groups";

const activity = (group: Group) => group.last?.at ?? group.createdAt;

// The user's groups, above their bots, newest first.
export default function GroupList({
  bots,
  onPlace,
  place,
  query,
}: SidebarProps) {
  const list = groups.use("list", null);
  const seen = useSeen();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // Cmd or Ctrl with Shift and N starts one from anywhere in the window.
  const start = useRef(onPlace);
  start.current = onPlace;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.key.toLowerCase() !== "n"
      )
        return;
      event.preventDefault();
      start.current(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const count = list?.length;
  useEffect(() => {
    if (count !== undefined) localStorage.setItem(countKey, String(count));
  }, [count]);
  const hold = useFeatureHold("groups");

  if (!list || !bots) {
    const held = Number(localStorage.getItem(countKey) ?? 0);
    return held && !hold && !query ? (
      <div className="sidebar-chats">
        <ChatRowPlaceholders count={held} />
      </div>
    ) : null;
  }
  const rows = list
    .map((group) => ({
      group,
      members: membersOf(group, bots),
      name: groupName(group, bots),
    }))
    .filter(
      ({ group, members, name }) =>
        !query ||
        [name, group.last?.text ?? "", ...members.map((bot) => bot.name)].some(
          (each) => each.toLowerCase().includes(query),
        ),
    )
    .sort((a, b) => activity(b.group) - activity(a.group));
  return rows.length ? (
    <div className="sidebar-chats">
      <cards.Cards />
      {rows.map(({ group, members, name }) => {
        const { last } = group;
        return (
          <ChatRow
            active={place === group.id}
            avatar={<GroupAvatar bots={members} size={avatarSize} />}
            card={
              <HoverCardBody title={name}>
                <HoverCardLine kind="text">
                  {members.map((bot) => bot.name).join(", ")}
                </HoverCardLine>
                {writing(group.id, members).map((bot) => (
                  <HoverCardLine key={bot.id}>
                    {bot.name}: {bot.working}
                  </HoverCardLine>
                ))}
              </HoverCardBody>
            }
            cards={cards}
            key={group.id}
            name={name}
            onSelect={() => onPlace(group.id)}
            preview={
              last
                ? `${last.from ? `${last.from.name}: ` : ""}${previewOf(last.text)}`
                : ""
            }
            remove={{
              label: `Delete ${name}`,
              onRemove: () => void remove(group, name),
            }}
            time={listTime(activity(group), now)}
            unread={
              place !== group.id &&
              Boolean(last && last.role !== "user") &&
              seen[group.id] !== last?.messageId
            }
          />
        );
      })}
    </div>
  ) : null;
}
