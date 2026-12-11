import { renderAsync } from "docx-preview";

import { refuseLocked } from "./bytes";
import type { ViewProps } from "./file";
import { closable } from "./frame";
import { Pages, zoomable, type Open } from "./zoom";

// Word's own sans faces, where Office isn't there to bring them: without
// these they would be drawn in a serif.
const standIns = ["Aptos", "Aptos Display", "Calibri", "Calibri Light"]
  .flatMap((family) =>
    ["", " Bold", " Italic", " Bold Italic"].map(
      (style) => `@font-face {
  font-family: "${family}";
  font-style: ${style.includes("Italic") ? "italic" : "normal"};
  font-weight: ${style.includes("Bold") ? 700 : 400};
  src: ${[family, "Carlito", "Helvetica Neue", "Segoe UI", "Arial", "Liberation Sans"].map((each) => `local("${each}${style}")`).join(", ")};
}`,
    ),
  )
  .join("\n");

// The document's own page: its styles stay off the window's, and nothing in
// it runs. The window reaches in to draw it.
const page = `<!doctype html><style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 24px; }
.docx-wrapper.docx-wrapper { background: none; gap: 16px; margin: 0 auto; padding: 0; width: max-content; }
.docx-wrapper.docx-wrapper > section.docx {
  box-shadow: 0 1px 6px rgb(0 0 0 / 0.16);
  color-scheme: light;
  margin: 0;
}
${standIns}
</style><body>`;

// Bullets from the symbol fonts, in codes only those fonts draw.
const symbols = new Map([
  ["\uf0a7", "▪"],
  ["\uf0a8", "◻"],
  ["\uf0b7", "•"],
  ["\uf0d8", "➢"],
  ["\uf0e0", "→"],
  ["\uf0fc", "✓"],
  ["\uf076", "❖"],
]);

function readable(root: Node) {
  const texts = document.createNodeIterator(root, NodeFilter.SHOW_TEXT);
  for (let text = texts.nextNode(); text; text = texts.nextNode())
    if (/[\uf000-\uf0ff]/.test(text.nodeValue ?? ""))
      text.nodeValue = text.nodeValue!.replace(
        /[\uf000-\uf0ff]/g,
        (code) => symbols.get(code) ?? code,
      );
}

const open: Open = async (bytes, host, onZoom, signal) => {
  refuseLocked(bytes);
  const frame = document.createElement("iframe");
  frame.className = "preview-frame is-clear";
  frame.title = "Document";
  frame.sandbox.add("allow-popups", "allow-same-origin");
  frame.srcdoc = page;
  const loaded = new Promise((resolve) => (frame.onload = resolve));
  host.append(frame);
  signal.addEventListener("abort", () => frame.remove());
  await loaded;
  signal.throwIfAborted();

  const inner = frame.contentDocument!;
  await renderAsync(
    bytes,
    inner.body,
    inner.head.appendChild(inner.createElement("div")),
    {
      // Pictures and fonts as data: blob: isn't allowed for fonts.
      useBase64URL: true,
      ignoreLastRenderedPageBreak: false,
      // HTML pasted in whole, which would get a frame of its own.
      renderAltChunks: false,
    },
  );
  signal.throwIfAborted();
  readable(inner);
  closable(inner, signal);
  for (const link of inner.querySelectorAll("a")) {
    if (/^(https?|mailto):/.test(link.href)) {
      link.target = "_blank";
      link.rel = "noreferrer";
    } else if (link.hash) link.setAttribute("href", link.hash);
    else link.removeAttribute("href");
  }

  const wrapper = inner.querySelector<HTMLElement>(".docx-wrapper")!;
  return zoomable({
    onZoom,
    page: wrapper,
    scroller: inner.documentElement,
    signal,
    target: inner,
    width: wrapper.offsetWidth,
  });
};

export default function Word(props: ViewProps) {
  return <Pages open={open} view={props} />;
}
