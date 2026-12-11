import { app, type BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { linkScheme } from "../shared/links";

// The `multibots://` links another app, a browser or the system opens here:
// each is handed to the window, brought to the front, once it has drawn the
// app (./index.ts), whose features take it by name (src/features/feature.ts).

const isLink = (text: string) => text.startsWith(`${linkScheme}://`);

// The link among what the app was started with, as Windows and Linux hand
// it over.
export const linkIn = (argv: string[]) => argv.find(isLink);

// Links of the scheme open this app: on a Mac as its bundle says, on Windows
// once it says so itself, and on Linux through a desktop entry for the
// AppImage, which nothing installed.
export const takeLinks = async () => {
  if (!app.isPackaged) return;
  if (process.platform === "win32") app.setAsDefaultProtocolClient(linkScheme);
  if (process.platform !== "linux" || !process.env.APPIMAGE) return;
  const folder = join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
    "applications",
  );
  const name = "multibots-links.desktop";
  const type = `x-scheme-handler/${linkScheme}`;
  // As the desktop entry format writes a program's path: quoted, where four
  // characters take a backslash, then as a string, where each backslash is
  // two.
  const program = process.env.APPIMAGE.replace(/["`$\\%]/g, (each) =>
    each === "%" ? "%%" : each === "\\" ? "\\\\\\\\" : `\\\\${each}`,
  );
  const entry = `[Desktop Entry]
Type=Application
Name=Multibots
Exec="${program}" %u
MimeType=${type};
NoDisplay=true
`;
  const file = join(folder, name);
  if ((await readFile(file, "utf8").catch(() => null)) === entry) return;
  await mkdir(folder, { recursive: true });
  await writeFile(file, entry);
  try {
    await new Promise<void>((done, fail) =>
      execFile("xdg-mime", ["default", name, type], (error) =>
        error ? fail(error) : done(),
      ),
    );
  } catch (error) {
    // Tried again at the next start.
    await rm(file, { force: true });
    throw error;
  }
};

// Opens links in the window `show` brings to the front: the newest, as soon
// as the window has drawn the app.
export const links = (show: () => BrowserWindow) => {
  const drawn = new WeakSet<Electron.WebContents>();
  let next: string | null = null;
  const open = (link: string) => {
    if (!isLink(link)) return;
    next = link;
    deliver(show().webContents);
  };
  const deliver = (page: Electron.WebContents) => {
    if (next === null || !drawn.has(page)) return;
    page.send("multibots:link", next);
    next = null;
  };
  return {
    open,
    // A window drew the app; loaded again, it has to once more. A page the
    // app keeps it from going to starts loading too, so that isn't asked.
    drew: (page: Electron.WebContents) => {
      if (!drawn.has(page)) {
        drawn.add(page);
        page.once("did-navigate", () => drawn.delete(page));
      }
      deliver(page);
    },
  };
};
