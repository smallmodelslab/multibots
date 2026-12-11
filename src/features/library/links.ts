import type { Message } from "@wrkrsh/multibots-runtime";

// Where a link goes, without what every link starts with.
export const placeOf = (url: string) =>
  url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");

export type Link = { url: string; name: string; at: number };

// One in Markdown, then one as it is, each with the parentheses that close
// within it.
const linkIn =
  /\[([^[\]]+)\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?[^)]*\)|(https?:\/\/(?:[^\s()<>"'`\]]|\([^\s()<>]*\))+)/g;

// The links a bot sent the user, each once, as it last sent it; what it shows
// as code is no link.
export const linksOf = (messages: Message[]): Link[] => {
  const found = new Map<string, Link>();
  for (const { at, cards, draft, files, role, text, to } of messages) {
    // The text of a card or of files only stands for them.
    if (role !== "bot" || to || cards || draft || files) continue;
    if (!text.includes("://")) continue;
    const said = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, " ");
    for (const [, words, named, bare] of said.matchAll(linkIn)) {
      const url = named ?? bare!.replace(/[.,;:!?*_]+$/, "");
      if (!URL.canParse(url)) continue;
      const name =
        words && !words.includes("://")
          ? words.replace(/[*_~]/g, "")
          : (found.get(url)?.name ?? placeOf(url));
      found.set(url, { at, name, url });
    }
  }
  return [...found.values()];
};
