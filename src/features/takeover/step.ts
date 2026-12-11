import { can, type Host } from "@wrkrsh/multibots-runtime";

import type { Step, TakeoverCommands } from "../../shared/features/takeover";
import { call } from "../data";

// The computer a step is on, when it is one of the user's Multibots.
export const hostOf = ({ computer, hostId }: Step, hosts: Host[]) =>
  hosts.find(({ id, name }) =>
    hostId === null ? name === computer : id === hostId,
  );

// Whether a step is done at its computer itself: the one the user is at, or
// one whose screen can't be shown here, as another that only Multidesktop
// reaches.
export const doneThere = ({ hostId }: Step, host: Host | undefined) =>
  host ? host.self || host.screen !== "ready" : hostId === null;

// Why the user can't take over a computer's screen from here now; null when
// they can.
export const takeHold = (
  host: Host | undefined,
  hosts: Host[],
  name = host?.name,
) => {
  const here = hosts.find(({ self }) => self);
  const old = [here, host].find((each) => each && !can(each, "takeover"));
  return !host?.online
    ? `${name} isn't online.`
    : old
      ? `Update Multibots on ${old.name} first.`
      : null;
};

// The user takes the screen, in a view of it.
export const take = (
  hostId: string,
  session: TakeoverCommands["take"]["input"]["session"],
) =>
  call({
    feature: "takeover",
    hostId,
    input: { session },
    name: "take",
    type: "feature",
  });
