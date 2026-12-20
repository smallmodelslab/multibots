// Connectors: the apps the user's bots reach directly, each an MCP server
// and how it signs in (src/runtime/features/connectors.ts). First-party ones
// are in Multibots' own catalog; the user adds others by their address or
// command. They are the user's, so every bot and every server has them.

export type Connector = {
  // Its name in the code bots write: small letters and digits.
  id: string;
  name: string;
  // Whether it is one of Multibots' own catalog, listed before it is added.
  catalog: boolean;
  // What it is, for one the user added: its address or command.
  address: string | null;
  // Only remote connectors can satisfy a bot's request by URL.
  url?: string;
  // The computer it runs on or is reached from, when only one can.
  computer: string | null;
  // Signing in is under way in the browser; or it needs a new sign-in.
  status: "connected" | "notConnected" | "connecting" | "needsReconnecting";
  // Why the last sign-in failed, until the next.
  problem: string | null;
};

// A sign-in for the window to open in the browser.
export type SignIn = {
  url: string;
  // The server that began it, where the browser comes back to. A window on
  // another computer can't be reached there: the user pastes the address the
  // browser ended on (`finish`).
  server: string;
};

// One the user types in.
export type NewConnector = { name: string } & (
  | {
      type: "remote";
      url: string;
      headers: { name: string; value: string }[];
      // For a server that takes only apps registered with it.
      clientId: string;
      clientSecret: string;
    }
  // One argument each, as the program takes them.
  | { type: "command"; command: string; args: string[] }
);

export type ConnectorsCommands = {
  // The catalog, then those the user added, by name.
  list: { input: null; result: Connector[] };
  // Connects one, or signs in to it again: at once for one without a sign-in,
  // with none to open; else once the user allows it in their browser, which
  // the list then says. Asked again, it begins anew.
  connect: { input: { id: string }; result: SignIn | null };
  // The address the browser ended on, for a sign-in begun on a computer it
  // couldn't come back to.
  finish: { input: { id: string; address: string }; result: null };
  // Stops a sign-in under way.
  cancel: { input: { id: string }; result: null };
  // Signs out of one, and removes one the user added.
  disconnect: { input: { id: string }; result: null };
  // Accepts a remote server card. Reuse the same endpoint on retries.
  remote: {
    input: { url: string; name: string };
    result: { id: string; signIn: SignIn | null };
  };
  // Adds one the user typed in, once its server answers, and connects it.
  add: {
    input: NewConnector;
    result: { id: string; signIn: SignIn | null };
  };
};

// What the Connect card a bot shows holds: the app it needs.
// A connector id, or the canonical URL for a remote server requested by address.
export type ConnectCard = { connector: string; name: string };
// The user's answers to it: `connected` once the app is, and `later`.
export type ConnectChoice = "connected" | "later";
