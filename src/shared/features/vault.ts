import type { BrowserFilling } from "../browser";

// The vault: the logins, contact info and secrets the user saves for their
// bots, what windows ask of it, and what its cards hold. No command answers a
// password or a secret, and no card holds what the user typed into it.

// Contact info, by what a form asks for. A contact's full name is its first
// and last names together.
export const contactFields = {
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  phone: "Phone",
  company: "Company",
  address_line_1: "Address",
  address_line_2: "Apartment or suite",
  city: "City",
  region: "State or province",
  postal_code: "Postal code",
  country: "Country",
} as const;
export type ContactField = keyof typeof contactFields;

// What a field of a page takes: part of a login or of contact info, or, only
// from the user, a one-time code or another answer.
export const fieldKinds = [
  "username",
  "password",
  "full_name",
  ...(Object.keys(contactFields) as ContactField[]),
  "code",
  "other",
] as const;
export type FieldKind = (typeof fieldKinds)[number];
// Those nothing may show.
export const isSecret = (kind: FieldKind) =>
  kind === "password" || kind === "code" || kind === "other";

export type Login = {
  id: string;
  // Its origin, such as https://github.com.
  website: string;
  username: string;
  // When bots should use it, in the user's words.
  hint: string;
};
export type Contact = {
  id: string;
  // What the user calls it, such as Home.
  nickname: string;
  hint: string;
} & { [field in ContactField]: string };
export type Secret = {
  id: string;
  // The environment variable bots' commands have it in.
  name: string;
  description: string;
};

export type VaultCommands = {
  list: {
    input: null;
    result: { logins: Login[]; contacts: Contact[]; secrets: Secret[] };
  };
  // Adds one, or with an `id` changes it; a password or a secret left out
  // stays as it is.
  saveLogin: {
    input: Omit<Login, "id"> & { id?: string; password?: string };
    result: null;
  };
  saveContact: { input: Omit<Contact, "id"> & { id?: string }; result: null };
  saveSecret: {
    input: Omit<Secret, "id"> & { id?: string; value?: string };
    result: null;
  };
  remove: { input: { id: string }; result: null };
  // Adds the logins of another password manager, but those already here, and
  // says how many were new.
  importLogins: {
    input: (Pick<Login, "website" | "username"> & { password: string })[];
    result: number;
  };
  // Fills a page or an app on the server asked: what a card's answer comes
  // to on the server whose Chrome or screen has the fields.
  fillHere: {
    input: { botId: string; place: FormPlace; values: FormValue[] };
    result: string;
  };
};

// Where a form's fields are: a tab of the bot's in a server's Chrome, at the
// origin it had when the bot asked, or an app on a computer's screen.
export type FormPlace =
  | { kind: "tab"; tab: number; origin: string; submit: boolean }
  // `computer` is another of the user's, through Multidesktop; null for the
  // server's own.
  | { kind: "app"; app: string; computer: string | null };
export type FormField = {
  // As the card and the page call it.
  label: string;
  kind: FieldKind;
  // Its ref in the tab's snapshot, or its name in the app.
  ref?: number;
  name?: string;
};
export type FormValue = Pick<FormField, "kind" | "ref" | "name"> & {
  text: string;
  // How much of it the bot is shown nothing of (src/shared/browser.ts).
  hide?: BrowserFilling["hide"];
};

export type FormCard = {
  // Why the bot asks, in its words.
  why: string;
  // The site, or the app and its computer, as the user knows them.
  where: string;
  place: FormPlace;
  // The server whose Chrome or screen it is on.
  server: { id: string; name: string };
  fields: FormField[];
  // What of the vault goes in, once the user lets it; without one, they type
  // each field.
  item?: { id: string; name: string };
  // What keeping their answers would save, if anything.
  saves: "login" | "contact" | null;
  // The username already on the page, to save a password with.
  username?: string;
  // How it went, once answered: why nothing was filled, or null.
  failure?: string | null;
  saved?: boolean;
};

// What the bot isn't shown of what goes into a form, as its card says it; null
// for nothing. An app's fields are on the screen it sees, but for those that
// hide what is typed.
export const unseen = ({
  fields,
  item,
  place,
}: Pick<FormCard, "fields" | "item" | "place">) => {
  if (place.kind === "tab") return item ? "it" : "what you type";
  const secret = fields.filter(({ kind }) => isSecret(kind));
  return secret.length
    ? `the ${secret.map(({ label }) => label.toLowerCase()).join(" and ")}`
    : null;
};

export type SecretCard = {
  name: string;
  description: string;
  // Why the bot asks, in its words.
  why: string;
};

// A website as the vault keeps it: its origin, https unless it says
// otherwise; null when it is no website.
export const originOf = (website: string) => {
  const text = website.trim();
  try {
    const { hostname, origin, protocol } = new URL(
      /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/]*:\d+(?:\/|$)/.test(text)
        ? text
        : `https://${text}`,
    );
    return /^https?:$/.test(protocol) && hostname ? origin : null;
  } catch {
    return null;
  }
};

// A site as the user knows it, saying so when it isn't https.
export const siteName = (origin: string) =>
  origin.replace(/^https:\/\//, "").replace(/^www\./, "");

// Whether a page's origin is a login's website: the same site, or one under
// it. Nothing else, however alike, as a bot can be led to a page that only
// looks like the site.
export const isAt = (origin: string, website: string) => {
  const page = new URL(origin);
  const saved = new URL(website);
  const host = saved.hostname.replace(/^www\./, "");
  return (
    page.protocol === saved.protocol &&
    page.port === saved.port &&
    (page.hostname === host || page.hostname.endsWith(`.${host}`))
  );
};

export const fullName = (contact: Pick<Contact, "first_name" | "last_name">) =>
  [contact.first_name, contact.last_name].filter(Boolean).join(" ");

// What bots know a contact by: its name, never what else it says, as an
// email or an address.
export const contactName = (contact: Contact) =>
  contact.nickname || fullName(contact) || "Contact info";

export const loginName = ({
  username,
  website,
}: Pick<Login, "username" | "website">) =>
  [siteName(website), username].filter(Boolean).join(", ");
