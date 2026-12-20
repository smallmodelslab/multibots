import { useSyncExternalStore } from "react";

import type {
  Connector,
  ConnectorsCommands,
  SignIn,
} from "../../shared/features/connectors";
import { featureKey } from "../../shared/store";
import { featureClient, messageOf, patch, refresh } from "../data";
import { toastError } from "../shell/Toasts";
import linear from "./logos/linear.svg";
import multifactory from "./logos/multifactory.svg";
import notion from "./logos/notion.svg";
import t3 from "./logos/t3.svg";

// The user's connectors in the window: what the Plugins page and the Connect
// card both read and do.

export const connectors = featureClient<ConnectorsCommands>("connectors");
const listKey = featureKey("connectors", "list", null);

export const useConnectors = () => connectors.use("list", null);

const logos: Record<string, string> = { linear, multifactory, notion, t3 };
// Null for one the user added, which shows its letter.
export const logoOf = (id: string) =>
  Object.hasOwn(logos, id) ? logos[id]! : null;

// Where connecting each stands in this window: asked of its server and not
// yet answered, and the server whose sign-in the browser was last opened for.
type Attempt = { asking: boolean; server: string | null };
let attempts: { [id: string]: Attempt } = {};
const listeners = new Set<() => void>();
const set = (id: string, attempt: Attempt) => {
  attempts = { ...attempts, [id]: attempt };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useAttempts = () =>
  useSyncExternalStore(subscribe, () => attempts);

// An attempt is over once the list says what came of it.
const settle = async (id: string, server: string | null) => {
  set(id, { asking: true, server });
  await refresh(listKey);
  set(id, { asking: false, server });
};

// Opens a sign-in in the browser; null for one that needed none.
export const openSignIn = (id: string, signIn: SignIn | null) => {
  if (signIn) window.open(signIn.url, "_blank", "noopener");
  return settle(id, signIn?.server ?? null);
};

// Connects one, signs in to it again, or opens its sign-in again.
export const connect = async (id: string, name?: string) => {
  const { asking = false, server = null } = attempts[id] ?? {};
  if (asking) return;
  set(id, { asking: true, server });
  try {
    if (name) {
      const added = await connectors.call("remote", { url: id, name });
      await openSignIn(added.id, added.signIn);
      set(id, { asking: false, server: null });
    } else await openSignIn(id, await connectors.call("connect", { id }));
  } catch (error) {
    toastError(messageOf(error));
    await settle(id, server);
  }
};

const change = (id: string, next: (connector: Connector) => Connector[]) =>
  patch<Connector[]>(listKey, (list) =>
    list.flatMap((each) => (each.id === id ? next(each) : [each])),
  );
// Shows what comes of it at once, and what the servers have if it fails.
const ahead = async (
  id: string,
  next: (connector: Connector) => Connector[],
  done: Promise<null>,
) => {
  change(id, next);
  try {
    await done;
  } catch (error) {
    toastError(messageOf(error));
    await refresh(listKey);
  }
};

export const cancel = (id: string) =>
  ahead(
    id,
    (each) => [{ ...each, status: "notConnected" }],
    connectors.call(
      "cancel",
      { id },
      undefined,
      attempts[id]?.server ?? undefined,
    ),
  );

export const disconnect = (id: string) =>
  ahead(
    id,
    (each) =>
      each.catalog ? [{ ...each, problem: null, status: "notConnected" }] : [],
    connectors.call("disconnect", { id }),
  );

// Where one stands, in a few words; null when there is nothing to say.
export const standing = (
  { computer, problem, status }: Connector,
  asking: boolean,
): { text: string; problem?: boolean } | null =>
  status === "connecting"
    ? { text: "Finish in your browser" }
    : asking
      ? { text: "Connecting" }
      : problem
        ? { problem: true, text: problem }
        : status === "needsReconnecting"
          ? { text: "Sign in again" }
          : status === "connected"
            ? { text: computer ? `Connected on ${computer}` : "Connected" }
            : computer
              ? { text: `On ${computer}` }
              : null;
