// The app's links, as Grok Bot's are: `multibots://app/v1/<name>?<params>`,
// each name a feature's (`links`, src/features/feature.ts).

export const linkScheme = "multibots";

// A link's name and what it carries; null for one that isn't the app's.
export const readLink = (link: string) => {
  if (!URL.canParse(link)) return null;
  const { host, pathname, protocol, searchParams } = new URL(link);
  const name = /^\/v1\/([a-z/]+?)\/?$/.exec(pathname)?.[1];
  return protocol === `${linkScheme}:` && host === "app" && name
    ? { name, params: searchParams }
    : null;
};
