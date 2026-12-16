import {
  updates,
  type Channel,
  type UpdateState,
} from "@wrkrsh/electron-update";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  protocol,
  safeStorage,
  session,
  shell,
  type MenuItemConstructorOptions,
} from "electron";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  createLogRecord,
  ERROR,
  formatLogLine,
  serializeError,
  type ClientLogFields,
} from "@wrkrsh/client-log";
import {
  featuresHold,
  type Change,
  type Command,
  type RuntimeState,
} from "@wrkrsh/multibots-runtime";
import { Connection, dataFolder } from "@wrkrsh/multibots-runtime/connect";
import { ensureRuntime } from "@wrkrsh/multibots-runtime/install";
import type { BoardElement, BoardFile } from "@wrkrsh/whiteboard/scene";

import {
  runtimeMethods,
  type AppState,
  type RuntimeStatus,
} from "../shared/bridge";
import type { AppCommands, AppHost } from "./feature";
import { botFiles, filesPrivileged } from "./files";
import { features } from "./features/index";
import { framesPrivileged, savePdf, serveFrames } from "./frames";
import { linkIn, links, takeLinks } from "./links";
import appIconPath from "../../build/icon.png?asset";

// The Multibots app: its windows, menu and updates. The bots live in the
// Multibots runtime, a program of its own that keeps running with every
// window closed; the app makes sure it is installed and running, connects
// to it over its private socket, and relays between it and the windows.

const here = dirname(fileURLToPath(import.meta.url));
const home = dataFolder();

// A page of the release running, so a reload shows a new one.
const load = (window: BrowserWindow, page = "index.html") =>
  process.env.ELECTRON_RENDERER_URL
    ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}`)
    : window.loadFile(updates().renderer(page));

// `render-whiteboard`, which the runtime runs to see a bot's whiteboard with
// no window open: `{ elements, files }` as JSON on stdin, the PNG in base64
// on stdout, rendered by the release's whiteboard page in a hidden window,
// in a profile of its own so it runs beside the app.
const renderWhiteboard = async () => {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "multibots-render-")));
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const { elements, files } = JSON.parse(Buffer.concat(chunks).toString()) as {
    elements: BoardElement[];
    files: BoardFile[];
  };
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  try {
    await load(window, "whiteboard.html");
    const image = (await window.webContents.executeJavaScript(
      `renderWhiteboard(${JSON.stringify(elements)}, ${JSON.stringify(files)})`,
    )) as string;
    await new Promise<void>((done) =>
      process.stdout.write(image, () => done()),
    );
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    app.exit(1);
  } finally {
    await rm(app.getPath("userData"), { force: true, recursive: true });
  }
};

// How the runtime runs this app to render: the AppImage, whose mount moves
// at each launch, else this executable, with the app's folder in
// development.
const renderCommand = () => [
  process.env.APPIMAGE ?? process.execPath,
  ...(app.isPackaged ? [] : [app.getAppPath()]),
  "render-whiteboard",
];

// An error the app recovers from, in its log beside the launcher's
// (docs/diagnostics.md in the monorepo), and for analytics in the
// runtime's. Fields name things, never secrets.
const logError = (scope: string, msg: string, fields?: ClientLogFields) => {
  const { session, version } = updates();
  const line = formatLogLine(
    createLogRecord(
      { session, source: "main", version },
      ERROR,
      scope,
      msg,
      fields,
    ),
  );
  process.stderr.write(line);
  const folder = app.getPath("logs");
  void mkdir(folder, { recursive: true })
    .then(() => appendFile(join(folder, "multibots.jsonl"), line))
    .catch(() => {});
  void runtime
    ?.call("reportError", scope, msg, serializeError(fields?.error))
    .catch(() => {});
};

const windows = new Set<BrowserWindow>();
const broadcast = (channel: string, value: unknown) => {
  for (const window of windows) window.webContents.send(channel, value);
};

// The runtime, while connected, and how getting it going goes.
let runtime: Connection | null = null;
let status: RuntimeStatus = { step: "connecting" };
let runtimeState: RuntimeState | null = null;
// The feature flags the window last reported, for each runtime it meets.
let flags: string[] | null = null;
// What the window says it can do, by name, told to each runtime it reaches.
let can: string[] | null = null;
const waiting = new Set<() => void>();
const setStatus = (next: RuntimeStatus) => {
  status = next;
  // Whether this release works shows once the runtime answers; while it is
  // installed, started or out of reach, it is neither confirmed nor rolled
  // back for not being ready.
  updates().pauseReady(next.step !== "connected" && next.step !== "connecting");
  broadcast("multibots:runtime-status", next);
  for (const wake of waiting) wake();
  waiting.clear();
};
// The runtime, once connected: what the window asks meanwhile waits,
// unless getting the runtime going fails.
const connected = async () => {
  while (!runtime) {
    if (status.step === "failed") throw new Error(status.error);
    await new Promise<void>((wake) => waiting.add(wake));
  }
  return runtime;
};
const state = (): AppState => {
  if (!runtimeState) throw new Error("Multibots is starting.");
  return {
    ...runtimeState,
    channel: updates().channel(),
    update: updates().state(),
  };
};
const pushState = () => {
  if (runtimeState) broadcast("multibots:state", state());
};

// What the features do in the app (./feature.ts): each hears the bots change,
// and answers its own part of the window.
const changeListeners = new Set<(change: Change) => void>();
const tellFeatures = (change: Change) => {
  for (const listener of changeListeners) listener(change);
};
const featureCommands = new Map<string, AppCommands>();
const startFeatures = () => {
  for (const { name, start } of features) {
    const host: AppHost = {
      call: async (command) => {
        const connection = await connected();
        const hold =
          command.type === "feature"
            ? featuresHold(runtimeState?.hosts ?? [])
            : null;
        if (hold) throw new Error(hold);
        return connection.call("call", command) as never;
      },
      error: (msg, fields) => logError(name, msg, fields),
      hosts: () => runtimeState?.hosts ?? [],
      // One that fails keeps nothing from the others.
      onChange: (listener) =>
        void changeListeners.add((change) => {
          try {
            listener(change);
          } catch (error) {
            logError(name, "A feature failed on a change.", { error });
          }
        }),
      open: opened.open,
      window: () => [...windows][0] ?? null,
    };
    // One that fails is left out, and the rest of the app stays.
    try {
      featureCommands.set(name, start(host) ?? {});
    } catch (error) {
      logError(name, "A feature couldn't start in the app.", { error });
    }
  }
};

// Credentials the app sealed before the runtime, with safeStorage, which
// only this app's identity opens: opened once and handed to the runtime,
// which seals them its own way. One that doesn't open is handed as such:
// the runtime goes on without it where the app before it did, and else says
// what to do. What the user must do again, it answers.
const handOver = async (connection: Connection) => {
  const files = await connection.call("sealedFiles");
  if (files.length && !safeStorage.isEncryptionAvailable())
    throw new Error(
      "Multibots can't open what it saved before this update: the system keychain isn't available. Unlock it, then try again.",
    );
  const notes: string[] = [];
  for (const path of files) {
    const saved = await readFile(join(home, path)).catch(() => null);
    if (!saved) continue;
    let value: unknown = null;
    let opened = true;
    try {
      value = JSON.parse(safeStorage.decryptString(saved)) as unknown;
    } catch (error) {
      opened = false;
      logError("runtime", "A sealed file couldn't be opened to hand over.", {
        error,
        path,
      });
    }
    const note = await connection.call("handOver", path, value, opened);
    if (note) notes.push(note);
  }
  return notes;
};

// What the user must do again after a hand-over, said once, over the
// window.
const tell = (notes: string[]) => {
  if (!notes.length) return;
  const [window] = windows;
  const options = {
    detail: notes.join("\n\n"),
    message: "Some of what Multibots saved before couldn't be opened",
    type: "warning" as const,
  };
  void (window
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options));
};

// A runtime of one's own, as `bun run dev` runs the source.
const ownRuntime = process.env.MULTIBOTS_RUNTIME?.split(" ").filter(Boolean);

// Installs the runtime when there is none, starts it, connects, and hands
// it what it needs; again whenever it stops, as when it moves to a new
// release, until it fails, which the user retries.
let reaching: Promise<void> | null = null;
const reach = () =>
  (reaching ??= (async () => {
    for (let tries = 1; ; tries += 1) {
      let connection: Connection | undefined;
      try {
        connection = await ensureRuntime({
          channel: updates().channel(),
          client: `Multibots ${app.getVersion()}`,
          onProgress: setStatus,
          runtime: ownRuntime?.length ? ownRuntime : undefined,
          verify: app.isPackaged,
        });
        tell(await handOver(connection));
        await connection.call("registerRenderer", renderCommand());
        if (flags) await connection.call("setFlags", flags);
        // A runtime of before features has no such method.
        if (can) await connection.call("windowCan", can).catch(() => {});
        connection.on("state", (next) => {
          runtimeState = next;
          pushState();
        });
        connection.on("change", (change) => {
          broadcast("multibots:change", change);
          tellFeatures(change);
        });
        connection.on("open", (url) => {
          if (/^https?:\/\//.test(url)) void shell.openExternal(url);
        });
        connection.onClose(() => {
          if (runtime !== connection) return;
          runtime = null;
          setStatus({ step: "connecting" });
          void reach();
        });
        runtimeState = await connection.call("state");
        runtime = connection;
        setStatus({ step: "connected" });
        pushState();
        tellFeatures({ botId: null });
        return;
      } catch (error) {
        connection?.close();
        logError("runtime", "Multibots' runtime could not be reached.", {
          error,
        });
        // A runtime moving to a new release is back in moments.
        if (tries < 3) {
          await delay(1000 * tries);
          continue;
        }
        setStatus({
          error: error instanceof Error ? error.message : String(error),
          step: "failed",
        });
        return;
      }
    }
  })().finally(() => {
    reaching = null;
  }));

const reportProblem = async () => {
  const url = "https://logs.wrkrsh.com/report/multibots";
  try {
    await shell.openExternal(url);
  } catch {
    const { response } = await dialog.showMessageBox({
      buttons: ["Copy link", "Cancel"],
      cancelId: 1,
      detail: url,
      message: "Couldn’t open the report form in your browser.",
      type: "warning",
    });
    if (response === 0) clipboard.writeText(url);
  }
};

// Electron's own menu, with updates in the app menu, or Help off macOS.
// Rebuilt whenever the update state relabels its item.
const setMenu = () => {
  const update = updates().menuItem();
  const template: MenuItemConstructorOptions[] = [
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        // The same key without Shift, as browsers take it.
        {
          accelerator: "CommandOrControl+=",
          acceleratorWorksWhenHidden: true,
          role: "zoomIn",
          visible: false,
        },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  if (process.platform === "darwin")
    template.unshift({
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        update,
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  template.push({
    role: "help",
    submenu: [
      ...(process.platform === "darwin" ? [] : [update]),
      {
        label: "Report a problem",
        click: () => void reportProblem(),
      },
    ],
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

// What the app's own pages may use of the computer: the microphone, the
// clipboard and full screen, and nothing else. What a feature or a site
// shows in a frame of them gets none of it.
const allowed = new Set([
  "clipboard-read",
  "clipboard-sanitized-write",
  "fullscreen",
  "media",
]);
const ownPage = (url: string) => {
  const dev = process.env.ELECTRON_RENDERER_URL;
  return url.startsWith("file:") || Boolean(dev && url.startsWith(dev));
};
const limitPermissions = () => {
  session.defaultSession.setPermissionRequestHandler(
    (_contents, permission, done, details) =>
      done(
        allowed.has(permission) &&
          details.isMainFrame &&
          ownPage(details.requestingUrl) &&
          !("mediaTypes" in details && details.mediaTypes?.includes("video")),
      ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (_contents, permission, origin, details) =>
      allowed.has(permission) &&
      details.isMainFrame &&
      ownPage(details.requestingUrl ?? origin) &&
      details.mediaType !== "video",
  );
};

const createWindow = () => {
  const background = () =>
    nativeTheme.shouldUseDarkColors ? "#18181b" : "#ffffff";
  const window = new BrowserWindow({
    icon: appIconPath,
    backgroundColor: background(),
    height: 860,
    minHeight: 560,
    minWidth: 900,
    show: false,
    title: "Multibots",
    titleBarStyle: process.platform === "darwin" ? "hidden" : "default",
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(here, "../preload/index.cjs"),
      sandbox: true,
    },
    width: 1320,
  });
  windows.add(window);
  const updateBackground = () => window.setBackgroundColor(background());
  nativeTheme.on("updated", updateBackground);
  window.once("closed", () => {
    windows.delete(window);
    nativeTheme.off("updated", updateBackground);
  });
  window.once("ready-to-show", () => window.show());
  // The window only ever shows Multibots; a link opens in the browser.
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  void load(window);
  return window;
};

// The window, in front of every other.
const show = () => {
  const window = [...windows][0] ?? createWindow();
  if (window.isMinimized()) window.restore();
  if (process.platform === "darwin") app.focus({ steal: true });
  // One still loading shows once it has drawn.
  if (window.isVisible()) window.focus();
  return window;
};
const opened = links(show);

const start = () => {
  limitPermissions();
  // An action of the app's own the user took, recorded by name and outcome.
  const act = <A extends unknown[], R>(
    name: string,
    run: (...args: A) => R | Promise<R>,
    failed: (result: R) => boolean = () => false,
  ) =>
    ipcMain.handle(`multibots:${name}`, async (_event, ...args: A) => {
      const track = (succeeded: boolean) =>
        void runtime?.call("track", name, succeeded).catch(() => {});
      try {
        const result = await run(...args);
        track(!failed(result));
        return result;
      } catch (error) {
        track(false);
        throw error;
      }
    });
  const updateFailed = (update: UpdateState) => update.status === "error";
  // Electron answers with what went wrong.
  const openPath = async (path: string) => {
    const problem = await shell.openPath(path);
    if (problem) throw new Error(problem);
  };

  ipcMain.handle("multibots:runtime-status", () => status);
  ipcMain.handle("multibots:retry-runtime", () => reach());
  ipcMain.handle("multibots:state", () => state());
  ipcMain.handle("multibots:call", (_event, command: Command) =>
    connected().then((connection) => connection.call("call", command)),
  );
  // What the runtime answers, as the window asks it; what it records goes
  // to analytics there.
  ipcMain.handle(
    "multibots:runtime",
    (_event, method: (typeof runtimeMethods)[number], ...args: unknown[]) => {
      if (!runtimeMethods.includes(method))
        throw new Error(`The runtime has no ${method}.`);
      if (method === "setFlags") flags = args[0] as string[];
      if (method === "windowCan") can = args[0] as string[];
      return connected().then((connection) =>
        (
          connection.call as (
            method: string,
            ...args: unknown[]
          ) => Promise<unknown>
        ).call(connection, method, ...args),
      );
    },
  );
  // What a feature's window asks of its part in the app.
  ipcMain.handle(
    "multibots:app-feature",
    (_event, feature: string, name: string, input: unknown) => {
      const commands = featureCommands.get(feature);
      if (!commands || !Object.hasOwn(commands, name))
        throw new Error(`The app has no ${feature} ${name}.`);
      return commands[name]!(input as never);
    },
  );
  // The window has drawn the app, also after a reload: the release works.
  ipcMain.on("multibots:ready", (event) => {
    updates().ready();
    opened.drew(event.sender);
  });
  ipcMain.on("multibots:error", (_event, error: unknown) =>
    logError("window", "The window hit an error.", { error }),
  );
  act("update-check", () => updates().check(), updateFailed);
  act("update-install", () => updates().install());
  act(
    "update-channel",
    (channel: Channel) => {
      // Followed at once; the check it starts may download for a while.
      const checked = updates().setChannel(channel);
      pushState();
      return checked;
    },
    updateFailed,
  );
  // One setup at a time: a second click joins the one under way.
  let settingUpChrome: Promise<void> | null = null;
  const setUpChrome = async () => {
    const folder = await (await connected()).call("setUpChrome");
    shell.showItemInFolder(join(folder, "manifest.json"));
    spawn(
      process.platform === "darwin" ? "open" : "google-chrome",
      process.platform === "darwin"
        ? ["-a", "Google Chrome", "chrome://extensions"]
        : ["chrome://extensions"],
      { detached: true, stdio: "ignore" },
    )
      .on("error", () => {})
      .unref();
  };
  act(
    "set-up-chrome",
    () =>
      (settingUpChrome ??= setUpChrome().finally(() => {
        settingUpChrome = null;
      })),
  );
  serveFrames(async (command) => (await connected()).call("call", command));
  act("save-pdf", (url: string, title: string) =>
    savePdf(
      BrowserWindow.getFocusedWindow(),
      url,
      title,
      app.getPath("downloads"),
    ),
  );
  act("open-folder", async (botId: string) =>
    openPath((await (await connected()).call("localPath", botId, null))!),
  );
  const copies = join(home, "opened");
  // A copy an app still holds open, as Windows won't remove, stays.
  void rm(copies, { force: true, recursive: true }).catch(() => {});
  const files = botFiles(connected, copies);
  files.serve();
  act("open-file", async (botId: string, path: string) =>
    openPath(await files.toOpen(botId, path)),
  );
  ipcMain.handle(
    "multibots:read-file",
    (_event, botId: string, path: string, most?: number) =>
      files.read(botId, path, most),
  );
  act("save-files", files.save);

  setMenu();
  startFeatures();
  if (!windows.size) createWindow();
  void reach();
  void takeLinks().catch((error: unknown) =>
    logError("links", "The app's links can't open it.", { error }),
  );
  updates().start({
    onChange(_state, menuChanged) {
      pushState();
      if (menuChanged) setMenu();
    },
    // The runtime goes on: only the windows stop.
    prepareToRestart: async () => true,
    reload: async () => {
      await Promise.all([...windows].map((window) => load(window)));
    },
  });
};

if (process.argv.slice(process.defaultApp ? 2 : 1)[0] === "render-whiteboard")
  void renderWhiteboard();
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  // A link opens here: the one it was started with, and any after.
  const openLink = (link: string | undefined) => {
    if (link) void app.whenReady().then(() => opened.open(link));
  };
  openLink(linkIn(process.argv));
  app.on("open-url", (event, link) => {
    event.preventDefault();
    openLink(link);
  });
  openLink(updates().launchLink() ?? undefined);
  app.on("second-instance", (_event, argv) => {
    void app.whenReady().then(show);
    openLink(linkIn(argv));
  });
  // Before the app is ready, and in one call, as Electron asks.
  protocol.registerSchemesAsPrivileged([framesPrivileged, filesPrivileged]);
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    if (!windows.size) createWindow();
  });
  app.on("before-quit", () => runtime?.close());
  void app.whenReady().then(start);
}
