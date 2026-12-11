import { useSyncExternalStore } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import type {
  Group,
  GroupMessage,
  GroupsCommands,
} from "../../shared/features/groups";
import { featureKey } from "../../shared/store";
import { featureClient, messageOf, patch, refresh } from "../data";
import { toastError } from "../shell/Toasts";
import "./groups.css";

export const groups = featureClient<GroupsCommands>("groups");

export const failed = (error: unknown) => toastError(messageOf(error));

// A group's bots there still are, in its order.
export const membersOf = ({ members }: Group, bots: Bot[]) =>
  members.flatMap((id) => bots.find((bot) => bot.id === id) ?? []);

// Those writing in it now.
export const writing = (groupId: string, bots: Bot[]) =>
  bots.filter(
    ({ working, workingOn }) => working && workingOn === `groups:${groupId}`,
  );

const listKey = featureKey("groups", "list", null, null);
const groupKey = (groupId: string) =>
  featureKey("groups", "get", null, { groupId });
type Opened = GroupsCommands["get"]["result"];

// Shows a message before the group's server has it.
export const showPending = (groupId: string, message: GroupMessage) =>
  patch<Opened>(groupKey(groupId), (current) =>
    current
      ? { ...current, messages: [...current.messages, message] }
      : current,
  );
export const takeBack = (groupId: string) => void refresh(groupKey(groupId));

// What goes to a group: its words, and its files.
export type Outgoing = { files: File[]; text: string };

// A new group's first message, which its chat sends as it opens.
const firsts = new Map<string, Outgoing>();
export const begin = (group: Group, first: Outgoing) => {
  firsts.set(group.id, first);
  patch<Group[]>(listKey, (list) =>
    list.some(({ id }) => id === group.id) ? list : [...list, group],
  );
};
export const takeFirst = (groupId: string) => {
  const first = firsts.get(groupId);
  firsts.delete(groupId);
  return first;
};

// Changes a group's name or bots, shown at once.
export const change = (
  groupId: string,
  next: { name?: string; members?: string[] },
) => {
  const changed = (group: Group): Group => ({
    ...group,
    ...next,
    name: next.name === undefined ? group.name : next.name || null,
  });
  patch<Opened>(groupKey(groupId), (current) =>
    current ? { ...current, group: changed(current.group) } : current,
  );
  patch<Group[]>(listKey, (list) =>
    list.map((group) => (group.id === groupId ? changed(group) : group)),
  );
  groups.call("change", { groupId, ...next }).catch((error: unknown) => {
    takeBack(groupId);
    void refresh(listKey);
    failed(error);
  });
};

// The newest message of each group the user has seen, as for a bot's.
const seenKey = "openbots.seenGroups";
let seen: Record<string, string> = (() => {
  try {
    return JSON.parse(localStorage.getItem(seenKey) ?? "{}") as Record<
      string,
      string
    >;
  } catch {
    return {};
  }
})();
const listeners = new Set<() => void>();
export const markSeen = ({ id, last }: Group) => {
  if (!last || seen[id] === last.messageId) return;
  seen = { ...seen, [id]: last.messageId };
  localStorage.setItem(seenKey, JSON.stringify(seen));
  for (const listener of listeners) listener();
};
export const useSeen = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => seen,
  );
