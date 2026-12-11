// What a web page reads as, in lines of text, without opening it in a
// browser: what its scripts add later is not there.

type Element = {
  tagName: string;
  onEndTag: (act: () => void) => void;
};
// Bun and Cloudflare's workerd both have it.
declare const HTMLRewriter: new () => {
  on: (
    selector: string,
    handlers: { element: (element: Element) => void },
  ) => InstanceType<typeof HTMLRewriter>;
  onDocument: (handlers: {
    text: (chunk: { text: string }) => void;
  }) => InstanceType<typeof HTMLRewriter>;
  transform: (response: Response) => Response;
};

const unseen = new Set([
  "noscript",
  "script",
  "style",
  "svg",
  "template",
  "title",
]);
// Calls `act` where an element ends: at once for one that closes itself, as
// “<path/>” in an icon does.
const atEnd = (element: Element, act: () => void) => {
  if (alone.has(element.tagName.toLowerCase())) return act();
  try {
    element.onEndTag(act);
  } catch {
    act();
  }
};

// What runs on in a line. Everything else starts one of its own.
const inline = new Set(
  "a abbr b bdi bdo cite code data del dfn em font i ins kbd label mark q s samp small span strong sub sup time u var".split(
    " ",
  ),
);
const alone = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(
    " ",
  ),
);

const entities: { [name: string]: string } = {
  amp: "&",
  apos: "'",
  gt: ">",
  hellip: "…",
  lt: "<",
  mdash: "—",
  middot: "·",
  nbsp: " ",
  ndash: "–",
  quot: '"',
};
const plain = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return entities[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name)
      ? parseInt(name.slice(2), 16)
      : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => plain(line).replace(/\s+/g, " ").trim())
    .filter(Boolean);

// The lines of a page, or, with a CSS selector, the text of each element it
// picks, as one line each.
export const pageText = async (response: Response, selector?: string) => {
  let hidden = 0;
  let whole = "";
  // The elements picked that are still open, and all of them in order.
  const open: { text: string }[] = [];
  const picked: { text: string }[] = [];
  const add = (text: string) => {
    if (hidden) return;
    whole += text;
    for (const each of open) each.text += text;
  };
  const rewriter = new HTMLRewriter().on("*", {
    element: (element) => {
      const name = element.tagName.toLowerCase();
      if (!inline.has(name)) add("\n");
      const skipped = unseen.has(name);
      if (skipped) hidden += 1;
      atEnd(element, () => {
        if (skipped) hidden -= 1;
        if (!inline.has(name)) add("\n");
      });
    },
  });
  if (selector)
    rewriter.on(selector, {
      element: (element) => {
        const found = { text: "" };
        picked.push(found);
        open.push(found);
        atEnd(element, () => void open.splice(open.indexOf(found), 1));
      },
    });
  await rewriter
    .onDocument({ text: ({ text }) => add(text.replace(/\s+/g, " ")) })
    .transform(response)
    .text();
  return selector
    ? picked.flatMap(({ text }) => linesOf(text.replace(/\n/g, " ")))
    : linesOf(whole);
};
