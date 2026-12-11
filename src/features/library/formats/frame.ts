/** A frame keeps its keys to itself: the one that closes the preview goes on
    to the window. */
export const closable = (page: Document, signal?: AbortSignal) =>
  page.addEventListener(
    "keydown",
    ({ key }) => {
      if (key === "Escape")
        document.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key }),
        );
    },
    { signal },
  );

/** Someone else's HTML as the source of a frame without scripts: its links
    open in the browser, and the pictures it carries along (`pictures`, by
    content id) are put in it. Its styles come after `style`. Parsed, it is
    inert. */
export function framed(
  html: string,
  style: string,
  pictures?: Map<string, string>,
): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const element of page.querySelectorAll("script, base, meta[http-equiv]"))
    element.remove();
  for (const link of page.querySelectorAll("a[href], area[href]")) {
    if (link.getAttribute("href")?.startsWith("#")) continue;
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noreferrer");
  }
  for (const image of page.querySelectorAll('img[src^="cid:"]')) {
    const picture = pictures?.get(image.getAttribute("src")?.slice(4) ?? "");
    if (picture) image.setAttribute("src", picture);
  }
  const base = page.createElement("style");
  base.textContent = style;
  page.head.prepend(base);
  return `<!doctype html>${page.documentElement.outerHTML}`;
}

export const dataUrl = (type: string, bytes: Uint8Array) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([new Uint8Array(bytes)], { type }));
  });
