// An email's HTML as words, for one that came without them: its lines, and
// its links by where they go. It reads the HTML once from start to end, as
// anyone may send any.

const named: { [name: string]: string } = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};
const decoded = (text: string) =>
  text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi,
    (whole, ten?: string, hex?: string, name?: string) => {
      if (name) return named[name.toLowerCase()] ?? whole;
      const code = ten ? Number(ten) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );

const unseen = new Set(["head", "script", "style", "title"]);
const lines = new Set(
  "address article blockquote br div dl dt dd h1 h2 h3 h4 h5 h6 hr li ol p pre section table tr ul".split(
    " ",
  ),
);

// About `most` letters of it, at most.
export const wordsOf = (html: string, most: number) => {
  let words = "";
  // The element whose words are not shown, and where the link it is in goes
  // and what it says.
  let hidden: string | null = null;
  let link: string | null = null;
  let label = "";
  for (let at = 0; at < html.length && words.length <= most;) {
    const open = html.indexOf("<", at);
    const text = html.slice(at, open === -1 ? undefined : open);
    if (!hidden) {
      const shown = decoded(text.replace(/[ \t\r\n]+/g, " "));
      words += shown;
      if (link) label += shown;
    }
    if (open === -1) break;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close === -1) break;
    at = close + 1;
    const tag = html.slice(open + 1, Math.min(close, open + 8000));
    const name = /^\/?([a-z][a-z0-9]*)/i.exec(tag)?.[1]?.toLowerCase();
    if (!name) continue;
    const ends = tag.startsWith("/");
    if (hidden) {
      if (ends && name === hidden) hidden = null;
    } else if (unseen.has(name)) {
      if (!ends) hidden = name;
    } else if (name === "a") {
      if (ends) {
        if (link && !label.endsWith(link)) words += ` (${link})`;
        link = null;
      } else {
        const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(
          tag,
        );
        const to = decoded(href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
        link = /^https?:/i.test(to) ? to : null;
        label = "";
      }
    } else if (lines.has(name)) words += "\n";
    else if (name === "td" || name === "th") words += " ";
  }
  return words
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};
