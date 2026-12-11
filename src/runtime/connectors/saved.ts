import type { FeatureHost } from "../features";
import type { Grant } from "../oauth";
import { inCatalog, type CatalogEntry } from "./catalog";

// What the connectors keep, in the folder the user's bots share
// (../features.ts): which there are, in connectors.json, and how each is
// reached and signed in to, in a sealed file of its own.

// A connector, by its id. One signed out of or removed is marked gone, so a
// server that was away takes it out too.
export type Entry = {
  // When it last changed, which of two servers' versions is kept by.
  at: number;
  gone?: true;
  name: string;
  // The only computer that reaches it.
  on?: { id: string; name: string };
  status: "connected" | "notConnected" | "needsReconnecting";
  // What it could do when it was last connected: its tools' names, and the
  // one that runs code, when it has one.
  tools?: string[];
  code?: string;
};
export type Entries = { [id: string]: Entry };

// Where one the user added is reached, or what runs it, which may have a key
// in it; the catalog says it of its own.
export type Address = { url: string } | { command: string; args: string[] };

export type Secret = {
  // When the user added it, signed in to it or out of it last: what came of
  // anything before that is over.
  at: number;
  address?: Address;
  headers?: [name: string, value: string][];
  // The client the user registered with the app.
  registered?: { id: string; secret?: string };
  signIn?: {
    // This sign-in's own id, so nothing of an earlier one replaces it.
    id: string;
    grant: Grant;
    access: string;
    refresh?: string;
    // When the app stops taking it, if it said.
    until?: number;
    // How many times it was renewed: apps that give a new refresh token each
    // time revoke the whole sign-in when an old one is used again, so one
    // server renews it (./renewing.ts), and the others go by this count.
    turn: number;
    keeper: { id: string; name: string };
    // Who began to renew it, until what came of that is known.
    renewing?: { id: string; name: string };
  };
};

const file = "connectors.json";
const sealed = (id: string) => `connectors.${id}.sealed`;

export const readEntries = (host: FeatureHost) =>
  host.shared.read<Entries>(file, {});

// The connector by an id, or none when it is gone.
export const readEntry = async (host: FeatureHost, id: string) => {
  const entries = await readEntries(host);
  const entry = Object.hasOwn(entries, id) ? entries[id] : undefined;
  return entry?.gone ? undefined : entry;
};

export const changeEntry = async (
  host: FeatureHost,
  id: string,
  change: (entry: Entry | undefined) => Entry | undefined,
) => {
  await host.shared.update<Entries>(file, {}, (entries) => {
    const before = Object.hasOwn(entries, id) ? entries[id] : undefined;
    const next = change(before);
    return next === before || !next
      ? entries
      : {
          ...entries,
          [id]: { ...next, at: Math.max(Date.now(), (before?.at ?? 0) + 1) },
        };
  });
};

export const readSecret = (host: FeatureHost, id: string) =>
  host.shared.read<Secret>(sealed(id), { at: 0 });
export const changeSecret = (
  host: FeatureHost,
  id: string,
  change: (secret: Secret) => Secret,
) => host.shared.update<Secret>(sealed(id), { at: 0 }, change);

// What two servers' versions of a file make together.
export const mergeSaved = (name: string, older: unknown, newer: unknown) =>
  name === file
    ? mergeEntries(older as Entries, newer as Entries)
    : mergeSecrets(older as Secret, newer as Secret);

// Of two servers' secrets, the one the user changed last, and of one
// sign-in, the one renewed more often: a server that was away may have
// written its old keys later than another renewed them.
const mergeSecrets = (older: Secret, newer: Secret) =>
  (older.at - newer.at ||
    (older.signIn?.turn ?? 0) - (newer.signIn?.turn ?? 0)) > 0
    ? older
    : newer;

// Of two servers' lists, each connector as it changed last.
const mergeEntries = (older: Entries, newer: Entries): Entries => {
  const made = { ...newer };
  for (const [id, entry] of Object.entries(older))
    if (!Object.hasOwn(newer, id) || newer[id]!.at < entry.at) made[id] = entry;
  return made;
};

// What to call one, and what the catalog says of it.
export const known = (
  id: string,
  entry: Entry | undefined,
): { name: string; own: CatalogEntry | undefined } => {
  const own = inCatalog(id);
  return { name: own?.name ?? entry?.name ?? id, own };
};
