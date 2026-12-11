import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { Change } from "@wrkrsh/multibots-runtime";
import {
  fileUrl,
  frameScheme,
  runtimeMethods,
  type AppState,
  type Bridge,
  type RuntimeMethods,
  type RuntimeStatus,
} from "../shared/bridge";

const listen =
  <T>(channel: string) =>
  (listener: (value: T) => void) => {
    const handler = (_event: IpcRendererEvent, value: T) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => void ipcRenderer.off(channel, handler);
  };

// What the runtime answers, through the app.
const runtime = Object.fromEntries(
  runtimeMethods.map((method) => [
    method,
    (...args: unknown[]) =>
      ipcRenderer.invoke("multibots:runtime", method, ...args),
  ]),
) as unknown as { [K in keyof RuntimeMethods]: Bridge[K] };

const bridge: Bridge = {
  ...runtime,
  appFeature: (feature, name, input) =>
    ipcRenderer.invoke("multibots:app-feature", feature, name, input),
  call: (command) => ipcRenderer.invoke("multibots:call", command),
  frames: `${frameScheme}://`,
  checkForUpdate: () => ipcRenderer.invoke("multibots:update-check"),
  fileUrl,
  installUpdate: () => ipcRenderer.invoke("multibots:update-install"),
  onChange: listen<Change>("multibots:change"),
  onLink: listen<string>("multibots:link"),
  onRuntime: listen<RuntimeStatus>("multibots:runtime-status"),
  onState: listen<AppState>("multibots:state"),
  openFile: (botId, path) =>
    ipcRenderer.invoke("multibots:open-file", botId, path),
  openFolder: (botId) => ipcRenderer.invoke("multibots:open-folder", botId),
  platform: process.platform,
  readFile: (botId, path, most) =>
    ipcRenderer.invoke("multibots:read-file", botId, path, most),
  ready: () => ipcRenderer.send("multibots:ready"),
  reportError: (error) => ipcRenderer.send("multibots:error", error),
  retryRuntime: () => ipcRenderer.invoke("multibots:retry-runtime"),
  runtime: () => ipcRenderer.invoke("multibots:runtime-status"),
  savePdf: (url, title) => ipcRenderer.invoke("multibots:save-pdf", url, title),
  saveFiles: (botId, paths) =>
    ipcRenderer.invoke("multibots:save-files", botId, paths),
  setChannel: (channel) =>
    ipcRenderer.invoke("multibots:update-channel", channel),
  setUpChrome: () => ipcRenderer.invoke("multibots:set-up-chrome"),
  state: () => ipcRenderer.invoke("multibots:state"),
};

contextBridge.exposeInMainWorld("multibots", bridge);
