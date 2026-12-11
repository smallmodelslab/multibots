import type { ToolSet } from "ai";

import type { FeatureHost, Outgoing, Run, Sender, Sent } from "../features";

// The messages a bot sends through the user's apps, by Composio's tools:
// which calls send one, what the user is shown of it, and the call it is
// once they send it. The connectors' go the same way
// (../connectors/messages.ts).

type Args = Record<string, unknown>;

// The arguments a message's parts are in, by name: the first there is of
// those a tool takes.
type Shape = {
  kind: Outgoing["kind"];
  body: string[];
  to?: string[];
  // Where the rest of whom it goes to are, when `to` takes one.
  rest?: string;
  cc?: string[];
  bcc?: string[];
  subject?: string[];
  files?: string[];
  // Whom it goes to when the app alone knows, in words.
  answers?: string;
  // Those the draft can't show.
  hidden?: string[];
  // Of a tool whose arguments are only guessed at.
  guessed?: true;
  // What it takes that names someone or something by an id, as the user
  // knows it; what isn't found is left as it is.
  look?: (args: Args, ask: Ask) => Promise<Partial<Outgoing>>;
};
// Runs a tool of the same app's, its name without the app's.
type Ask = (tool: string, args: Args) => Promise<unknown>;

// A value of that name anywhere in an answer, whose shape is each app's own.
const find = (value: unknown, names: string[]): string | null => {
  const queue = [value];
  while (queue.length) {
    const next = queue.shift();
    if (!next || typeof next !== "object") continue;
    for (const name of names) {
      const found = (next as Args)[name];
      if (typeof found === "string" && found) return found;
    }
    // As mail headers are.
    const { name, value: held } = next as Args;
    if (typeof name === "string" && typeof held === "string" && held)
      if (names.includes(name.toLowerCase())) return held;
    queue.push(...Object.values(next));
  }
  return null;
};

const gmail = {
  bcc: ["bcc"],
  cc: ["cc"],
  files: ["attachment"],
  kind: "email",
  rest: "extra_recipients",
  to: ["recipient_email", "to"],
} satisfies Partial<Shape>;
const titled = (prefix: string, subject: string | null) =>
  subject
    ? {
        subject: subject.toLowerCase().startsWith(prefix.toLowerCase())
          ? subject
          : `${prefix} ${subject}`,
      }
    : {};
const outlook = {
  bcc: ["bcc_emails"],
  cc: ["cc_emails"],
  files: ["attachment"],
  kind: "email",
} satisfies Partial<Shape>;
// Every address under a name anywhere in an answer.
const addressesIn = (value: unknown, name: string): string[] => {
  if (!value || typeof value !== "object") return [];
  if (name in value) {
    const all = (within: unknown): string[] =>
      within && typeof within === "object"
        ? Object.entries(within).flatMap(([key, each]) =>
            key === "address" && typeof each === "string" ? [each] : all(each),
          )
        : [];
    return all((value as Args)[name]);
  }
  return Object.values(value).flatMap((each) => addressesIn(each, name));
};
const outlookMail = (ask: Ask, { message_id, user_id }: Args) =>
  ask("GET_MESSAGE", {
    message_id,
    ...(user_id ? { user_id } : {}),
    select: ["subject", "from", "replyTo"],
  });
const slackId = /^[CDGUW][A-Z0-9]{7,}$/;
const slack: Shape = {
  body: ["markdown_text", "text"],
  hidden: ["attachments", "blocks"],
  kind: "chat",
  look: async (args, ask) => {
    const id = String(args.channel ?? args.channel_id ?? args.channels ?? "");
    if (!slackId.test(id)) return { to: [`#${id.replace(/^#/, "")}`] };
    const person = async (user: string) => ({
      to: [
        find(await ask("RETRIEVE_DETAILED_USER_INFORMATION", { user }), [
          "real_name",
          "display_name",
        ]) ?? id,
      ],
    });
    if (/^[UW]/.test(id)) return person(id);
    const about = await ask("RETRIEVE_CONVERSATION_INFORMATION", {
      channel: id,
    });
    const user = id.startsWith("D") ? find(about, ["user"]) : null;
    if (user) return person(user);
    const name = find(about, ["name"]);
    return name ? { to: [`#${name}`] } : {};
  },
  to: ["channel", "channel_id"],
};
const teams: Shape = {
  body: ["content"],
  hidden: ["attachments", "hostedContents", "hosted_contents", "mentions"],
  kind: "chat",
  look: async ({ channel_id, chat_id, team_id }, ask) => {
    const name = chat_id
      ? find(await ask("GET_CHAT", { chat_id }), ["topic"])
      : find(await ask("GET_CHANNEL", { channel_id, team_id }), [
          "displayName",
        ]);
    return name ? { to: [name] } : {};
  },
  subject: ["subject"],
};

const shapes: { [tool: string]: Shape } = {
  GMAIL_FORWARD_MESSAGE: {
    ...gmail,
    body: ["additional_text"],
    files: undefined,
    look: async ({ message_id }, ask) =>
      titled(
        "Fwd:",
        find(
          await ask("FETCH_MESSAGE_BY_MESSAGE_ID", {
            format: "metadata",
            message_id,
          }),
          ["subject"],
        ),
      ),
    rest: undefined,
    to: ["recipients"],
  },
  GMAIL_REPLY_TO_THREAD: {
    ...gmail,
    body: ["message_body"],
    look: async ({ thread_id }, ask) =>
      titled(
        "Re:",
        find(await ask("FETCH_MESSAGE_BY_THREAD_ID", { thread_id }), [
          "subject",
        ]),
      ),
  },
  GMAIL_SEND_EMAIL: { ...gmail, body: ["body"], subject: ["subject"] },
  MICROSOFT_TEAMS_POST_MESSAGE_REPLY: teams,
  MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE: teams,
  MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE: teams,
  MICROSOFT_TEAMS_TEAMS_POST_MESSAGE_REPLY: teams,
  OUTLOOK_FORWARD_MESSAGE: {
    body: ["comment"],
    kind: "email",
    look: async (args, ask) =>
      titled("Fwd:", find(await outlookMail(ask, args), ["subject"])),
    to: ["to_recipients"],
  },
  OUTLOOK_REPLY_ALL: {
    answers: "Everyone on the email it answers",
    body: ["comment"],
    kind: "email",
    look: async (args, ask) =>
      titled("Re:", find(await outlookMail(ask, args), ["subject"])),
  },
  OUTLOOK_REPLY_EMAIL: {
    ...outlook,
    answers: "Whoever wrote the email it answers",
    body: ["comment"],
    look: async (args, ask) => {
      const mail = await outlookMail(ask, args);
      // Whom it asks to be answered at, before whom it is from.
      const asks = addressesIn(mail, "replyTo");
      const to = asks.length ? asks : addressesIn(mail, "from");
      return {
        ...titled("Re:", find(mail, ["subject"])),
        ...(to.length ? { to } : {}),
      };
    },
  },
  OUTLOOK_SEND_EMAIL: {
    ...outlook,
    body: ["body"],
    subject: ["subject"],
    to: ["to", "to_email"],
  },
};
for (const app of ["SLACK", "SLACKBOT"]) {
  for (const tool of [
    "CHAT_POST_MESSAGE",
    "SCHEDULE_MESSAGE",
    "SEND_EPHEMERAL_MESSAGE",
    "SEND_ME_MESSAGE",
    "SEND_MESSAGE",
  ])
    shapes[`${app}_${tool}`] = slack;
  shapes[`${app}_UPLOAD_OR_CREATE_A_FILE_IN_SLACK`] = {
    ...slack,
    body: ["initial_comment"],
    files: ["file"],
    hidden: ["blocks", "content"],
    to: ["channels", "channel"],
  };
}

// Every other app's, by what its tools are called: what sends, answers or
// forwards something, or makes a message. Its parts are guessed by the names
// apps give them, and the rest shown as it is.
const sends = /_(FORWARDS?|REPLIES|REPLY|SENDS?)(_|$)/;
const makes =
  /_(CREATE|CROSSPOST|POST|PUBLISH|SCHEDULE)S?_(\w+_)?(DM|EMAIL|MESSAGE|MESSAGE_REPLY|SMS)(_(IN|TO)_\w+)?$|_(RESEND|SCHEDULE)_(\w+_)?(CAMPAIGN|SEND)$|_(ADD|COMPOSE|DELIVER|WRITE)_(DM|EMAIL|MAIL|MESSAGE|SMS)$|^APP_(DM|EMAIL|MAIL|MESSAGE|SMS)$/;
// Unless it only reads or tidies, as its first word says, after its app's
// name of a word or two; or it makes what is sent later, such as a draft.
const reads =
  /^[A-Z]+_((?!(CREATE|FORWARD|POST|REPLY|SCHEDULE|SEND)S?_)[A-Z]+_)?(CANCEL|CHECK|COUNT|DELETE|DUPLICATE|EDIT|EXPORT|FETCH|FIND|GET|HIDE|LIST|MARK|PATCH|READ|REMOVE|RETRIEVE|SEARCH|SETTINGS|SHOW|UNSCHEDULE|UPDATE|VERIFY|VIEW)S?_|^OUTLOOK_CREATE_|_CREATE_(\w+_)?(DRAFT|SEND|THREAD_FROM_MESSAGE)$|SEND_GRID_IP/;
const guessed: Shape = {
  guessed: true,
  bcc: ["bcc", "bcc_emails"],
  body: [
    "text",
    "body",
    "content",
    "message",
    "message_body",
    "markdown_text",
    "caption",
    "html",
    "payload",
  ],
  cc: ["cc", "cc_emails"],
  kind: "chat",
  subject: ["subject"],
  to: [
    "to",
    "to_number",
    "to_email",
    "recipient_email",
    "recipients",
    "recipient_id",
    "recipient",
    "chat_id",
    "channel_id",
    "channel",
    "conversation_id",
    "phone",
    "phone_number",
  ],
};
export const guessedShape = (tool: string): Shape | null =>
  (sends.test(tool) || makes.test(tool)) && !reads.test(tool)
    ? { ...guessed, kind: /MAIL|RESEND|SENDGRID/.test(tool) ? "email" : "chat" }
    : null;
const shapeOf = (tool: string) => shapes[tool] ?? guessedShape(tool);

// The apps of the tools, whose names begin with them.
const apps: [prefix: string, app: string, name: string][] = [
  ["AGENT_MAIL", "agent_mail", "AgentMail"],
  ["DISCORDBOT", "discordbot", "Discord"],
  ["GMAIL", "gmail", "Gmail"],
  ["MICROSOFT_TEAMS", "microsoft_teams", "Microsoft Teams"],
  ["OUTLOOK", "outlook", "Outlook"],
  ["SENDGRID", "sendgrid", "SendGrid"],
  ["SLACKBOT", "slackbot", "Slack"],
  ["SLACK", "slack", "Slack"],
  ["WHATSAPP", "whatsapp", "WhatsApp"],
  ["ZOHO_MAIL", "zoho_mail", "Zoho Mail"],
];
const appOf = (tool: string) => {
  const known = apps.find(([prefix]) => tool.startsWith(`${prefix}_`));
  if (known) return { app: known[1], name: known[2], prefix: known[0] };
  const [first = tool] = tool.split("_");
  return {
    app: first.toLowerCase(),
    name: first[0] + first.slice(1).toLowerCase(),
    prefix: first,
  };
};

// Arguments that say nothing the user needs to know.
const quiet = new Set([
  "as_user",
  "content_type",
  "disable_web_page_preview",
  "is_html",
  "link_names",
  "locale",
  "mrkdwn",
  "parse",
  "save_to_sent_items",
  "team_id",
  "timezone",
  "unfurl_links",
  "unfurl_media",
]);
const said = (
  name: string,
  value: unknown,
  timeZone: string,
): [string, string] | null => {
  if (value === undefined || value === null || value === "") return null;
  if (name === "thread_ts") return ["Thread", "A reply in a thread"];
  if (name === "include_signature")
    return value === true ? ["Signature", "Yours is added"] : null;
  if (name === "from_email" || name === "from_address" || name === "from")
    return [
      "From",
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    ];
  if (name === "post_at")
    return [
      "Goes out",
      new Date(Number(value) * 1000).toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      }),
    ];
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replaceAll("_", " ");
  return [
    words[0]!.toUpperCase() + words.slice(1),
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  ];
};

// Addresses as tools take them, in a list or with commas between; a name in
// quotes keeps its own.
const addresses = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(addresses)
    : typeof value === "string"
      ? (value.match(/(?:"[^"]*"|[^,;])+/g) ?? [])
          .map((each) => each.trim())
          .filter(Boolean)
      : typeof value === "number"
        ? [String(value)]
        : [];

// What a draft can show and change: words, or a list of them.
const plain = (value: unknown) =>
  [value].flat().every((each) => ["number", "string"].includes(typeof each));

type Call = { tool: string; args: Args; account?: string };
type Part = "bcc" | "body" | "cc" | "files" | "subject" | "to";
// How a message is sent again as the call it was: what of the call the user
// isn't asked about, the argument each part is in, and the ids of whom it
// goes to by the names shown for them.
type With = Call & {
  parts: Partial<Record<Part, string>>;
  lists: Part[];
  rest?: string;
  ids?: { [shown: string]: unknown };
};
const parts: Part[] = ["bcc", "body", "cc", "files", "subject", "to"];

const within = <T>(ms: number, work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<null>((done) => {
      setTimeout(() => done(null), ms).unref();
    }),
  ]);

// A name without its capitals and separators: an app of one's own may take
// `chatId` where Composio's take `chat_id`.
const bare = (name: string) => name.toLowerCase().replaceAll("_", "");

// Why a draft an app holds isn't sent.
export const unshown =
  "The user reviews what it says before it is sent: send it with the tool that sends a new message instead, and delete that draft.";

// The message a call sends, as a draft has it, with whom it goes to by name
// once it is `shown`; it fails for one a draft can't show, for the bot to
// write another way.
export const messageOf = async (
  { account, args: given, tool }: Call,
  shape: Shape,
  host: FeatureHost,
  shown: boolean,
): Promise<Outgoing & { with: With }> => {
  const { replaces_draft: replaces, ...args } = given;
  // Words that would go out beside those the user leaves.
  if (!shape.guessed) {
    delete args.fallback_text;
    delete args.to_name;
  }
  const html =
    args.is_html === true ||
    args.content_type === "html" ||
    args.parse_mode === "HTML";
  if (html && !shape.guessed)
    throw new Error(
      "The user reviews it before it is sent, so write it as plain text, not HTML.",
    );
  const unseen = shape.hidden?.find((key) => {
    const value = args[key];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  if (unseen)
    throw new Error(
      `The user reviews it before it is sent, and can't be shown its ${unseen}: say it in ${shape.body[0]}${shape.files ? `, with files in ${shape.files[0]}` : ""}.`,
    );

  const rest = { ...args };
  const at: With["parts"] = {};
  const lists: Part[] = [];
  for (const part of parts) {
    const keys = shape[part];
    if (!keys) continue;
    const names = Object.keys(args);
    const key = keys
      .map((each) => names.find((name) => bare(name) === bare(each)))
      .find((name) => name && plain(args[name]));
    // One of another app's tool without it can't take it, for all we know.
    if (!key && shape.guessed) continue;
    const odd = keys.find((each) => args[each] && !plain(args[each]));
    if (!shape.guessed && odd)
      throw new Error(
        `Give its ${odd} as ${part === "files" ? "paths in your folder" : "text"}.`,
      );
    at[part] = key ?? keys[0]!;
    if (key ? Array.isArray(args[key]) : part === "bcc" || part === "cc")
      lists.push(part);
    // A tool whose arguments are only guessed at keeps its others, shown.
    for (const each of shape.guessed ? [key!] : keys) delete rest[each];
    // The same said twice goes out as the user leaves the one they see.
    if (part === "body" && shape.guessed) delete rest.html;
  }
  if (shape.rest) delete rest[shape.rest];
  const text = (part: "body" | "subject") => {
    const value = at[part] ? args[at[part]] : undefined;
    return typeof value === "string" ? value : undefined;
  };
  const to = [
    ...(at.to ? addresses(args[at.to]) : []),
    ...(shape.rest ? addresses(args[shape.rest]) : []),
  ];
  const files = at.files ? [args[at.files]].flat().filter(Boolean) : [];
  const looked =
    (shown
      ? await within(
          8000,
          shape
            .look?.(args, (of, its) =>
              host.plugins.run(`${appOf(tool).prefix}_${of}`, its, account),
            )
            .catch(() => null) ?? Promise.resolve(null),
        )
      : null) ?? {};
  const goesTo = looked.to ?? to;
  // Ids that are numbers go back as numbers.
  const numbers = (at.to ? [args[at.to]].flat() : []).filter(
    (each) => typeof each === "number",
  );
  const aboutMail = shape.kind === "email" && Boolean(shape.look);
  const chat = args.chat_id ?? args.channel_id;
  return {
    app: appOf(tool).name,
    bcc: at.bcc ? addresses(args[at.bcc]) : [],
    body: text("body") ?? "",
    by: "plugins",
    cc: at.cc ? addresses(args[at.cc]) : [],
    files: files as string[],
    fixed: parts.filter((part) => !at[part]),
    kind: shape.kind,
    more: [
      ...(account ? [["Account", account] as [string, string]] : []),
      ...Object.entries(rest).flatMap(([key, value]) => {
        if (quiet.has(key) || (key === "user_id" && value === "me")) return [];
        // Whom it goes to, shown as that.
        if (shape === teams && (key === "chat_id" || key === "channel_id"))
          return [];
        // The email it is about, shown by its subject.
        if (aboutMail && (key === "message_id" || key === "thread_id"))
          return [];
        const row = said(
          shape === teams && key === "message_id" ? "thread_ts" : key,
          value,
          host.timeZone(),
        );
        return row ? [row] : [];
      }),
    ],
    subject:
      looked.subject ??
      text("subject") ??
      (aboutMail ? "Couldn't be looked up" : undefined),
    to: goesTo.length
      ? goesTo
      : shape === teams && chat
        ? [String(chat)]
        : shape.answers && !at.to
          ? [shape.answers]
          : [],
    ...(typeof replaces === "string" ? { replaces } : {}),
    with: {
      ...(account ? { account } : {}),
      args: rest,
      ...(looked.to && at.to && to.length === 1
        ? { ids: { [looked.to[0]!]: to[0]! } }
        : numbers.length
          ? { ids: Object.fromEntries(numbers.map((each) => [each, each])) }
          : {}),
      lists,
      parts: at,
      ...(shape.rest ? { rest: shape.rest } : {}),
      tool,
    },
  };
};

// The call a message is, as the user left it, but for its files; `idOf` is
// what its app knows someone by, of a name the user typed.
export const callOf = (
  message: Sent,
  idOf: (name: string) => string = (name) => name,
): Args => {
  const { args, ids = {}, lists, parts: at, rest } = message.with as With;
  const call: Args = { ...args };
  const put = (part: "bcc" | "cc" | "to", values: unknown[]) => {
    const key = at[part];
    if (!key || !values.length) return;
    if (lists.includes(part)) call[key] = values;
    else if (part === "to" && rest) {
      const [first, ...others] = values;
      call[key] = first;
      if (others.length) call[rest] = others;
    } else if (values.length > 1 && message.kind === "chat")
      throw new Error(`${message.app} takes one recipient at a time.`);
    else call[key] = values.length === 1 ? values[0] : values.join(", ");
  };
  put(
    "to",
    message.to.map((each) =>
      Object.hasOwn(ids, each) ? ids[each] : idOf(each),
    ),
  );
  put("cc", message.cc ?? []);
  put("bcc", message.bcc ?? []);
  if (at.body && message.body) call[at.body] = message.body;
  if (at.subject && message.subject) call[at.subject] = message.subject;
  return call;
};

// Sends one by Composio. Its app is told of its files first.
export const sendByApp: Sender = async (message, { host }) => {
  if (!host.plugins.ready())
    throw new Error(`${host.name} has no Composio key.`);
  const { account, parts: at, tool } = message.with as With;
  const { app } = appOf(tool);
  const call = callOf(message, (to) =>
    app.startsWith("slack") ? to.replace(/^#/, "") : to,
  );
  if (at.files && message.files.length) {
    const held = [];
    for (const file of message.files)
      held.push(await host.plugins.upload(file, { app, tool }));
    call[at.files] = held.length === 1 ? held[0] : held;
  }
  return host.plugins.run(tool, call, account);
};

const runner = "COMPOSIO_MULTI_EXECUTE_TOOL";
const about = `

A message you send to anyone with it, such as an email or a chat message, does not go out: the user is shown it as a draft in this conversation to review, change and send. If they turned drafts off for you, what they ask you to send goes out at once, so then call it only when they asked you to send. Write it as plain text (Markdown where the tool takes it). Files to send with it go in the tool's file argument (attachment, file) as their paths in your folder. To write a draft again in place of one still waiting, add "replaces_draft": its id to the tool's arguments. A message the answer says nothing of was not written. Only the user can turn drafts off, on a draft's card.`;

const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// The tool that runs the apps' tools, with the messages it would send taken
// out for the user to review (`run.send`) and the rest run as they were. Once
// `direct` says the user has the bot send what they ask for, so do those that
// no draft can show.
export const draftingByApp = (
  tools: ToolSet,
  run: Run,
  direct: () => Promise<boolean>,
): ToolSet => {
  const inner = tools[runner];
  const execute = inner?.execute;
  if (!inner || !execute) return tools;
  return {
    ...tools,
    [runner]: {
      ...inner,
      description: `${inner.description ?? ""}${about}`,
      execute: async (input: unknown, options: never) => {
        const atOnce = await direct();
        const asked = parsed((input as Args | null)?.tools);
        if (!Array.isArray(asked))
          throw new Error("Give the tools to run as a list in tools.");
        const results: { index?: number; error?: unknown }[] = [];
        const written: { index: number; slug: unknown; message: Outgoing }[] =
          [];
        const rest: { index: number; call: unknown }[] = [];
        for (const [index, call] of asked.entries()) {
          const {
            account,
            arguments: given,
            tool_slug: slug,
          } = (call ?? {}) as Args;
          const tool = String(slug ?? "").toUpperCase();
          const args = parsed(given ?? {}) as Args | undefined;
          const shape = shapeOf(tool);
          // A file kept for oneself is sent to no one.
          const unshared =
            shape?.files?.[0] === "file" && !args?.channels && !args?.channel;
          // One written in a draft's place is written as that was.
          const raw = atOnce && !args?.replaces_draft;
          if (!shape || (args && unshared) || (raw && !shapes[tool])) {
            rest.push({ call, index });
            continue;
          }
          try {
            if (!args || typeof args !== "object")
              throw new Error("Its arguments are not JSON.");
            if (tool.endsWith("_SEND_DRAFT")) throw new Error(unshown);
            const message = await messageOf(
              {
                ...(typeof account === "string" && account ? { account } : {}),
                args,
                tool,
              },
              shape,
              run.host,
              !atOnce,
            );
            written.push({ index, message, slug });
          } catch (error) {
            if (raw) rest.push({ call, index });
            else
              results.push({
                error: reason(error),
                index,
                tool_slug: slug,
              } as object);
          }
        }
        if (!written.length && !results.length)
          return execute(input as never, options);
        // The rest first: should it fail, the bot starts over, and nothing
        // was sent or written twice.
        let ran: Args | null = null;
        if (rest.length) {
          ran = (await execute(
            {
              ...(input as object),
              tools: rest.map(({ call }) => call),
            } as never,
            options,
          )) as Args;
          const { results: theirs } = (ran?.data ?? {}) as Args;
          if (Array.isArray(theirs))
            for (const [place, result] of theirs.entries())
              results.push({
                ...(result as object),
                index: rest[place]?.index,
              });
        }
        for (const { index, message, slug } of written)
          results.push({
            index,
            tool_slug: slug,
            ...(await run.send(message).then(
              (data) => ({ response: { data, successful: true } }),
              (error: unknown) => ({ error: reason(error) }),
            )),
          } as object);
        const failed = results.filter(({ error }) => error).length;
        return {
          ...(ran as object | null),
          data: {
            ...((ran as Args | null)?.data as object | undefined),
            error_count: failed,
            results: results.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)),
            success_count: results.length - failed,
            total_count: results.length,
          },
          successful: failed === 0,
        };
      },
    } as ToolSet[string],
  };
};
