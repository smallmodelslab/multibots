import { BrowserWindow, dialog, protocol, type CustomScheme } from "electron";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Command } from "@wrkrsh/multibots-runtime";
import { frameScheme } from "../shared/bridge";
import { framePolicy, frameSandbox } from "../shared/frame";

// What a bot's features show of the bot's own making, such as a page's HTML,
// each in a frame with an address and an origin of its own, so nothing in it
// reaches the window (../shared/frame.ts): multibots-frame://<feature>/<bot>/
// <path> is what the feature's `frame` command answers for that path.

// What its scheme may do, for `protocol.registerSchemesAsPrivileged`.
export const framesPrivileged: CustomScheme = {
  privileges: { secure: true, standard: true },
  scheme: frameScheme,
};

export const serveFrames = (ask: (command: Command) => Promise<unknown>) =>
  protocol.handle(frameScheme, async ({ url }) => {
    const { hostname: feature, pathname } = new URL(url);
    const [, botId, ...path] = pathname.split("/").map(decodeURIComponent);
    const headers = {
      "cache-control": "no-store",
      "content-security-policy": `${framePolicy}; sandbox ${frameSandbox}`,
      "content-type": "text/html; charset=utf-8",
      "permissions-policy":
        "camera=(), display-capture=(), geolocation=(), microphone=()",
    };
    try {
      const html = await ask({
        botId,
        feature,
        input: path.join("/"),
        name: "frame",
        type: "feature",
      });
      return new Response(html as string, { headers });
    } catch {
      return new Response(null, { headers, status: 404 });
    }
  });

// Saves what a frame shows as a PDF where the user picks, named `title` to
// start with: drawn in a hidden window, whole, as it opens.
export const savePdf = async (
  over: BrowserWindow | null,
  url: string,
  title: string,
  folder: string,
) => {
  if (new URL(url).protocol !== `${frameScheme}:`)
    throw new Error("Only what a bot made is saved as a PDF.");
  const name = title.replace(/[/\\:*?"<>|]/g, " ").trim() || "Page";
  const options = {
    defaultPath: join(folder, `${name}.pdf`),
    filters: [{ extensions: ["pdf"], name: "PDF" }],
  };
  const { canceled, filePath } = await (over
    ? dialog.showSaveDialog(over, options)
    : dialog.showSaveDialog(options));
  if (canceled || !filePath) return;
  const window = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const drawn = window.loadURL(url).then(() =>
      window.webContents.printToPDF({
        preferCSSPageSize: true,
        printBackground: true,
      }),
    );
    // One whose script never ends never draws.
    const pdf = await Promise.race([
      drawn,
      new Promise<null>((done) => setTimeout(done, 30_000, null)),
    ]);
    if (!pdf) throw new Error("This can't be saved as a PDF: it never loads.");
    await writeFile(filePath, pdf);
  } finally {
    window.destroy();
  }
};
