import { tool } from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { conceal, formsOf } from "../../shared/conceal";
import {
  contactFields,
  contactName,
  fieldKinds,
  fullName,
  isAt,
  isSecret,
  loginName,
  originOf,
  siteName,
  unseen,
  type Contact,
  type ContactField,
  type FieldKind,
  type FormCard,
  type FormField,
  type FormPlace,
  type FormValue,
  type Login,
  type Secret,
  type SecretCard,
  type VaultCommands,
} from "../../shared/features/vault";
import {
  defineCard,
  defineFeature,
  type FeatureHost,
  type Run,
} from "../features";

// The vault: logins, contact info and secrets the user saves, or types into a
// card a bot shows, which bots use by name. What is in it goes straight into a
// page, an app or a command's environment, and never to a model: no tool
// answers it, and what a tab or a command then says is had without it
// (src/shared/conceal.ts).

type Item = { at: number } & (
  | ({ kind: "login"; password: string } & Omit<Login, "id">)
  | ({ kind: "contact" } & Omit<Contact, "id">)
  | ({ kind: "secret"; value: string } & Omit<Secret, "id">)
  // What was removed, so a server that still has it doesn't bring it back.
  | { kind: "removed" }
);
type Kept = { [id: string]: Item };
type Of<K extends Item["kind"]> = Extract<Item, { kind: K }>;

const file = "vault.sealed";
const read = (host: FeatureHost) => host.shared.read<Kept>(file, {});

const all = <K extends Item["kind"]>(kept: Kept, kind: K) =>
  Object.entries(kept).flatMap(([id, item]) =>
    item.kind === kind ? [{ ...(item as Of<K>), id }] : [],
  );

// Ids a model copies without a slip, as it would one of 36 characters.
const newId = () => randomUUID().slice(0, 8);

// Later than what it replaces, whatever the clocks of two servers say.
const after = (was: Item | undefined) =>
  Math.max(Date.now(), (was?.at ?? 0) + 1);

// What there is only one of: a website's login for a username, and a secret
// of a name.
const onlyOne = (item: Item) =>
  item.kind === "login"
    ? `login ${item.website} ${item.username}`
    : item.kind === "secret"
      ? `secret ${item.name}`
      : null;

// Without all but the newest of what there is one of, as when two servers
// apart were each given it: the same on either.
const settled = (kept: Kept) => {
  const newest = new Map<string, string>();
  const gone: Kept = {};
  for (const [id, item] of Object.entries(kept)) {
    const key = onlyOne(item);
    if (!key) continue;
    const other = newest.get(key);
    const wins =
      other === undefined ||
      item.at > kept[other]!.at ||
      (item.at === kept[other]!.at && id > other);
    if (wins) newest.set(key, id);
    const loser = wins ? other : id;
    if (loser !== undefined)
      gone[loser] = { at: kept[loser]!.at + 1, kind: "removed" };
  }
  return Object.keys(gone).length ? { ...kept, ...gone } : kept;
};

const put = (
  host: FeatureHost,
  change: (kept: Kept) => { [id: string]: Item },
) =>
  host.shared.update<Kept>(file, {}, (kept) =>
    settled({ ...kept, ...change(kept) }),
  );

const existing = <K extends Item["kind"]>(kept: Kept, id: string, kind: K) => {
  const item = kept[id];
  if (item?.kind !== kind) throw new Error("That is no longer in the vault.");
  return item as Of<K>;
};

const saveLogin = async (
  host: FeatureHost,
  { id, ...login }: VaultCommands["saveLogin"]["input"],
) => {
  const website = originOf(login.website);
  if (!website) throw new Error("Enter a website, such as github.com.");
  let saved = "";
  await put(host, (kept) => {
    const username = login.username.trim();
    // The same account again is that login with its new password.
    saved =
      id ??
      all(kept, "login").find(
        (each) => each.website === website && each.username === username,
      )?.id ??
      newId();
    const was = id ? existing(kept, id, "login") : kept[saved];
    const before = was?.kind === "login" ? was : null;
    const password = login.password || before?.password;
    if (!password) throw new Error("Enter the password.");
    return {
      [saved]: {
        at: after(was),
        hint: login.hint.trim() || (id ? "" : (before?.hint ?? "")),
        kind: "login",
        password,
        username,
        website,
      },
    };
  });
  return saved;
};

const saveContact = async (
  host: FeatureHost,
  { id, ...given }: VaultCommands["saveContact"]["input"],
  saved = id ?? newId(),
) => {
  const contact = Object.fromEntries(
    ["nickname", "hint", ...Object.keys(contactFields)].map((field) => [
      field,
      (given[field as ContactField] ?? "").trim(),
    ]),
  ) as Omit<Contact, "id">;
  if (
    !Object.keys(contactFields).some((field) => contact[field as ContactField])
  )
    throw new Error("Enter a name, an address, a phone number or an email.");
  await put(host, (kept) => {
    if (id) existing(kept, id, "contact");
    return { [saved]: { ...contact, at: after(kept[saved]), kind: "contact" } };
  });
  return saved;
};

const secretName = /^[A-Z][A-Z0-9_]{0,63}$/;
const saveSecret = async (
  host: FeatureHost,
  { description, id, name, value }: VaultCommands["saveSecret"]["input"],
) => {
  if (!secretName.test(name))
    throw new Error(
      "Name it as an environment variable: capital letters, digits and _, such as GITHUB_TOKEN.",
    );
  await put(host, (kept) => {
    const same = all(kept, "secret").find((each) => each.name === name);
    if (id && same && same.id !== id)
      throw new Error(`The vault has another ${name}.`);
    const saved = id ?? same?.id ?? newId();
    const was = id ? existing(kept, id, "secret") : same;
    const typed = value?.trim();
    // A key file ends with its last line's end, which a paste may lose.
    const now = typed?.includes("\n") ? `${typed}\n` : typed || was?.value;
    if (!now) throw new Error("Enter the secret.");
    return {
      [saved]: {
        at: after(was),
        description: description.trim(),
        kind: "secret",
        name,
        value: now,
      },
    };
  });
};

// ---- Filling ----

// What goes into a field from what the vault has.
const valueOf = (
  item: Of<"login"> | Of<"contact">,
  kind: FieldKind,
): string | undefined =>
  item.kind === "login"
    ? kind === "username" || kind === "password"
      ? item[kind]
      : kind === "email"
        ? item.username
        : undefined
    : kind === "full_name"
      ? fullName(item)
      : kind in contactFields
        ? item[kind as ContactField]
        : undefined;

const nameOf = (item: (Of<"login"> | Of<"contact">) & { id: string }) =>
  item.kind === "login" ? loginName(item) : contactName(item);

// A login's username is no secret, as the vault lists it; contact info stays
// hidden where it was filled, a code or another answer in its tab, and a
// password wherever a page shows it.
const hideOf = (kind: FieldKind): FormValue["hide"] =>
  kind === "username"
    ? undefined
    : kind === "password"
      ? "everywhere"
      : isSecret(kind)
        ? "tab"
        : "field";

// Finds an app's fields on a screen and sets them, through accessibility, so
// the user's pointer and keyboard stay theirs. A field found by its name, or
// as the only password field. Passwords, codes and other answers go only into
// fields that show dots, as nothing hides them from a screenshot otherwise.
const onScreen = (
  fields: { name?: string; secret: boolean; label: string; text?: string }[],
  app: string,
) => `
const wanted = ${JSON.stringify(fields)};
const shown = await computer.find(
  (element) => ["textfield", "textarea", "combobox"].includes(element.role),
  { app: ${JSON.stringify(app)} },
);
const found = wanted.map(({ label, name, secret }) => {
  const fit = shown.filter((element) => !secret || element.sensitive);
  const named = name === undefined ? fit : fit.filter((element) => element.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (named.length === 1) return named[0];
  throw new Error(
    named.length
      ? named.length + " fields fit " + label + ": give the name of one."
      : secret
        ? "No field that hides what is typed fits " + label + "."
        : "No field fits " + label + ".",
  );
});
for (const [at, { text }] of wanted.entries())
  if (text !== undefined) await computer.setValue(found[at], text);
`;

const onApp = async (
  host: FeatureHost,
  { app, computer }: Extract<FormPlace, { kind: "app" }>,
  fields: (Pick<FormField, "kind" | "name"> & { text?: string })[],
) => {
  await host.checkScreen(computer);
  const repls = host.computer.repls();
  try {
    const { content, isError } = await repls.run(
      computer,
      onScreen(
        fields.map(({ kind, name, text }) => ({
          label: kind,
          name,
          secret: isSecret(kind),
          text,
        })),
        app,
      ),
      60_000,
    );
    // What it shows of the app stays here; why it failed says none of it.
    if (!isError) return;
    const said = content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");
    throw new Error(
      conceal(
        said.split("\n")[0] ?? "",
        fields.flatMap(({ text }) => formsOf(text ?? "")),
      ).replace(/^(?:Uncaught )?Error: /, "") || "The screen did not answer.",
    );
  } finally {
    repls.close();
  }
};

// Fills them on this server, and says what the bot reads next.
const fillHere = async (
  host: FeatureHost,
  { botId, place, values }: VaultCommands["fillHere"]["input"],
) => {
  if (place.kind === "app") {
    await onApp(host, place, values);
    return `It is in ${place.app} now, not submitted.`;
  }
  const { tab, title, url } = await host.browser.send(
    {
      action: "fill",
      bot: botId,
      fields: values.map(({ hide, kind, ref, text }) => ({
        hide,
        password: kind === "password",
        ref: ref!,
        text,
      })),
      origin: place.origin,
      submit: place.submit,
      tab: place.tab,
    },
    30_000,
  );
  return `Tab ${tab} is at ${url}${title ? `, “${title}”,` : ""} now${place.submit ? ", submitted with Enter" : ", not submitted"}.`;
};

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /(?<![.!?…])$/,
    ".",
  );

// ---- Tools ----

const listed = (words: string[]) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const matches = (search: string | undefined, ...texts: string[]) =>
  !search ||
  texts.some((text) => text.toLowerCase().includes(search.toLowerCase()));

const hinted = (hint: string) => (hint ? `, for: ${hint}` : "");

const listVault = async (host: FeatureHost, search?: string) => {
  const kept = await read(host);
  const logins = all(kept, "login")
    .filter((login) =>
      matches(search, login.website, login.username, login.hint),
    )
    .map(
      (login) =>
        `[${login.id}] ${siteName(login.website)}, as ${login.username || "(no username)"}${hinted(login.hint)}`,
    );
  const contacts = all(kept, "contact")
    .filter((contact) => matches(search, contactName(contact), contact.hint))
    .map(
      (contact) =>
        `[${contact.id}] ${contactName(contact)}, with ${listed(Object.keys(contactFields).filter((field) => contact[field as ContactField]))}${hinted(contact.hint)}`,
    );
  const secrets = all(kept, "secret")
    .filter((secret) => matches(search, secret.name, secret.description))
    .map(
      ({ description, name }) =>
        `${name}${description ? `: ${description}` : ""}`,
    );
  return (
    [
      logins.length ? `Logins:\n${logins.join("\n")}` : "",
      contacts.length ? `Contact info:\n${contacts.join("\n")}` : "",
      secrets.length ? `Secrets:\n${secrets.join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n") ||
    (search ? `The vault has nothing for “${search}”.` : "The vault is empty.")
  );
};

// What a tool is given of where the fields are, by what this server has.
type Where = {
  tab?: number;
  app?: string;
  computer?: string;
  submit?: boolean;
  fields: { kind: FieldKind; label?: string; ref?: number; name?: string }[];
};

const whereSchema = <T extends z.ZodRawShape>(
  run: Run,
  kinds: readonly FieldKind[],
  shape: T,
) => {
  const { browser, computer } = run.host;
  const tabs = browser.state().connected;
  const others = computer.others();
  const screens = computer.screen() === "ready" || others.length > 0;
  return z.object({
    ...shape,
    ...(tabs && {
      tab: z.number().int().optional().describe("One of your browser tabs"),
      submit: z
        .boolean()
        .optional()
        .describe("Press Enter in the last field after filling a tab"),
    }),
    ...(screens && {
      app: z
        .string()
        .optional()
        .describe(
          "For an app on the screen rather than one of your tabs: its name",
        ),
    }),
    ...(others.length && {
      computer: z
        .enum(others as [string, ...string[]])
        .optional()
        .describe("Whose screen the app is on, when not this server's"),
    }),
    fields: z
      .array(
        z.object({
          kind: z.enum(kinds as [FieldKind, ...FieldKind[]]),
          ...(tabs && {
            ref: z
              .number()
              .int()
              .optional()
              .describe("In a tab: the field's ref from its snapshot"),
          }),
          ...(screens && {
            name: z
              .string()
              .optional()
              .describe(
                "In an app: the field's whole name in ui(), left out for its only password field",
              ),
          }),
        }),
      )
      .min(1)
      .max(12),
  }) as unknown as z.ZodType<Where & z.output<z.ZodObject<T>>>;
};

// Where a tool is to fill, checked to have the fields, as the user knows it.
const placed = async (
  { botId, host }: Run,
  { app, computer, fields, submit = false, tab }: Where,
): Promise<{ place: FormPlace; where: string }> => {
  // One or the other: a page isn't filled as an app, which is asked about
  // otherwise.
  if (tab !== undefined && app !== undefined)
    throw new Error("Give the tab or the app the fields are in, not both.");
  if (tab !== undefined) {
    const wanted = fields.map(({ kind, ref }) => {
      if (ref === undefined)
        throw new Error("Give each field's ref from the tab's snapshot.");
      return { password: kind === "password", ref };
    });
    const { origin } = await host.browser.send({
      action: "origin",
      bot: botId,
      fields: wanted,
      tab,
    });
    if (!/^https?:/.test(origin))
      throw new Error("Those fields are in a frame that is no website's.");
    return {
      place: { kind: "tab", origin, submit, tab },
      where: siteName(origin),
    };
  }
  if (app === undefined)
    throw new Error("Give the tab or the app the fields are in.");
  const place = { app, computer: computer ?? null, kind: "app" } as const;
  await onApp(host, place, fields);
  return { place, where: `${app} on ${computer ?? host.name}` };
};

// The destination belongs to the call the user approves. A tab number alone
// can refer to a different site by the time a paused run resumes.
const websiteNeeded =
  "Give the website of the fields in the tab, including its scheme and port.";

const tabTools = (run: Run) => ({
  fill_from_vault: tool({
    description:
      "Fill fields with a login or contact info from the vault, by its [id] in list_vault. You aren't shown what went in. A login goes only into a page of its own website; in an app on the screen, whose site can't be told, the user is asked first.",
    inputSchema: whereSchema(run, fieldKinds.slice(0, -2), {
      item: z.string().describe("Its [id] in list_vault"),
      website: z
        .string()
        .transform((url) => originOf(url) ?? "")
        .optional()
        .describe(
          "Required for a tab: the exact website of its fields, including scheme and port",
        ),
    })
      .refine(
        ({ app, tab }) => tab !== undefined || !!app?.trim(),
        "Give the tab or the app the fields are in.",
      )
      .refine(
        ({ tab, website }) => tab === undefined || !!website,
        websiteNeeded,
      ),
    execute: async ({ item: id, website, ...target }) => {
      const { botId, host } = run;
      const item = (await read(host))[id];
      if (item?.kind !== "login" && item?.kind !== "contact")
        throw new Error(
          `The vault has no login or contact info with the id ${id}.`,
        );
      const values = target.fields.map((field): FormValue => {
        const text = valueOf(item, field.kind);
        if (!text)
          throw new Error(`${nameOf({ ...item, id })} has no ${field.kind}.`);
        return { ...field, hide: hideOf(field.kind), text };
      });
      const { place, where } = await placed(run, target);
      if (place.kind === "app") {
        await run.card<FormCard>("form", {
          fields: target.fields.map((field) => ({
            ...field,
            label: labels[field.kind],
          })),
          item: { id, name: nameOf({ ...item, id }) },
          place,
          saves: null,
          server: { id: host.id, name: host.name },
          where,
          why: "",
        });
        return "The user is asked whether it goes in there. End your run: you are woken if they let it.";
      }
      // A call paused by an earlier release may not have named a website.
      if (!website) throw new Error(websiteNeeded);
      if (place.origin !== website)
        throw new Error(
          `The page moved. Its fields are at ${place.origin} now. Check the page and request a new fill for the correct website.`,
        );
      if (item.kind === "login" && !isAt(place.origin, item.website))
        throw new Error(
          `That login is for ${siteName(item.website)}, and these fields are on ${where}. If that is the right page, ask with ask_to_fill, and the user decides.`,
        );
      return `Filled. ${await fillHere(host, { botId, place, values })}`;
    },
  }),
  ask_to_fill: tool({
    description:
      "Ask the user to type what only they have, such as a login that isn't in the vault or a one-time code, into a form shown in your conversation. It goes straight into the page or the app, and you are never shown it. One form for the fields of one step; end your run then, as you are woken once they fill it in.",
    inputSchema: whereSchema(run, fieldKinds, {
      why: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .describe("What it is for, in a sentence to the user"),
      username: z
        .string()
        .optional()
        .describe(
          "The username already on the page, when the form asks only for its password, to save with it",
        ),
      labels: z
        .array(z.string().trim().min(1).max(60))
        .optional()
        .describe("What to call each field, in their order, as for kind other"),
    }),
    execute: async ({ labels: names, username, why, ...target }) => {
      const { host } = run;
      const { place, where } = await placed(run, target);
      const kinds = target.fields.map(({ kind }) => kind);
      await run.card<FormCard>("form", {
        fields: target.fields.map((field, at) => ({
          ...field,
          label: names?.[at] ?? labels[field.kind],
        })),
        place,
        saves: kinds.includes("password")
          ? place.kind === "tab"
            ? "login"
            : null
          : kinds.some((kind) => hideOf(kind) === "field") &&
              kinds.every((kind) => hideOf(kind) === "field")
            ? "contact"
            : null,
        server: { id: host.id, name: host.name },
        username,
        where,
        why,
      });
      return "The user has the form. End your run: you are woken once they fill it in.";
    },
  }),
});

const labels: { [kind in FieldKind]: string } = {
  ...contactFields,
  code: "Code",
  full_name: "Name",
  other: "Answer",
  password: "Password",
  username: "Username or email",
};

// The fields a user filled in, as contact info.
const contactFrom = (
  fields: FormField[],
  values: string[],
): Omit<Contact, "id"> => {
  const typed = Object.fromEntries(
    fields.map(({ kind }, at) => [kind, values[at]!.trim()]),
  ) as { [kind in FieldKind]?: string };
  const [first = "", ...rest] = (typed.full_name ?? "").split(/\s+/);
  return {
    ...(Object.fromEntries(
      Object.keys(contactFields).map((field) => [
        field,
        typed[field as ContactField] ?? "",
      ]),
    ) as { [field in ContactField]: string }),
    ...(typed.full_name && { first_name: first, last_name: rest.join(" ") }),
    hint: "",
    nickname: "",
  };
};

export const vault = defineFeature<VaultCommands>({
  // Names only, and cards that ask the user, as a fill into an app is; filling
  // a page and a command with secrets are checked.
  harmless: {
    ask_for_secret: true,
    ask_to_fill: true,
    fill_from_vault: ({ app, tab }: { app?: string; tab?: number }) =>
      app !== undefined && tab === undefined,
    list_vault: true,
  },
  name: "vault",
  // A fill names the login or contact info as the user knows it, not by its
  // id, and never what is in it, and the site of the page it goes into.
  shown: {
    fill_from_vault: async (
      input: Where & { item: string; website?: string },
      run,
    ) => {
      const { host } = run;
      const item = (await read(host))[input.item];
      if (item?.kind !== "login" && item?.kind !== "contact") return null;
      const name = nameOf({ ...item, id: input.item });
      return {
        action: `Fill in ${name} from your vault`,
        inputs: [
          {
            label: item.kind === "login" ? "Login" : "Contact info",
            value: name,
          },
          {
            label: "Fields",
            value: input.fields.map(({ kind }) => labels[kind]).join(", "),
          },
          {
            label: "Where",
            value:
              input.app && input.tab === undefined
                ? `${input.app} on ${input.computer ?? host.name}`
                : `${input.website} in Chrome on ${host.name}`,
          },
          ...(input.submit
            ? [{ label: "Then", value: "It sends the form" }]
            : []),
        ],
      };
    },
  },
  prompt: ({ host }) =>
    [
      "Never ask the user to send a password, a one-time code or an API key in your conversation, and never type or print one yourself.",
      host.browser.state().connected ||
      host.computer.screen() === "ready" ||
      host.computer.others().length
        ? "To sign in or fill in a form, look in the vault with list_vault and fill with fill_from_vault; what isn't there, the user types into a form with ask_to_fill. Filled fields read as ••• to you: that is no error."
        : "",
      "For a key a command needs, use shell_with_secrets with one of the vault's secrets, or have the user save it with ask_for_secret.",
    ]
      .filter(Boolean)
      .join(" "),
  tools: (run) => {
    const { host, shell } = run;
    return {
      list_vault: tool({
        description:
          "List what the user saved for their bots: logins by website and username, contact info by name, and secrets by name. You never see passwords, secrets or what the contact info says.",
        inputSchema: z.object({
          search: z
            .string()
            .optional()
            .describe("Only what has this, such as a website"),
        }),
        execute: ({ search }) => listVault(host, search),
      }),
      ...((host.browser.state().connected ||
        host.computer.screen() === "ready" ||
        host.computer.others().length > 0) &&
        tabTools(run)),
      ask_for_secret: tool({
        description:
          "Ask the user for an API key or another secret your commands need, with a card they type it into. It is saved in the vault and you are never shown it; use it with shell_with_secrets. End your run then: you are woken once they save it.",
        inputSchema: z.object({
          name: z
            .string()
            .regex(secretName)
            .describe("An environment variable's name, such as GITHUB_TOKEN"),
          description: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .describe("What it is, for you and the user to know it by later"),
          why: z
            .string()
            .trim()
            .min(1)
            .max(300)
            .describe("What you need it for, in a sentence to the user"),
          replace: z
            .boolean()
            .optional()
            .describe(
              "Ask again though it is saved, as when it stopped working",
            ),
        }),
        execute: async ({ replace, ...secret }) => {
          if (
            !replace &&
            all(await read(host), "secret").some(
              ({ name }) => name === secret.name,
            )
          )
            return `The vault has ${secret.name} already: use it with shell_with_secrets.`;
          await run.card<SecretCard>("secret", secret);
          return "The user has the card. End your run: you are woken once they save it.";
        },
      }),
      shell_with_secrets: tool({
        description: `Run a ${shell.name} command on this server, ${host.name}, starting in your folder, with secrets from the vault in its environment by their names, such as ${shell.name === "PowerShell" ? "$env:GITHUB_TOKEN" : "$GITHUB_TOKEN"}. They read as ••• in its output; don't print them, or write them into files.`,
        inputSchema: z.object({
          command: z.string(),
          secrets: z.array(z.string()).min(1).max(20),
          timeoutSeconds: z.number().int().min(1).max(3600).default(120),
        }),
        execute: async ({ command, secrets: names, timeoutSeconds }) => {
          const kept = all(await read(host), "secret");
          const secrets = Object.fromEntries(
            names.map((name) => {
              const secret = kept.find((each) => each.name === name);
              if (!secret)
                throw new Error(
                  `The vault has no secret named ${name}. Ask for it with ask_for_secret.`,
                );
              return [name, secret.value];
            }),
          );
          return shell.run(command, { secrets, timeoutSeconds });
        },
      }),
    };
  },
  cards: {
    form: defineCard<FormCard>({
      text: ({ choice, data, state }) => {
        const asked = data.item
          ? `${data.item.name}, from the vault,`
          : `your ${listed(data.fields.map(({ label }) => label.toLowerCase()))}`;
        if (state === "waiting")
          return data.item
            ? `Fill in ${asked} on ${data.where}? Answer in Multibots on your computer.`
            : `${data.why} Type ${asked} for ${data.where} in Multibots on your computer.`;
        if (choice !== "fill")
          return data.item
            ? `You didn't let ${asked} into ${data.where}.`
            : `You didn't fill in ${asked} for ${data.where}.`;
        if (data.failure)
          return `Could not fill in ${data.where}: ${data.failure}`;
        const kept = unseen(data);
        return `Filled into ${data.where}.${kept ? ` The bot isn't shown ${kept}.` : ""}`;
      },
      decide: async (card, { choice, input }, { botId, host }) => {
        const { data } = card;
        if (choice !== "fill") return;
        const { save = false, values: typed = [] } = (input ?? {}) as {
          values?: string[];
          save?: boolean;
        };
        const item = data.item ? (await read(host))[data.item.id] : null;
        const values = data.fields.map((field, at) => {
          const text =
            item === null
              ? typed[at]
              : item?.kind === "login" || item?.kind === "contact"
                ? valueOf(item, field.kind)
                : undefined;
          if (!text)
            throw new Error(
              item === null
                ? `Enter the ${field.label.toLowerCase()}.`
                : `${data.item!.name} is no longer in the vault.`,
            );
          const { kind, name, ref } = field;
          // What the user types, the page shows to nobody.
          return {
            hide: hideOf(kind) ?? (item ? undefined : ("field" as const)),
            kind,
            name,
            ref,
            text,
          };
        });
        let failure: string | null = null;
        let now = "";
        try {
          now = (await host.askServer(data.server.id, "fillHere", {
            botId,
            place: data.place,
            values,
          } satisfies VaultCommands["fillHere"]["input"])) as string;
        } catch (error) {
          failure = conceal(
            reason(error),
            values.flatMap(({ kind, text }) =>
              isSecret(kind) ? formsOf(text) : [],
            ),
          );
        }
        const saved = !save
          ? null
          : data.saves === "login" && data.place.kind === "tab"
            ? await saveLogin(host, {
                hint: "",
                password: values.find(({ kind }) => kind === "password")!.text,
                username:
                  values.find(
                    ({ kind }) => kind === "username" || kind === "email",
                  )?.text ??
                  data.username ??
                  "",
                website: data.place.origin,
              })
            : data.saves === "contact"
              ? await saveContact(
                  host,
                  contactFrom(
                    data.fields,
                    values.map(({ text }) => text),
                  ),
                  // Asked again, it is the same one.
                  card.id.slice(0, 8),
                )
              : null;
        const keeping = saved
          ? ` They saved it in the vault as [${saved}].`
          : "";
        return {
          data: { ...data, failure, saved: saved !== null },
          wake: failure
            ? `The user answered your form for ${data.where}, but it could not be filled in: ${failure}${keeping} Look at it again, and ${saved ? "fill it with fill_from_vault" : "ask again if it still needs filling"}.`
            : `The user's answers to your form are in ${data.where}. ${now}${keeping}`,
        };
      },
    }),
    secret: defineCard<SecretCard>({
      text: ({ choice, data, state }) =>
        state === "waiting"
          ? `${data.why} Enter ${data.name} (${data.description}) in Multibots on your computer.`
          : choice === "save"
            ? `Saved ${data.name} in the vault. The bot isn't shown it.`
            : `You didn't save ${data.name}.`,
      decide: async ({ data }, { choice, input }, { host }) => {
        if (choice !== "save") return;
        await saveSecret(host, {
          description: data.description,
          name: data.name,
          value: String((input as { value?: unknown } | null)?.value ?? ""),
        });
        return {
          wake: `The user saved ${data.name} in the vault: use it with shell_with_secrets.`,
        };
      },
    }),
  },
  commands: {
    list: async (_input, { host }) => {
      const kept = await read(host);
      return {
        contacts: all(kept, "contact").map(
          ({ at: _at, kind: _kind, ...contact }) => contact,
        ),
        logins: all(kept, "login").map(({ hint, id, username, website }) => ({
          hint,
          id,
          username,
          website,
        })),
        secrets: all(kept, "secret").map(({ description, id, name }) => ({
          description,
          id,
          name,
        })),
      };
    },
    saveLogin: async (login, { host }) => {
      await saveLogin(host, login);
      return null;
    },
    saveContact: async (contact, { host }) => {
      await saveContact(host, contact);
      return null;
    },
    saveSecret: async (secret, { host }) => {
      await saveSecret(host, secret);
      return null;
    },
    remove: async ({ id }, { host }) => {
      await put(host, (kept): { [id: string]: Item } =>
        kept[id] ? { [id]: { at: after(kept[id]), kind: "removed" } } : {},
      );
      return null;
    },
    importLogins: async (logins, { host }) => {
      let added = 0;
      await put(host, (kept) => {
        const have = new Set(all(kept, "login").map(loginName));
        const made: Kept = {};
        for (const { password, username, website } of logins) {
          const login = { username: username.trim(), website };
          if (
            !password ||
            originOf(website) !== website ||
            have.has(loginName(login))
          )
            continue;
          have.add(loginName(login));
          made[newId()] = {
            ...login,
            at: Date.now(),
            hint: "",
            kind: "login",
            password,
          };
        }
        added = Object.keys(made).length;
        return made;
      });
      return added;
    },
    fillHere: (asked, { host }) => fillHere(host, asked),
  },
  // Each thing as it was last saved or removed, whichever server it was on,
  // and one of what there is one of.
  merge: (_file, older, newer) => {
    const before = older as Kept;
    const now = newer as Kept;
    const missing = Object.entries(before).filter(
      ([id, item]) => !now[id] || item.at > now[id].at,
    );
    const both = { ...now, ...Object.fromEntries(missing) };
    const merged = settled(both);
    return missing.length || merged !== both ? merged : undefined;
  },
});
