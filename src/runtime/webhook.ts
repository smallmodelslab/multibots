import { createHash, randomBytes } from "node:crypto";

import { senders, type Sender } from "@wrkrsh/webhooks";

import type { Webhook } from "@wrkrsh/multibots-runtime";
import { relay } from "./relay";

// Webhook routines' webhooks. Multibots has no server of its own on the
// internet, so they are at a relay (relay/, at hooks.wrkrsh.com) that holds
// each request until the server writing the routine's bot takes it. Each
// webhook is kept with its bot (src/runtime/bots.ts), sealed on every server:
// who calls it, which the user picks; the secret that sender proves itself
// with, made here for a sender that takes one and pasted by the user from
// one that makes its own; and the secret its server listens with, whose
// hash names the webhook at the relay. The bot never sees either secret.

export type SavedWebhook = {
  sender: Sender;
  // Null until the user pastes the sender's own.
  secret: string | null;
  listen: string;
  // Whether the relay has taken it as it is.
  registered: boolean;
};

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
// A webhook's name at the relay, by what its server listens with.
export const hookId = (listen: string) => sha256(listen).slice(0, 32);
export const urlOf = (listen: string) => `${relay}/${hookId(listen)}`;
const newSecret = () => randomBytes(32).toString("base64url");

// A new routine's webhook, called with a Bearer key until the user picks
// another sender.
export const makeWebhook = (): SavedWebhook => ({
  listen: newSecret(),
  registered: false,
  secret: newSecret(),
  sender: "bearer",
});

// What the user sees of a routine's webhook.
export const viewWebhook = (saved: SavedWebhook): Webhook => ({
  registered: saved.registered,
  secret: saved.secret,
  sender: saved.sender,
  url: urlOf(saved.listen),
});

// The user picks who calls a routine's webhook, which gives it a new
// secret, or none until they paste the sender's own; or pastes that.
// Null when nothing changes.
export const changeWebhook = (
  saved: SavedWebhook,
  sender: Sender,
  pasted?: string,
): SavedWebhook | null => {
  const secret = pasted?.trim();
  // Sent to the relay in a header, which carries printable ASCII alone.
  if (
    secret !== undefined &&
    (senders[sender].ours ||
      !/^[\x20-\x7e]+$/.test(secret) ||
      secret.length > 1024)
  )
    throw new Error(`That is not ${senders[sender].label}'s secret.`);
  if (secret === undefined && sender === saved.sender) return null;
  return {
    ...saved,
    registered: false,
    secret:
      secret ??
      (sender === saved.sender
        ? saved.secret
        : senders[sender].ours
          ? newSecret()
          : null),
    sender,
  };
};

// A bot's hook for Multiwork's wakes, which sign with its secret.
export const newHook = (): SavedWebhook => ({
  listen: randomBytes(32).toString("base64url"),
  registered: false,
  secret: `whsec_${randomBytes(32).toString("base64")}`,
  sender: "standard",
});
