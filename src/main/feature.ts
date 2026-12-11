import type { BrowserWindow } from "electron";

import type {
  Change,
  CommandName,
  Commands,
  Host,
  ResultOf,
} from "@wrkrsh/multibots-runtime";
import type { ClientLogFields } from "@wrkrsh/client-log";

// What a feature does in the app itself, beside its windows and with every
// one of them closed, in a file of its own under ./features, named in
// ./features/index.ts (README, "Adding a feature"): for what only Electron
// can, such as notifications. It starts with the app, so it does nothing then
// but listen.

// What a feature has of the app it is in.
export type AppHost = {
  // The user's computers, this one first; none until the runtime answers.
  hosts: () => Host[];
  // Asks the runtime what a window asks it, once it is reached.
  call: <K extends CommandName>(
    command: { type: K } & Commands[K]["args"],
  ) => Promise<ResultOf<K>>;
  // Hears each change to the bots, and that any may have changed (`botId`
  // null) each time the runtime is reached.
  onChange: (listener: (change: Change) => void) => void;
  // The window open, if any.
  window: () => BrowserWindow | null;
  // Opens a link of the app's in the window, brought to the front.
  open: (link: string) => void;
  error: (msg: string, fields?: ClientLogFields) => void;
};

// What a feature's window asks of it in the app, by name.
export type AppCommands = {
  [name: string]: (input: never) => unknown;
};

export type AppFeature = {
  // The feature's name, as the runtime and the window have it.
  name: string;
  start: (host: AppHost) => AppCommands | void;
};
