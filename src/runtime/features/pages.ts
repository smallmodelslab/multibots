import { tool } from "ai";
import { randomBytes, randomUUID } from "node:crypto";
import { extname, resolve, sep } from "node:path";
import { z } from "zod";

import type {
  PageCard,
  PageData,
  PageInfo,
  PagesCommands,
} from "../../shared/features/pages";
import {
  defineCard,
  defineFeature,
  type FeatureHost,
  type Kept,
} from "../features";
import { documentOf } from "./pages/document";

// Pages: work a bot turns into a report, a dashboard or a tracker of its own
// HTML, which stays in its library and which it edits in place. Its numbers
// are kept apart from its layout, so a routine refreshes them without
// touching the rest. The user shares one by a link anyone opens, which the
// relay serves (relay/src/pages.ts) and each change keeps current.

// `pages.json`: the pages a bot has, by id. Each says when this of it was
// written, and its link apart, which a merge of two servers' goes by, so one
// deleted is kept as such. In the folder the bots share, it is those of
// deleted bots whose link is still to be taken down.
type Page = Omit<PageInfo, "shared"> & {
  wrote: number;
  deleted?: true;
  link: Link;
};
// What the relay takes a page's changes by, no more secret from the bot than
// the page itself, which it could put on the internet with its shell; its
// address while it is shared; and `at`, the page's as the link shows it. Each
// time it is shared anew it has another secret, made before, so two servers
// that share it apart share it at the one address.
type Link = { secret: string; url: string | null; at: number; wrote: number };
type Pages = { [id: string]: Page };
// `pages/<id>.json`: what a page holds; null once it is deleted.
type Content = { html: string; data: PageData } | null;

const contentFile = (id: string) => `pages/${id}.json`;
const largestText = 1_000_000;
const largestImages = 8 * 1024 * 1024;

const pagesOf = (host: FeatureHost, botId: string) =>
  host.bot(botId).read<Pages>("pages.json", {});

const gone = () => new Error("That page is gone.");
const pageOf = async (host: FeatureHost, botId: string, id: string) => {
  const pages = await pagesOf(host, botId);
  const page = Object.hasOwn(pages, id) ? pages[id] : undefined;
  if (!page || page.deleted) throw gone();
  return page;
};
const contentOf = async (host: FeatureHost, botId: string, id: string) => {
  const content = await host.bot(botId).read<Content>(contentFile(id), null);
  if (!content) throw gone();
  return content;
};

// Changes what `pages.json` says of a page, unless it is gone, and answers
// what it then says.
const change = async (
  host: FeatureHost,
  botId: string,
  id: string,
  next: (now: number) => Partial<Page>,
) => {
  const pages = await host
    .bot(botId)
    .update<Pages>("pages.json", {}, (pages) => {
      const page = pages[id];
      if (!page || page.deleted) throw gone();
      const now = Math.max(Date.now(), page.wrote + 1);
      return { ...pages, [id]: { ...page, ...next(now), wrote: now } };
    });
  return pages[id]!;
};

// Changes what it says of a page's link, its page deleted or not.
const relink = (kept: Kept, id: string, next: Partial<Link>) =>
  kept.update<Pages>("pages.json", {}, (pages) => {
    const page = pages[id];
    if (!page) return pages;
    const wrote = Math.max(Date.now(), page.link.wrote + 1);
    return {
      ...pages,
      [id]: { ...page, link: { ...page.link, ...next, wrote } },
    };
  });
const unshared = () => ({
  at: 0,
  secret: randomBytes(32).toString("hex"),
  url: null,
});

const titled = (title: string) => title.trim().slice(0, 100) || "Page";

const imageTypes: { [extension: string]: string } = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};
const image = /(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi;

// A page's HTML with the images of the bot's folder it shows in it, as it
// can load nothing. One it can't have fails it when `strict`, as the bot
// writes the page, and else is left out, as one deleted since.
const withImages = async (
  host: FeatureHost,
  botId: string,
  html: string,
  strict = false,
) => {
  const root = host.bot(botId).folder;
  const found = new Map<string, string>();
  let total = 0;
  for (const [, , , path] of html.matchAll(image)) {
    if (!path || path.startsWith("data:") || found.has(path)) continue;
    found.set(path, "data:,");
    try {
      const type = imageTypes[extname(path).toLowerCase()];
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path) || !type)
        throw new Error("is not an image file in your folder");
      const file = resolve(root, decodeURI(path));
      if (!file.startsWith(root + sep))
        throw new Error("is outside your folder");
      const about = await host.disk.lstat(file).catch(() => null);
      if (!about?.isFile()) throw new Error("is not in your folder");
      total += about.size;
      if (total > largestImages)
        throw new Error("takes the page's images over 8 MB: make them smaller");
      const data = await host.disk.readFile(file);
      found.set(path, `data:${type};base64,${data.toString("base64")}`);
    } catch (error) {
      if (strict)
        throw new Error(
          `The image ${path} ${error instanceof Error ? error.message : String(error)}.`,
          { cause: error },
        );
    }
  }
  return html.replace(
    image,
    (_all, before: string, quote: string, path: string) =>
      `${before}${quote}${found.get(path) ?? path}${quote}`,
  );
};

const documentFor = async (
  host: FeatureHost,
  botId: string,
  id: string,
  title: string,
  shared: boolean,
) => {
  const { data, html } = await contentOf(host, botId, id);
  return documentOf({
    data,
    html: await withImages(host, botId, html),
    shared,
    title,
  });
};

// What a page holds is changed one at a time, and so is what its link shows,
// so that is never put back after the user stopped sharing it.
const turns = new Map<string, Promise<unknown>>();
const inTurn = <T>(
  host: FeatureHost,
  of: "link" | "page",
  id: string,
  work: () => Promise<T>,
) => {
  const key = `${host.id} ${of} ${id}`;
  const done = (turns.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  turns.set(key, done);
  void done
    .catch(() => {})
    .then(() => {
      if (turns.get(key) === done) turns.delete(key);
    });
  return done;
};

// What the relay answers about a page, by its secret: 410 once its link is
// taken down, by this server or another.
const ask = async (
  host: FeatureHost,
  secret: string,
  init: { method: "DELETE" | "PUT"; body?: string },
) => {
  const id = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(0, 32);
  let answer: Response;
  try {
    answer = await host.relay(`/page/${id}`, {
      ...init,
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error("The page's link can't be reached now. Try again later.", {
      cause: error,
    });
  }
  if (answer.status === 413)
    throw new Error("The page is too large to share: make its images smaller.");
  if (!answer.ok && answer.status !== 410)
    throw new Error(
      `The page's link can't be changed now (${answer.status}). Try again later.`,
    );
  return answer;
};

// Puts a page at its link as it is now: one it is given when `anew`, and
// none else for a page that has none.
const publish = (host: FeatureHost, botId: string, id: string, anew = false) =>
  inTurn(host, "link", id, async () => {
    const kept = host.bot(botId);
    for (;;) {
      const { at, link, title } = await pageOf(host, botId, id);
      if (!link.url && !anew) return null;
      const html = await documentFor(host, botId, id, title, true);
      const answer = await ask(host, link.secret, {
        body: JSON.stringify({ html, title }),
        method: "PUT",
      });
      if (answer.status === 410) {
        // Another server stopped sharing it meanwhile.
        await relink(kept, id, unshared());
        continue;
      }
      const { url } = (await answer.json()) as { url: string };
      await relink(kept, id, { at, url });
      return url;
    }
  });

// After a change, what its link shows, if it has one; what kept it from
// showing the change is answered, for the bot to say, and the page says that
// its link is behind.
const keepShared = (host: FeatureHost, botId: string, id: string) =>
  publish(host, botId, id).then(
    () => "",
    (error: unknown) =>
      ` Its shared link still shows it as it was before: ${error instanceof Error ? error.message : String(error)}`,
  );

const unshare = (host: FeatureHost, kept: Kept, id: string) =>
  inTurn(host, "link", id, async () => {
    const link = (await kept.read<Pages>("pages.json", {}))[id]?.link;
    if (!link?.url) return;
    await ask(host, link.secret, { method: "DELETE" });
    await relink(kept, id, unshared());
  });

// Takes down the links of deleted pages that still have one: of a deleted
// bot's, or one shared on a server while another deleted it.
const takeDown = async (host: FeatureHost, kept: Kept) => {
  const pages = await kept.read<Pages>("pages.json", {});
  for (const { deleted, id, link } of Object.values(pages))
    if (deleted && link.url) await unshare(host, kept, id);
};
const checked = (html: string, data: PageData) => {
  if (html.length > largestText)
    throw new Error("A page's HTML is at most 1 MB.");
  if (JSON.stringify(data).length > largestText)
    throw new Error("A page's data is at most 1 MB.");
};

const dataInput = z.record(z.string(), z.unknown());

export const pages = defineFeature<PagesCommands>({
  // All but `run`, which wakes the bot.
  anytime: ["data", "delete", "frame", "list", "rename", "share", "unshare"],
  cards: {
    page: defineCard<PageCard>({
      text: ({ data }) => `Page: ${data.title}`,
    }),
  },
  commands: {
    data: async (id, { botId, host }) => {
      await pageOf(host, botId!, id);
      return (await contentOf(host, botId!, id)).data;
    },
    delete: async (id, { botId, host }) => {
      const kept = host.bot(botId!);
      await unshare(host, kept, id);
      await change(host, botId!, id, () => ({ deleted: true }));
      await inTurn(host, "page", id, () => kept.write(contentFile(id), null));
      return null;
    },
    frame: async (id, { botId, host }) => {
      const { title } = await pageOf(host, botId!, id);
      return documentFor(host, botId!, id, title, false);
    },
    list: async (_input, { botId, host }) =>
      Object.values(await pagesOf(host, botId!))
        .filter(({ deleted }) => !deleted)
        .sort((a, b) => b.at - a.at)
        .map(({ at, id, layoutAt, link, title }) => ({
          at,
          id,
          layoutAt,
          shared: link.url ? { current: link.at === at, url: link.url } : null,
          title,
        })),
    rename: async ({ page, title }, { botId, host }) => {
      await change(host, botId!, page, (at) => ({
        at,
        title: titled(title),
      }));
      // Its link follows; one that can't be reached says it is behind.
      void keepShared(host, botId!, page);
      return null;
    },
    run: async ({ page, routine }, { botId, host }) => {
      const { title } = await pageOf(host, botId!, page);
      await host.routines.run(
        botId!,
        routine,
        `The user pressed a button on your page "${title}" (${page}), which runs one of your routines now.`,
      );
      return null;
    },
    share: async (id, { botId, host }) =>
      (await publish(host, botId!, id, true))!,
    unshare: async (id, { botId, host }) => {
      await unshare(host, host.bot(botId!), id);
      return null;
    },
  },
  // A deleted bot's links go with it.
  onDelete: async ({ botId, host }) => {
    const left = Object.values(await pagesOf(host, botId)).filter(
      ({ link }) => link.url,
    );
    if (!left.length) return;
    await host.shared.update<Pages>("pages.json", {}, (pages) => ({
      ...pages,
      ...Object.fromEntries(
        left.map((page) => [page.id, { ...page, deleted: true, title: "" }]),
      ),
    }));
    void takeDown(host, host.shared).catch(() => {});
  },
  // Each page as it was written last, and its link as that was.
  merge: (file, older, newer) => {
    if (file !== "pages.json") return;
    const merged = { ...(newer as Pages) };
    for (const [id, before] of Object.entries(older as Pages)) {
      const now = merged[id];
      const page = now && now.wrote >= before.wrote ? now : before;
      const link =
        now && now.link.wrote >= before.link.wrote ? now.link : before.link;
      merged[id] = page.link === link ? page : { ...page, link };
    }
    return merged;
  },
  // Reading its own page changes nothing; making and changing one are checked.
  harmless: { read_page: true },
  name: "pages",
  // Until the relay can be reached, and as a server starts.
  tick: (host) => takeDown(host, host.shared).catch(() => {}),
  prompt: async ({ botId, host }) => {
    const pages = Object.values(await pagesOf(host, botId));
    if (pages.some(({ deleted, link }) => deleted && link.url))
      void takeDown(host, host.bot(botId)).catch(() => {});
    const all = pages.filter(({ deleted }) => !deleted);
    return all.length
      ? `Your pages, which the user opens from your library: ${JSON.stringify(all.map(({ id, link, title }) => ({ id, title, ...(link.url && { sharedWith: "anyone with its link" }) })))}. Change one with edit_page rather than making another, so links to it keep working.`
      : "";
  },
  tools: ({ botId, card, host }) => {
    // A page shows its card once in a run, however many times it changes.
    const shown = new Set<string>();
    const show = async (page: string, title: string) => {
      if (shown.has(page)) return;
      shown.add(page);
      await card<PageCard>("page", { page, title });
    };
    return {
      make_page: tool({
        description: `Make a page: a report, dashboard or tracker the user comes back to or shares, which stays in your library and which you keep editing in place. Keep quick answers in chat. It shows as a card in your conversation. Only the user shares a page, with Share on it.
html is what goes in <body>: plain semantic HTML with the answer first, and <style> and <script> of your own where needed. It loads nothing from the internet: no libraries, fonts, images or requests. Show images from your folder with <img src="path/in/folder.png">. Base styles are there, light and dark: headings, tables (class "number" on figures), figure and figcaption, class "row" around class "stat" tiles (<div class="stat"><strong>42</strong><span>Signups</span></div>), buttons, selects. Colour with var(--text), --text-secondary, --panel, --border, --good, --bad, and charts with var(--chart-1) to --chart-6; draw them as inline SVG with a viewBox, each in a <figure> with a <figcaption>.
Keep every number that changes in data, not in html, and draw from it in a script: page.onData((data) => { … }) runs with data now and each time it changes, so it must draw from scratch and keep the viewer's choices. Filters, tabs and switches are your own controls and script, changing only the viewer's view.
<button data-routine="<a routine's id>">Refresh</button> runs that routine of yours once the user confirms. To keep a page current, set a routine that gets the numbers and calls edit_page with data alone.`,
        execute: async ({ data, html, title: wanted }) => {
          checked(html, data);
          await withImages(host, botId, html, true);
          const id = randomUUID();
          const title = titled(wanted);
          const now = Date.now();
          await host.bot(botId).write(contentFile(id), { data, html });
          await host.bot(botId).update<Pages>("pages.json", {}, (pages) => ({
            ...pages,
            [id]: {
              at: now,
              id,
              layoutAt: now,
              link: { ...unshared(), wrote: now },
              title,
              wrote: now,
            },
          }));
          await show(id, title);
          return `Made the page ${id}. The user sees its card.`;
        },
        inputSchema: z.object({
          title: z.string().trim().min(1).max(100),
          html: z.string().min(1),
          data: dataInput.default({}),
        }),
      }),
      edit_page: tool({
        description:
          "Change one of your pages in place: its numbers with data (each name given replaces that value whole; the layout stays as it is), its layout with edits (each find, text of its html that occurs once, replaced), or its title. Read it with read_page before editing html you can't see. When the user comments on parts of it, change only those parts.",
        execute: async ({ data, edits = [], page: id, title }) => {
          await pageOf(host, botId, id);
          // A step's calls run at once, so two may change the one page.
          await inTurn(host, "page", id, async () => {
            const before = await contentOf(host, botId, id);
            let { html } = before;
            for (const { find, replace } of edits) {
              const found = html.split(find).length - 1;
              if (found !== 1)
                throw new Error(
                  `${JSON.stringify(find.slice(0, 80))} occurs ${found} times in the page's html, not once. Nothing was changed.`,
                );
              html = html.replace(find, () => replace);
            }
            const next = { data: { ...before.data, ...data }, html };
            checked(next.html, next.data);
            if (edits.length) await withImages(host, botId, html, true);
            if (edits.length || data)
              await host.bot(botId).write(contentFile(id), next);
          });
          const page = await change(host, botId, id, (at) => ({
            at,
            ...(title && { title: titled(title) }),
            ...(edits.length && { layoutAt: at }),
          }));
          const behind = await keepShared(host, botId, id);
          if (edits.length || title) await show(id, page.title);
          return `Changed the page.${behind}`;
        },
        inputSchema: z.object({
          page: z.string().describe("The page's id"),
          data: dataInput.optional(),
          edits: z
            .array(z.object({ find: z.string().min(1), replace: z.string() }))
            .optional(),
          title: z.string().trim().min(1).max(100).optional(),
        }),
      }),
      read_page: tool({
        description: "Read one of your pages: its title, html and data.",
        execute: async ({ page: id }) => {
          const { title } = await pageOf(host, botId, id);
          return { title, ...(await contentOf(host, botId, id)) };
        },
        inputSchema: z.object({ page: z.string().describe("The page's id") }),
      }),
    };
  },
});
