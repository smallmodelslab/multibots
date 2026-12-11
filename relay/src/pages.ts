import { DurableObject } from "cloudflare:workers";

import { framePolicy, frameSandbox } from "../../src/shared/frame";
import type { Env } from "./env";

// The pages users share from Multibots (src/runtime/features/pages.ts): each
// a bot's own HTML, whole in one document, that anyone with its link may
// open. As with webhooks there are no accounts: a page is a Durable Object
// named by its id, the first half of the SHA-256 of a secret only the bot's
// servers hold, so only they put it here, change it and take it away.
//
// PUT /page/<id>       Authorization: Bearer <secret>, and {"title", "html"}:
//                      200 with {"url"}, its link, kept until it is deleted.
// DELETE /page/<id>    Authorization: Bearer <secret>: 204, the page
//                      forgotten and its link dead for good: a PUT, as of a
//                      server that has yet to hear of it, answers 410.
// GET /page/<id>       The page as a visitor opens it: our own bar, with
//                      Download PDF, over a frame.
// GET /page/<id>/view  What that frame shows: the bot's HTML, sandboxed
//                      (src/shared/frame.ts).

// The largest document a page may be, its images in it.
export const pageLimit = 16 * 1024 * 1024;

// In a browser, which lets no script open a tab of its own accord, the page's
// links open in one, and it may print itself.
const sandbox = `${frameSandbox} allow-popups allow-popups-to-escape-sandbox allow-modals`;

// A value in SQLite holds at most 2 MB.
const piece = 1_900_000;

export class Page extends DurableObject<Env> {
  // Whether it is put here: not once it was taken down.
  async publish(title: string, html: string) {
    if (await this.ctx.storage.get("gone")) return false;
    const bytes = new TextEncoder().encode(html);
    const { sql } = this.ctx.storage;
    await this.ctx.storage.put("title", title);
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        "CREATE TABLE IF NOT EXISTS pieces (part INTEGER PRIMARY KEY, data BLOB NOT NULL)",
      );
      sql.exec("DELETE FROM pieces");
      for (let part = 0; part * piece < bytes.byteLength; part += 1)
        sql.exec(
          "INSERT INTO pieces (part, data) VALUES (?, ?)",
          part,
          bytes.slice(part * piece, (part + 1) * piece),
        );
    });
    return true;
  }

  // Its title, or null when there is no such page.
  async title() {
    return (await this.ctx.storage.get<string>("title")) ?? null;
  }

  async html() {
    if ((await this.title()) === null) return null;
    return new Blob(
      this.ctx.storage.sql
        .exec<{ data: ArrayBuffer }>("SELECT data FROM pieces ORDER BY part")
        .toArray()
        .map(({ data }) => data),
    ).arrayBuffer();
  }

  async forget() {
    if ((await this.title()) === null) return;
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put("gone", true);
  }
}

const escaped = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) => `&#${String(character.charCodeAt(0))};`,
  );

// What every answer about a page says: nothing keeps a copy, so one no
// longer shared is gone at once, and search engines leave it out.
const headers = {
  "cache-control": "no-store",
  "content-type": "text/html; charset=utf-8",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

const style = `
:root { color-scheme: light dark; }
body { background: light-dark(#fff, #18181b); color: light-dark(#1d1d1f, #f4f4f5); display: flex; flex-direction: column; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; height: 100dvh; margin: 0; }
header { align-items: center; display: flex; gap: 12px; padding: 8px 12px 8px 20px; position: relative; }
header::after { background: linear-gradient(light-dark(#fff, #18181b), transparent); content: ""; height: 12px; inset: 100% 0 auto; pointer-events: none; position: absolute; }
h1 { flex: 1; font-size: 13px; font-weight: 600; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button { background: light-dark(#1d1d1f, #f4f4f5); border: 0; border-radius: 8px; color: light-dark(#fff, #18181b); cursor: pointer; font: inherit; font-weight: 500; padding: 5px 12px; }
button:hover { opacity: 0.85; }
button:active { opacity: 0.7; }
button:focus-visible { outline: 2px solid light-dark(#497bd6, #8ab4f8); outline-offset: 2px; }
iframe { border: 0; flex: 1; min-height: 0; width: 100%; }
main { margin: auto; padding: 24px; text-align: center; }`;

// The frame prints itself, whole, however much of it shows.
const script = `
const frame = document.querySelector("iframe");
const print = () => frame.contentWindow.postMessage({ type: "print" }, "*");
document.querySelector("button").addEventListener("click", print);
addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "p") {
    event.preventDefault();
    print();
  }
});`;

const shell = (status: number, title: string, body: string, code = "") => {
  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)}</title>
<style nonce="${nonce}">${style}</style>
</head>
<body>${body}${code && `<script nonce="${nonce}">${code}</script>`}</body>
</html>`,
    {
      headers: {
        ...headers,
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
      status,
    },
  );
};

const gone = () =>
  shell(404, "Page not found", "<main>This page isn’t shared.</main>");

// A request about a page, of this id; `secret` is the one it shows, checked to
// be the page's, if it shows any.
export const answerPage = async (
  request: Request,
  env: Env,
  id: string,
  view: boolean,
  secret: boolean,
  readBody: (limit: number) => Promise<string | null>,
): Promise<Response> => {
  const page = env.PAGES.getByName(id);
  const url = new URL(request.url);
  const link = `${url.origin}/page/${id}`;
  if (request.method === "GET" && view) {
    // Only in its frame: by itself it could lead its visitor elsewhere.
    const into = request.headers.get("sec-fetch-dest");
    if (into && into !== "iframe") return Response.redirect(link, 302);
    const html = await page.html();
    if (html === null) return gone();
    return new Response(html, {
      headers: {
        ...headers,
        "content-security-policy": `${framePolicy}; frame-ancestors 'self'; sandbox ${sandbox}`,
      },
    });
  }
  if (request.method === "GET") {
    const title = await page.title();
    if (title === null) return gone();
    return shell(
      200,
      title,
      `<header><h1>${escaped(title)}</h1><button type="button">Download PDF</button></header><iframe sandbox="${sandbox}" src="/page/${id}/view" title="${escaped(title)}"></iframe>`,
      script,
    );
  }
  if (view || !["DELETE", "PUT"].includes(request.method))
    return new Response(null, { status: 405 });
  if (!secret) return new Response(null, { status: 401 });
  const from = request.headers.get("cf-connecting-ip") ?? "";
  if (!(await env.COMPUTERS.limit({ key: from })).success)
    return new Response(null, { status: 429 });
  if (request.method === "DELETE") {
    await page.forget();
    return new Response(null, { status: 204 });
  }
  const body = await readBody(pageLimit);
  if (body === null) return new Response(null, { status: 413 });
  let shared: { html?: unknown; title?: unknown } = {};
  try {
    shared = Object(JSON.parse(body)) as typeof shared;
  } catch {
    // Turned down below.
  }
  const { html, title } = shared;
  if (typeof html !== "string" || typeof title !== "string" || !title)
    return new Response(null, { status: 400 });
  if (!(await page.publish(title.slice(0, 200), html)))
    return new Response(null, { status: 410 });
  return Response.json({ url: link });
};
