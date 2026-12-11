import type { PageData } from "../../../shared/features/pages";

// A page as one document: the bot's HTML, under the styles every page starts
// from and the script that hands it its numbers and speaks to what shows it.

// The chart colours are told apart by colour-blind readers in this order, in
// both appearances.
const style = `
:root {
  color-scheme: light dark;
  --background: light-dark(#ffffff, #18181b);
  --panel: light-dark(#f6f6f7, #202024);
  --border: light-dark(#e7e7ea, #333338);
  --text: light-dark(#1d1d1f, #f4f4f5);
  --text-secondary: light-dark(#5e5e66, #c4c4cd);
  --accent: light-dark(#1d1d1f, #f4f4f5);
  --accent-text: light-dark(#ffffff, #18181b);
  --good: light-dark(#1f9d55, #68d99a);
  --bad: light-dark(#d32f2f, #ff9292);
  --focus: light-dark(#497bd6, #8ab4f8);
  --chart-1: light-dark(#257de0, #338ced);
  --chart-2: light-dark(#f47230, #e76624);
  --chart-3: light-dark(#00b894, #00a888);
  --chart-4: light-dark(#f2a600, #d28e05);
  --chart-5: light-dark(#ee7fac, #e24d8b);
  --chart-6: light-dark(#008a17, #0aac23);
}
* { box-sizing: border-box; }
html { background: var(--background); }
body { color: var(--text); font: 14px/1.55 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, Roboto, sans-serif; -webkit-font-smoothing: antialiased; margin: 0 auto; max-width: 960px; overflow-wrap: break-word; padding: clamp(20px, 4vw, 40px); }
h1, h2, h3 { letter-spacing: -0.01em; line-height: 1.25; margin: 1.6em 0 0.5em; text-wrap: balance; }
h1 { font-size: 26px; }
h2 { font-size: 18px; }
h3 { font-size: 15px; }
body > :first-child, main > :first-child, header > :first-child { margin-top: 0; }
p, ul, ol { margin: 0 0 1em; }
a { color: light-dark(#2563eb, #91baff); }
img, svg, canvas, video { height: auto; max-width: 100%; }
svg text { fill: var(--text-secondary); font-size: 12px; line-height: 1; }
figure { margin: 1.5em 0; }
figcaption, caption { color: var(--text-secondary); font-size: 13px; margin-bottom: 8px; text-align: start; }
table { border-collapse: collapse; margin: 1em 0; width: 100%; }
th, td { border-bottom: 1px solid var(--border); padding: 8px 12px 8px 0; text-align: start; vertical-align: top; }
th { color: var(--text-secondary); font-weight: 500; }
:is(th, td):last-child { padding-right: 0; }
.number { font-variant-numeric: tabular-nums; text-align: end; }
.row { display: grid; gap: 24px; grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr)); margin: 1.5em 0; }
.stat { display: flex; flex-direction: column-reverse; }
.stat strong { font-size: 28px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.2; }
.stat span { color: var(--text-secondary); }
button, select, input { background: var(--background); border: 1px solid light-dark(#d5d5da, #505059); border-radius: 8px; color: inherit; font: inherit; font-size: 13px; padding: 5px 12px; }
select { padding-left: 7px; }
input[type="checkbox"], input[type="radio"] { accent-color: var(--accent); margin: 0 6px 0 0; }
button { cursor: pointer; font-weight: 500; }
button:hover:not(:disabled) { background: var(--panel); }
button:active:not(:disabled) { opacity: 0.7; }
button:disabled { cursor: default; opacity: 0.45; }
button[data-routine] { background: var(--accent); border-color: transparent; color: var(--accent-text); }
button[data-routine]:hover:not(:disabled, [aria-disabled="true"]) { background: var(--accent); opacity: 0.85; }
button[data-routine][aria-disabled="true"] { background: color-mix(in oklab, var(--accent) 45%, var(--background)); cursor: default; position: relative; }
button[data-routine][aria-disabled="true"]:active { opacity: 1; }
button[data-routine][aria-disabled="true"]:is(:hover, :focus-visible, :focus)::after { background: var(--background); border-radius: 8px; bottom: calc(100% + 6px); box-shadow: 0 2px 12px rgb(0 0 0 / 0.18); color: var(--text); content: "Only its owner can use this"; font-weight: 400; inset-inline-start: 0; padding: 4px 10px; position: absolute; white-space: nowrap; }
button[aria-selected="true"], button[aria-pressed="true"] { background: color-mix(in oklab, var(--text) 10%, var(--background)); }
:is(button, select, input, a):focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
[hidden] { display: none !important; }
[data-multibots-picking], [data-multibots-picking] * { cursor: crosshair !important; }
[data-multibots-over] { outline: 2px solid var(--focus) !important; outline-offset: 4px !important; }
[data-multibots-marked] { outline: 2px dashed var(--focus) !important; outline-offset: 4px !important; }
@media print {
  :root { color-scheme: light; }
  body { max-width: none; padding: 0; }
  button[data-routine] { display: none; }
  figure, tr, .stat { break-inside: avoid; }
  h1, h2, h3 { break-after: avoid; }
  [data-multibots-over], [data-multibots-marked] { outline: none !important; }
}
@page { margin: 16mm; }`;

// In the page, before anything of the bot's. Plain text, not a function's
// source: each bundler this passes through rewrites functions its own way.
const script = `(() => {
  const root = document.documentElement;
  const shared = root.hasAttribute("data-shared");
  const listeners = [];
  const tell = (message) => parent.postMessage(message, "*");
  const loaded = (run) => document.readyState === "loading" ? addEventListener("DOMContentLoaded", run) : run();
  let data = JSON.parse(document.getElementById("multibots-data").textContent);
  window.page = {
    get data() { return data; },
    onData(listener) {
      listeners.push(listener);
      loaded(() => listener(data));
    },
  };

  // Parts of the page, to comment on: each a thing of its own, rather than a
  // cell of its table or a bar of its chart.
  const parts = "figure, table, svg, canvas, img, video, h1, h2, h3, h4, p, li, dl, blockquote, pre, button, .stat";
  const pathOf = (element) => {
    const path = [];
    for (let at = element; at && at !== document.body; at = at.parentElement) {
      if (at.id && document.querySelectorAll("#" + CSS.escape(at.id)).length === 1) {
        path.unshift("#" + CSS.escape(at.id));
        return path.join(" > ");
      }
      const alike = [...at.parentElement.children].filter((each) => each.localName === at.localName);
      path.unshift(at.localName + (alike.length > 1 ? ":nth-of-type(" + (alike.indexOf(at) + 1) + ")" : ""));
    }
    return ["body", ...path].join(" > ");
  };
  const short = (text, length) => {
    const line = (text ?? "").replace(/\\s+/g, " ").trim();
    return line.length > length ? line.slice(0, length) + "…" : line;
  };
  const headingOver = (element) => {
    let last = null;
    for (const heading of document.querySelectorAll("h1, h2, h3, h4")) {
      if (!(heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      last = heading;
    }
    return last?.textContent;
  };
  const kinds = { canvas: "Chart", figure: "Chart", img: "Image", svg: "Chart", table: "Table", video: "Video" };
  const nameOf = (element) => {
    const own = element.querySelector("figcaption, caption")?.textContent ?? element.getAttribute("aria-label") ?? element.getAttribute("alt");
    if (own) return short(own, 60);
    const kind = kinds[element.localName];
    if (!kind) return short(element.textContent, 60) || element.localName;
    const heading = headingOver(element);
    return heading ? kind + " under " + short(heading, 45) : kind;
  };
  const bare = /\\s?data-multibots-[a-z]+(="")?/g;
  const pick = (element, words) => {
    const { height, left, top, width } = element.getBoundingClientRect();
    tell({
      type: "picked",
      picked: {
        at: { height, left, top, width },
        html: short(element.outerHTML.replace(bare, ""), 300),
        name: words ? "“" + short(words, 60) + "”" : nameOf(element),
        path: pathOf(element),
        words: short(words, 500),
      },
    });
  };
  const pickWords = () => {
    const selection = getSelection();
    const words = selection.toString().trim();
    if (!words) return false;
    const { commonAncestorContainer: holder } = selection.getRangeAt(0);
    pick(holder.nodeType === Node.ELEMENT_NODE ? holder : holder.parentElement, words);
    return true;
  };
  let commenting = false;
  let marked = [];
  let over = null;
  const point = (element) => {
    over?.removeAttribute("data-multibots-over");
    over = element;
    over?.setAttribute("data-multibots-over", "");
  };
  const partAt = (target) => {
    const part = target.closest?.(parts) ?? target;
    return part === document.body || part === root ? null : (part.closest("figure, table, svg") ?? part);
  };
  const mark = () => {
    for (const element of document.querySelectorAll("[data-multibots-marked]")) element.removeAttribute("data-multibots-marked");
    for (const path of marked) {
      try {
        document.querySelector(path)?.setAttribute("data-multibots-marked", "");
      } catch {}
    }
  };
  // Ahead of the page's own listeners, which do nothing while a part is picked.
  const during = (type, act) => addEventListener(type, (event) => {
    if (!commenting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    act?.(event);
  }, true);
  addEventListener("pointerover", (event) => commenting && point(partAt(event.target)), true);
  root.addEventListener("pointerleave", () => point(null));
  during("click", (event) => {
    if (pickWords()) return;
    const part = partAt(event.target);
    if (part) pick(part, "");
  });
  during("submit");
  during("change");

  addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-routine]");
    if (button && !shared) tell({ routine: button.dataset.routine, type: "run" });
    // A link out of the page opens in the browser.
    const link = event.target.closest?.("a[href]");
    if (!link || link.getAttribute("href").startsWith("#")) return;
    if (shared) {
      link.rel = "noopener noreferrer";
      link.target = "_blank";
    } else {
      event.preventDefault();
      tell({ type: "open", url: link.href });
    }
  });
  if (shared) {
    const disable = () => {
      for (const button of document.querySelectorAll('[data-routine]:not([aria-disabled="true"])')) {
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("aria-description", "Only its owner can use this");
      }
    };
    loaded(() => {
      disable();
      new MutationObserver(disable).observe(document.body, { childList: true, subtree: true });
    });
  }

  addEventListener("keydown", (event) => {
    if (event.key === "Escape") tell({ key: "escape", type: "key" });
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      tell({ key: "comment", type: "key" });
    }
  });
  let scrolling = 0;
  addEventListener("scroll", () => {
    cancelAnimationFrame(scrolling);
    scrolling = requestAnimationFrame(() => tell({ top: scrollY, type: "scrolled" }));
  }, { passive: true });
  addEventListener("message", ({ data: said, source }) => {
    if (source !== parent) return;
    if (said.type === "data") {
      data = said.data;
      for (const listener of listeners) listener(data);
      mark();
    } else if (said.type === "commenting") {
      const began = said.on && !commenting;
      commenting = said.on;
      marked = said.marked;
      root.toggleAttribute("data-multibots-picking", commenting);
      if (!commenting) point(null);
      mark();
      if (began) pickWords();
    } else if (said.type === "scroll") scrollTo({ behavior: "instant", top: said.top });
    else if (said.type === "print") print();
  });
  loaded(() => tell({ type: "ready" }));
})();`;

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

export const documentOf = ({
  data,
  html,
  shared,
  title,
}: {
  data: PageData;
  // The bot's, its images in it.
  html: string;
  // For the link anyone opens, where its buttons do nothing.
  shared: boolean;
  title: string;
}) => `<!doctype html>
<html lang="en"${shared ? " data-shared" : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)}</title>
<style>${style}</style>
<script type="application/json" id="multibots-data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>
<script>${script}</script>
</head>
<body>
${html}
</body>
</html>`;
