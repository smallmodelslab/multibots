import type { Channel, UpdateState } from "@wrkrsh/electron-update/state";
import type { Progress } from "@wrkrsh/multibots-runtime/install";
import type {
  Change,
  CommandName,
  Commands,
  ResultOf,
  Runtime,
  RuntimeState,
} from "@wrkrsh/multibots-runtime";

// What the window shows: the runtime's state, with the app's own updates.
export type AppState = RuntimeState & {
  update: UpdateState;
  // The channel the app's updates follow.
  channel: Channel;
};

// How the app is getting the runtime going: what it is doing, connected,
// or what failed, until the user retries.
export type RuntimeStatus =
  | Progress
  | { step: "connected" }
  | { step: "failed"; error: string };

// The URLs of the files in the bots' folders (src/main/files.ts).
export const filesScheme = "multibots-file";
export const fileUrl = (botId: string, path: string, version?: number) =>
  `${filesScheme}://${botId}/${path.split("/").map(encodeURIComponent).join("/")}${version === undefined ? "" : `?v=${version}`}`;

// What the window asks of the runtime, through the app.
type Remote<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never;
};
export type RuntimeMethods = Omit<
  Runtime,
  | "state"
  | "call"
  | "setUpChrome"
  | "registerRenderer"
  | "sealedFiles"
  | "handOver"
  | "update"
  | "quit"
  | "track"
  | "reportError"
  | "localPath"
>;
export const runtimeMethods = [
  "allowImessage",
  "allowScreen",
  "cancelConnectModel",
  "changeCloudKey",
  "connectModel",
  "connectPlugin",
  "disconnectModel",
  "disconnectPlugin",
  "grokBots",
  "linkMultiwork",
  "orderModels",
  "pair",
  "plugins",
  "servedModels",
  "setAnalytics",
  "setComposioKey",
  "setFlags",
  "setServer",
  "signIn",
  "signInGrok",
  "signInMultidesktop",
  "signOut",
  "signOutGrok",
  "turnOffCloud",
  "turnOnCloud",
  "unlinkMultiwork",
  "windowCan",
] as const satisfies (keyof RuntimeMethods)[];

// Where what a bot made is shown, in a frame of its own (src/main/frames.ts).
export const frameScheme = "multibots-frame";

export type Bridge = Remote<RuntimeMethods> & {
  // Node's name for the window's system, such as "darwin".
  platform: string;
  // Where the frames of what a bot's features show are
  // (`<frames><feature>/<bot>/<path>`).
  frames: string;
  // Asks where to keep what a frame shows, by its address, as a PDF, and
  // keeps it there.
  savePdf: (url: string, title: string) => Promise<void>;
  state: () => Promise<AppState>;
  call: <K extends CommandName>(
    command: { type: K } & Commands[K]["args"],
  ) => Promise<ResultOf<K>>;
  // Asks a feature's part in the app itself (src/main/feature.ts).
  appFeature: (
    feature: string,
    name: string,
    input: unknown,
  ) => Promise<unknown>;
  runtime: () => Promise<RuntimeStatus>;
  // Tries again to get the runtime going after it failed.
  retryRuntime: () => Promise<void>;
  // Sets this computer's Chrome up for the extension, shows its folder and
  // opens Chrome's extensions page to load it.
  setUpChrome: () => Promise<void>;
  checkForUpdate: () => Promise<UpdateState>;
  installUpdate: () => Promise<void>;
  // Follows the channel from now on and checks it.
  setChannel: (channel: Channel) => Promise<UpdateState>;
  openFile: (botId: string, path: string) => Promise<void>;
  // A file in a bot's folder as bytes; to only show one, `fileUrl`.
  readFile: (
    botId: string,
    path: string,
    most?: number,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  // Where the page shows it from, such as an image's `src`, in a version, as
  // when it last changed, so one that changed shows anew.
  fileUrl: (botId: string, path: string, version?: number) => string;
  // Saves files of a bot's where the user picks, settling with whether they
  // did.
  saveFiles: (botId: string, paths: string[]) => Promise<boolean>;
  openFolder: (botId: string) => Promise<void>;
  onState: (listener: (state: AppState) => void) => () => void;
  onChange: (listener: (change: Change) => void) => () => void;
  onRuntime: (listener: (status: RuntimeStatus) => void) => () => void;
  // A `multibots://` link opened here (./links.ts), once the window is ready.
  onLink: (listener: (link: string) => void) => () => void;
  // The window has drawn the app: the JavaScript running works.
  ready: () => void;
  // What the window failed at that nothing caught, serialized.
  reportError: (error: unknown) => void;
};
