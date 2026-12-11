// The app's links, as Grok Bot's are: `multibots://app/v1/<name>?<params>`,
// each name a feature's (`links`, src/features/feature.ts), in small letters,
// digits, hyphens and slashes.

export const linkScheme = "multibots";

// A link's name and what it carries; null for one that isn't the app's.
export const readLink = (link: string) => {
  if (!URL.canParse(link)) return null;
  const { host, pathname, protocol, searchParams } = new URL(link);
  const name = /^\/v1\/([a-z0-9/-]+?)\/?$/.exec(pathname)?.[1];
  return protocol === `${linkScheme}:` && host === "app" && name
    ? { name, params: searchParams }
    : null;
};

const query = (params: { [key: string]: string }) =>
  new URLSearchParams(params).toString().replaceAll("+", "%20");

// The link of a name with what it carries.
export const linkTo = (name: string, params: { [key: string]: string }) =>
  `${linkScheme}://app/v1/${name}?${query(params)}`;

// The same for a `prompt`, as a page of the site's (site/open) that opens the
// app, for where links of the app's own can't be clicked. What it carries is
// after the #, which browsers keep from the site.
export const webLink = (params: { id?: string; text?: string }) =>
  `https://multibots.ca/open/#${query(params)}`;
