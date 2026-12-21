import {
  can,
  screenApprovals,
  type RuntimeState,
} from "@wrkrsh/multibots-runtime";

// What a bot asks the user leave for, and the user's settings of when it
// does, as the runtime keeps them (src/runtime/features/approvals.ts) and
// windows show them.

// What a card warns of: the action can't be undone, changes sign-in or
// security settings, or shares the user's data outside the chat.
export type Warning = "undo" | "security" | "shares";

// A card that asks leave for one action (a `Card` of the kind "approval").
// Its choices are "once"; "always", which also saves `allow` as a rule, or
// for `computer` lets bots always run commands there; "deny"; and "never",
// for `computer` alone, which stops all commands there. Closed unanswered, it
// is "expired".
export type Approval = {
  // The action in a few words, such as "Email the receipt to Finance".
  action: string;
  // What it is done with, such as a command, to be read before allowing it.
  inputs: { label: string; value: string }[];
  // The computer whose every command the user is asked about, when that is
  // why this one is.
  computer?: { id: string; name: string };
  // The exact screen approved for one call, rechecked before it runs.
  screen?: { id: string; name: string | null };
  // Why the review stopped it, in a sentence, and what it warns of.
  why?: string;
  warning?: Warning;
  // The rule of the user's that asks first, when that is why.
  rule?: { id: string; text: string };
  // The rule “Always allow” saves; without it, or with `rule`, that isn't
  // offered.
  allow?: string;
  // What it does depends on what the screen shows then, so once allowed the
  // bot looks again and does it itself, `used` once it has.
  again?: true;
  used?: true;
  // `allow` was saved.
  saved?: true;
  // When it closes unanswered; left out for one that waits.
  until?: number;
  // The exact action, so the same one is known again.
  key: string;
};

// A rule of the user's, in their words: what bots ask before doing, or do
// without asking.
export type Rule = { id: string; ask: boolean; text: string };
export const ruleLimits = { chars: 1000, each: 20 };

// Whether bots may run commands on a computer: each asks, each runs unless
// the review stops it, or none runs.
export type May = "ask" | "always" | "never";

export type Choices = Record<string, { name: string; may: May }>;
export type ApprovalSettings = {
  // Auto-review: whether what bots do is checked, against the rules too.
  review: boolean;
  // Oldest first.
  rules: Rule[];
  // Those the user chose for, by the computer's id.
  computers: Choices;
  screens: Choices;
};
export const defaultMay: May = "always";

export const desktopId = (id: string) => `desktop:${id}`;

// Older servers can run a bot without checking screen permissions.
export const screenHold = ({ hosts }: RuntimeState) => {
  const old = hosts.find(
    (host) =>
      host.server && host.online && !host.cloud && !can(host, screenApprovals),
  );
  return old ? `Update Multibots on ${old.name} first.` : null;
};

export const computersOf = (
  { hosts, multidesktop }: RuntimeState,
  screens = false,
) => {
  const servers = hosts.filter(
    (host) => host.server && (!screens || (!host.cloud && host.screen != null)),
  );
  const names = new Set(servers.map(({ name }) => name.toLowerCase()));
  return [
    ...servers.map(({ id, name }) => ({ id, name })),
    ...(multidesktop.computers ?? [])
      .filter((name) => !names.has(name.toLowerCase()))
      .map((name) => {
        const id = multidesktop.desktopIds?.[name];
        return {
          name,
          id: typeof id === "string" ? desktopId(id) : `name:${name}`,
        };
      }),
  ];
};

// Keep a server and its Multidesktop alias in sync. Two desktops or two
// servers with distinct ids must never change one another's choices.
export const chosenFor = <T extends { name: string }>(
  computers: Record<string, T>,
  { id, name }: { id: string; name: string },
) =>
  Object.entries(computers).filter(
    ([key, chosen]) =>
      key === id ||
      (chosen.name.toLowerCase() === name.toLowerCase() &&
        (key.startsWith("name:") ||
          id.startsWith("name:") ||
          key.startsWith("desktop:") !== id.startsWith("desktop:"))),
  );

// Whether bots may run commands on it: the strictest of those.
export const mayOn = (
  computers: Choices,
  computer: { id: string; name: string },
): May => {
  const chosen = chosenFor(computers, computer).map(([, { may }]) => may);
  // Before ids, "Mac" covered both desktops. Keep that restriction when
  // they become "Mac (id)" until the user chooses for this specific id.
  if (!computers[computer.id] && computer.id.startsWith("desktop:")) {
    const suffix = ` (${computer.id.slice("desktop:".length)})`;
    if (computer.name.endsWith(suffix)) {
      const name = computer.name.slice(0, -suffix.length).toLowerCase();
      for (const [key, entry] of Object.entries(computers))
        if (!key.startsWith("desktop:") && entry.name.toLowerCase() === name)
          chosen.push(entry.may);
    }
  }
  return (
    (["never", "ask", "always"] as const).find((may) => chosen.includes(may)) ??
    defaultMay
  );
};

export type ApprovalCommands = {
  settings: { input: null; result: ApprovalSettings };
  setReview: { input: { on: boolean }; result: null };
  // Adds a rule, or changes the one with the id. Adding one past the limit
  // of its kind fails.
  saveRule: {
    input: { id?: string; ask: boolean; text: string };
    result: null;
  };
  deleteRule: { input: { id: string }; result: null };
  setScreen: {
    input: { id: string; name: string; may: May };
    result: null;
  };
  setComputer: {
    input: { id: string; name: string; may: May };
    result: null;
  };
  // About a bot: saves the rule of a card that expired, for next time.
  allowNext: { input: { cardId: string }; result: null };
};
