import { useEffect } from "react";

import {
  can,
  featuresHold,
  type Bot,
  type Host,
} from "@wrkrsh/multibots-runtime";
import {
  teamBotId,
  teamOf,
  type Team,
  type TeamAsk,
  type TeamAsks,
  type TeamBot,
  type TeamCommands,
} from "../../shared/features/team";
import {
  call,
  featureClient,
  featureKey,
  messageOf,
  patch,
  refresh,
} from "../data";
import type { FeatureBot } from "../feature";
import { toastError } from "../shell/Toasts";

// The team bots the user is in, as the window asks of them
// (src/runtime/features/team.ts).

export const team = featureClient<TeamCommands>("team");
const listKey = featureKey("team", "list", null, null);

// How often it is asked how they are: before their server stops hearing from
// them, and while it hears from one not at all, more often.
const keepMs = 4 * 60_000;
const lookMs = 10_000;

const remove = ({ gone, name, role }: Team): FeatureBot["remove"] =>
  gone
    ? { action: "Remove", title: `Remove ${name}?` }
    : role === "owner"
      ? {
          action: "Delete",
          detail: "It's deleted for everyone, and everyone's chats with it.",
          title: `Delete ${name}?`,
        }
      : {
          action: "Leave",
          detail: "Your chat with it is deleted.",
          title: `Leave ${name}?`,
        };

// Why nothing can be asked of one now; null when it can. What is its owner's
// alone isn't known then.
export const awayHold = ({ away, name }: Team) =>
  away ? `${name} can't be reached now` : null;

// Why none can be made or joined now; null when one can.
export const teamsHold = (hosts: Host[]) => {
  const servers = hosts.filter(({ online, server }) => online && server);
  return (
    featuresHold(hosts) ??
    (!servers.length
      ? "None of your Multibots servers is online."
      : servers.some((server) => can(server, "team"))
        ? null
        : `Update Multibots on ${servers[0]!.name} first.`)
  );
};

export const sharedWith = ({ away, members, owner, role }: Team) =>
  role === "member"
    ? `Shared by ${owner}`
    : away
      ? "Can't be reached now"
      : !members?.length
        ? "Not shared yet"
        : members.length === 1
          ? `Shared with ${members[0]!.name}`
          : `Shared with ${members.length} people`;

export const toReview = ({ lessons }: Team) =>
  (lessons ?? []).filter(({ waiting }) => waiting);

const pin = ({ chat, id }: Team, pinned: boolean) => {
  const pinnedAt = pinned ? Date.now() : null;
  patch<Team[]>(listKey, (teams) =>
    teams.map((each) =>
      each.id === id ? { ...each, chat: { ...each.chat, pinnedAt } } : each,
    ),
  );
  call({ botId: chat.id, pinned, type: "bot.update" }).catch(
    (error: unknown) => {
      void refresh(listKey);
      report(error);
    },
  );
};

// Null until they are known, and none while they can't be.
export const useTeams = (): FeatureBot[] | null => {
  const teams = team.use("list", null);
  const failed = team.useFailure("list", null) !== null;
  const any = Boolean(teams?.length);
  const deaf = teams?.some(({ gone, live }) => !gone && !live) ?? false;
  useEffect(() => {
    if (!any) return;
    const timer = setInterval(
      () => void refresh(listKey),
      deaf ? lookMs : keepMs,
    );
    return () => clearInterval(timer);
  }, [any, deaf]);
  return (
    teams?.map((each) => {
      const waiting = toReview(each).length;
      return {
        asks: waiting
          ? `${waiting} ${waiting === 1 ? "suggestion" : "suggestions"} to review`
          : null,
        bot: each.chat,
        hold: each.gone ? `You're no longer in ${each.name}.` : null,
        note: sharedWith(each),
        pin: (pinned) => pin(each, pinned),
        remove: remove(each),
      };
    }) ?? (failed ? [] : null)
  );
};

export const useTeam = ({ id }: Bot) =>
  team.use("list", null)?.find((each) => each.id === teamOf(id)) ?? null;

// Once the list has a new one, for the window to open.
export const listed = async (id: string) => {
  await refresh(listKey);
  return teamBotId(id);
};

// Asks something of one, and shows what comes of it.
export const askTeam = async <P extends keyof TeamAsks>(
  id: string,
  path: P,
  input: TeamAsks[P]["input"],
) => {
  const result = (await team.call("ask", {
    id,
    input,
    path,
  } satisfies TeamAsk<P> as never)) as TeamAsks[P]["result"];
  await refresh(listKey);
  return result;
};
export const report = (error: unknown) => toastError(messageOf(error));

// Changes the user's own, shown at once.
export const change = (id: string, to: Partial<TeamBot>) => {
  patch<Team[]>(listKey, (teams) =>
    teams.map((each) =>
      each.id === id ? { ...each, ...to, chat: { ...each.chat, ...to } } : each,
    ),
  );
  askTeam(id, "/owner/change", to).catch((error: unknown) => {
    void refresh(listKey);
    report(error);
  });
};
