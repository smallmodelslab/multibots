import type { RuntimeState } from "@wrkrsh/multibots-runtime";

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
  // Those the user chose for, by the computer's id (`computerId`).
  computers: Choices;
  screens: Choices;
};
export const defaultMay: May = "always";

// A server goes by its host's id; a computer only Multidesktop reaches, whose
// name is all there is, by that.
export const computerId = (computer: { id?: string; name: string }) =>
  computer.id ?? `name:${computer.name}`;

// The computers bots may run commands on: the user's servers, then those only
// Multidesktop reaches.
export const computersOf = ({ hosts, multidesktop }: RuntimeState) => {
  const servers = hosts.filter(({ server }) => server);
  const names = new Set(servers.map(({ name }) => name.toLowerCase()));
  return [
    ...servers,
    ...(multidesktop.computers ?? [])
      .filter((name) => !names.has(name.toLowerCase()))
      .map((name) => ({ name })),
  ].map((computer) => ({ id: computerId(computer), name: computer.name }));
};

// A desktop can change its name. Commands keep their existing name-based
// choices while screen approvals also follow the desktop's stable id.
export const screenId = (id: string) => `desktop:${id}`;
export const screensOf = (state: RuntimeState) =>
  computersOf(state).map(({ id, name }) => {
    const desktop = state.multidesktop.desktopIds?.[name];
    return {
      id:
        id.startsWith("name:") && typeof desktop === "string"
          ? screenId(desktop)
          : id,
      name,
    };
  });

// What the user chose for a computer, by the ids it was chosen under: as a
// server and by its name alone, which is all a bot that reaches it over
// Multidesktop knows.
export const chosenFor = <T extends { name: string }>(
  computers: { [id: string]: T },
  { id, name }: { id?: string; name: string },
) =>
  Object.entries(computers).filter(
    ([key, chosen]) =>
      key === id || chosen.name.toLowerCase() === name.toLowerCase(),
  );

// Whether bots may run commands on it: the strictest of those.
export const mayOn = (
  computers: Choices,
  computer: { id?: string; name: string },
): May => {
  const chosen = chosenFor(computers, computer).map(([, { may }]) => may);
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
