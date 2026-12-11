import type { ToolSet } from "ai";

import type { FeatureHost, Outgoing, Run, Sender } from "../features";

// The messages a bot sends through the user's apps, by Composio's tools:
// which calls send one, what the user is shown of it, and the call it is
// once they send it.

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
  // Those the draft can't show.
  hidden?: string[];
  // What it takes that names someone or something by an id, as the user
  // knows it; what isn't found is left as it is.
  look?: (args: Args, ask: Ask) => Promise<Partial<Outgoing>>;
};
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
const outlookMail = (ask: Ask, { message_id, user_id }: Args) =>
  ask("OUTLOOK_GET_MESSAGE", {
    message_id,
    ...(user_id ? { user_id } : {}),
    select: ["subject", "from"],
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
        find(await ask("SLACK_RETRIEVE_DETAILED_USER_INFORMATION", { user }), [
          "real_name",
          "display_name",
        ]) ?? id,
      ],
    });
    if (/^[UW]/.test(id)) return person(id);
    const about = await ask("SLACK_RETRIEVE_CONVERSATION_INFORMATION", {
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
      ? find(await ask("MICROSOFT_TEAMS_GET_CHAT", { chat_id }), ["topic"])
      : find(
          await ask("MICROSOFT_TEAMS_GET_CHANNEL", { channel_id, team_id }),
          ["displayName"],
        );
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
          await ask("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {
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
        find(await ask("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { thread_id }), [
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
    body: ["comment"],
    kind: "email",
    look: async (args, ask) => ({
      to: ["Everyone on the email it answers"],
      ...titled("Re:", find(await outlookMail(ask, args), ["subject"])),
    }),
  },
  OUTLOOK_REPLY_EMAIL: {
    ...outlook,
    body: ["comment"],
    look: async (args, ask) => {
      const mail = await outlookMail(ask, args);
      const from = find(mail, ["address"]);
      return {
        ...titled("Re:", find(mail, ["subject"])),
        ...(from ? { to: [from] } : {}),
      };
    },
  },
  OUTLOOK_SEND_EMAIL: {
    ...outlook,
    body: ["body"],
    subject: ["subject"],
    to: ["to", "to_email"],
  },
  SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK: {
    ...slack,
    body: ["initial_comment"],
    files: ["file"],
    hidden: ["blocks", "content"],
    to: ["channels", "channel"],
  },
};
for (const app of ["SLACK", "SLACKBOT"])
  for (const tool of [
    "CHAT_POST_MESSAGE",
    "SCHEDULE_MESSAGE",
    "SEND_EPHEMERAL_MESSAGE",
    "SEND_ME_MESSAGE",
    "SEND_MESSAGE",
  ])
    shapes[`${app}_${tool}`] = slack;

// Every other app's, by what its tools are called: what sends, answers or
// forwards something, or makes a message. Its parts are guessed by the names
// apps give them, and the rest shown as it is.
const sends = /_(FORWARD|REPLY|SEND)(_|$)/;
const makes =
  /_(CREATE|CROSSPOST|POST|PUBLISH|RESEND|SCHEDULE)_(\w+_)?(DM|EMAIL|MESSAGE|MESSAGE_REPLY|SMS|CAMPAIGN)$/;
const reads =
  /_(ADD|CANCEL|DELETE|DUPLICATE|EDIT|EXPORT|FETCH|FIND|GET|LIST|PATCH|REMOVE|RETRIEVE|SEARCH|SETTINGS|THREAD_FROM|UNSCHEDULE|UPDATE|VERIFY|VIEW)_/;
const guessed: Shape = {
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
  ],
  cc: ["cc", "cc_emails"],
  kind: "chat",
  subject: ["subject"],
  to: [
    "to",
    "to_number",
    "recipient_email",
    "recipients",
    "recipient_id",
    "recipient",
    "chat_id",
    "channel_id",
    "channel",
    "conversation_id",
  ],
};
const shapeOf = (tool: string): Shape | null =>
  shapes[tool] ??
  ((sends.test(tool) || makes.test(tool)) && !reads.test(tool)
    ? { ...guessed, kind: /MAIL|RESEND|SENDGRID/.test(tool) ? "email" : "chat" }
    : null);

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
  if (known) return { app: known[1], name: known[2] };
  const [first = tool] = tool.split("_");
  return {
    app: first.toLowerCase(),
    name: first[0] + first.slice(1).toLowerCase(),
  };
};

// Arguments that say nothing the user needs to know.
const quiet = new Set([
  "as_user",
  "content_type",
  "disable_web_page_preview",
  "fallback_text",
  "include_signature",
  "is_html",
  "link_names",
  "locale",
  "mrkdwn",
  "parse",
  "save_to_sent_items",
  "team_id",
  "timezone",
  "to_name",
  "unfurl_links",
  "unfurl_media",
]);
const said = (name: string, value: unknown): [string, string] | null => {
  if (value === undefined || value === null || value === "") return null;
  if (name === "thread_ts") return ["Thread", "A reply in a thread"];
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
      }),
    ];
  const words = name.replaceAll("_", " ");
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

type Call = { tool: string; args: Args; account?: string };
type Part = "bcc" | "body" | "cc" | "files" | "subject" | "to";
// How a message is sent again as the call it was: what of the call the user
// isn't asked about, the argument each part is in, and the ids of whom it
// goes to by the names shown for them.
type With = Call & {
  parts: Partial<Record<Part, string>>;
  lists: Part[];
  rest?: string;
  ids?: { [shown: string]: string };
};
const parts: Part[] = ["bcc", "body", "cc", "files", "subject", "to"];

const within = <T>(ms: number, work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<null>((done) => {
      setTimeout(() => done(null), ms).unref();
    }),
  ]);

// The message a call sends, as a draft has it, with whom it goes to by name
// once it is `shown`; it fails for one a draft can't show, for the bot to
// write another way.
const messageOf = async (
  { account, args: given, tool }: Call,
  shape: Shape,
  host: FeatureHost,
  shown: boolean,
): Promise<Outgoing> => {
  const { replaces_draft: replaces, ...args } = given;
  const html =
    args.is_html === true ||
    args.content_type === "html" ||
    args.parse_mode === "HTML";
  if (html && shapes[tool])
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
    const key = keys.find((each) => args[each] !== undefined);
    // One of another app's tool without it can't take it, for all we know.
    if (!key && !shapes[tool]) continue;
    at[part] = key ?? keys[0]!;
    if (key ? Array.isArray(args[key]) : part === "bcc" || part === "cc")
      lists.push(part);
    // A tool whose arguments are only guessed at keeps its others, shown.
    for (const each of shapes[tool] ? keys : [key!]) delete rest[each];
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
  if (files.some((file) => typeof file !== "string"))
    throw new Error(
      `Give its files in ${at.files} by their paths in your folder.`,
    );

  const looked =
    (shown
      ? await within(
          8000,
          shape
            .look?.(args, (of, its) => host.plugins.run(of, its, account))
            .catch(() => null) ?? Promise.resolve(null),
        )
      : null) ?? {};
  const goesTo = looked.to ?? to;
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
        : at.to
          ? []
          : ["Whoever wrote what it answers"],
    ...(typeof replaces === "string" ? { replaces } : {}),
    with: {
      ...(account ? { account } : {}),
      args: rest,
      ...(looked.to && at.to && to.length === 1
        ? { ids: { [looked.to[0]!]: to[0]! } }
        : {}),
      lists,
      parts: at,
      ...(shape.rest ? { rest: shape.rest } : {}),
      tool,
    } satisfies With,
  };
};

// Sends one, by the call it is as the user left it. Its app is told of its
// files first.
export const sendByApp: Sender = async (message, { host }) => {
  if (!host.plugins.ready())
    throw new Error(`${host.name} has no Composio key.`);
  const {
    account,
    args,
    ids = {},
    lists,
    parts: at,
    rest,
    tool,
  } = message.with as With;
  const { app } = appOf(tool);
  const call: Args = { ...args };
  const put = (part: "bcc" | "cc" | "to", values: string[]) => {
    const key = at[part];
    if (!key || !values.length) return;
    if (lists.includes(part)) call[key] = values;
    else if (part === "to" && rest) {
      const [first, ...others] = values;
      call[key] = first;
      if (others.length) call[rest] = others;
    } else if (values.length > 1 && message.kind === "chat")
      throw new Error(`${message.app} takes one recipient at a time.`);
    else call[key] = values.join(", ");
  };
  put(
    "to",
    message.to.map((each) =>
      Object.hasOwn(ids, each) ? ids[each]! : slackName(app, each),
    ),
  );
  put("cc", message.cc ?? []);
  put("bcc", message.bcc ?? []);
  if (at.body && message.body) call[at.body] = message.body;
  if (at.subject && message.subject) call[at.subject] = message.subject;
  if (at.files && message.files.length) {
    const held = [];
    for (const file of message.files)
      held.push(await host.plugins.upload(file, { app, tool }));
    call[at.files] = held.length === 1 ? held[0] : held;
  }
  return host.plugins.run(tool, call, account);
};
const slackName = (app: string, to: string) =>
  app.startsWith("slack") ? to.replace(/^#/, "") : to;

const runner = "COMPOSIO_MULTI_EXECUTE_TOOL";
const about = `

A message you send to anyone with it, such as an email or a chat message, does not go out: the user is shown it as a draft in this conversation to review, change and send. Write it as plain text (Markdown where the tool takes it). Files to send with it go in the tool's file argument (attachment, file) as their paths in your folder. To write a draft again in place of one still waiting, add "replaces_draft": its id to the tool's arguments. Only the user can turn drafts off, on a draft's card.`;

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
        const results: unknown[] = [];
        const rest: { index: number; call: unknown }[] = [];
        for (const [index, call] of asked.entries()) {
          const { account, arguments: given, tool_slug } = (call ?? {}) as Args;
          const tool = String(tool_slug ?? "").toUpperCase();
          const args = parsed(given ?? {}) as Args | undefined;
          const shape = shapeOf(tool);
          const answer = (about: object) =>
            results.push({ index, tool_slug, ...about });
          // A file kept for oneself is sent to no one.
          const unshared =
            shape?.files?.[0] === "file" && !args?.channels && !args?.channel;
          if (!shape || (args && unshared) || (atOnce && !shapes[tool])) {
            rest.push({ call, index });
            continue;
          }
          try {
            if (!args || typeof args !== "object")
              throw new Error("Its arguments are not JSON.");
            if (tool.endsWith("_SEND_DRAFT"))
              throw new Error(
                "The user reviews what it says before it is sent: send it with the tool that sends a new message instead, and delete that draft.",
              );
            const message = await messageOf(
              {
                ...(typeof account === "string" && account ? { account } : {}),
                args,
                tool,
              },
              shape,
              run.host,
              !atOnce,
            ).catch((error: unknown) => {
              if (atOnce) return null;
              throw error;
            });
            if (!message) {
              rest.push({ call, index });
              continue;
            }
            answer({
              response: { data: await run.send(message), successful: true },
            });
          } catch (error) {
            answer({ error: reason(error) });
          }
        }
        if (!results.length) return execute(input as never, options);
        let ran: unknown = null;
        if (rest.length) {
          ran = await execute(
            {
              ...(input as object),
              tools: rest.map(({ call }) => call),
            } as never,
            options,
          );
          const { results: theirs } = ((ran as Args)?.data ?? {}) as Args;
          if (!Array.isArray(theirs)) return { drafts: results, others: ran };
          for (const [place, result] of theirs.entries()) {
            const { index } = result as { index?: number };
            results.push({
              ...(result as object),
              index: rest[typeof index === "number" ? index : place]?.index,
            });
          }
        }
        const failed = results.filter((each) => (each as Args).error).length;
        return {
          ...(ran as object | null),
          data: {
            ...((ran as Args | null)?.data as object | undefined),
            error_count: failed,
            results: results.sort(
              (a, b) => Number((a as Args).index) - Number((b as Args).index),
            ),
            success_count: results.length - failed,
            total_count: results.length,
          },
          successful: failed === 0,
        };
      },
    } as ToolSet[string],
  };
};
