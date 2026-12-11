import type { Message } from "@wrkrsh/multibots-runtime";

// Where a link goes, without what every link starts with.
export const placeOf = (url: string) =>
  url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");

export type Link = { url: string; name: string; at: number };

const linkIn =
  /\[([^\]]+)\]\(\s*<?(https?:\/\/[^\s)>]+)>?[^)]*\)|(https?:\/\/[^\s<>"'`\])]+)/g;

// The links a bot sent the user, each once, as it last sent it; what it shows
// as code is no link.
export const linksOf = (messages: Message[]): Link[] => {
  const found = new Map<string, Link>();
  for (const { at, role, text, to } of messages) {
    if (role !== "bot" || to || !text.includes("://")) continue;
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
