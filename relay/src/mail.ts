import { check } from "@wrkrsh/webhooks";

import {
  aliased,
  mostBytes,
  mostFiles,
  nameFault,
} from "../../src/shared/features/email";
import type { Env } from "./env";
import { addressIn, type Letter } from "./mailbox";
import {
  answer,
  bearer,
  cloudOf,
  invitesIn,
  json,
  readBody,
  sha256,
} from "./http";

// The bots' email addresses, at a domain of ours: a user claims one name
// there, for good, and their computers take what comes for it and send from
// it. Resend receives and sends for the domain. A name is held by a secret of
// its user's, whose hash is all that is kept, and each is a Durable Object
// (./mailbox.ts). Only a user it is on for claims one: there are no accounts
// here, so their Multibots Cloud stands for them, with requests signed as to
// it (`userHeaders`, src/shared/peer.ts), and MAIL_INVITES lists the invites
// of those it is on for.
//
// GET /mail           200 with {"domain", "allowed"}: the domain, null until
//                     there is one, and whether the user whose request it is
//                     may claim a name.
// GET /mail/<name>    200 with {"address", "free"}, or 400 with {"error"} for
//                     what can't be a name.
// PUT /mail/<name>    Authorization: Bearer <secret>: claims it, 200 with
//                     {"address"}, as again for the same secret; 409 when it
//                     is another's or the user has one, 400 for what can't
//                     be one, and 403 for a user it isn't on for.
//
// And for its holder, with the same Authorization, 401 for another's:
//
// GET /mail/<name>    200 with {"address", "mail"}: what waits, oldest first,
//                     each {"id", "at", "size", "from", "to",
//                     "authenticated"}, for 30 days at most. As a WebSocket,
//                     "mail" when something waits and whenever more comes;
//                     "ping" is answered "pong". A new listener replaces the
//                     one before.
// GET /mail/<name>/<id>  One that waits, whole, as it came.
// DELETE /mail/<name>/<id>  204: its computers keep it, so it goes from here.
// POST /mail/<name>   Sends a letter (`Letter`, ./mailbox.ts): 200 with
//                     {"sent", "skipped", "failed"}, each a list of
//                     addresses, and {"why"} it failed for some; 422 with {"error"} when none of it was sent;
//                     502 when that can't be told, and the same letter, by
//                     its key, can be sent again without going twice.
//
// And for others:
//
// /mail/<name>/unsubscribe/<token>  Where someone the address wrote to says
//                     they want no more: a page, whose button POSTs, as a
//                     mail app's own does at once (RFC 8058).
// POST /mail          Resend's webhook, signed: a mail came, or one that was
//                     sent bounced or was called spam. It fails, so Resend
//                     brings it again, when the mail can't be kept now.

// The files in base64, and the words.
const letterBytes = Math.ceil((mostBytes * 4) / 3) + 4 * 1024 * 1024;
// Programs, which mail services turn down.
const programs =
  /\.(?:ade|adp|apk|app|appx|bat|cab|chm|cmd|com|cpl|dll|dmg|exe|hta|ins|iso|isp|jar|js|jse|lib|lnk|mde|msc|msi|msp|mst|pif|pkg|ps1|scr|sct|sh|shb|sys|vb|vbe|vbs|vxd|wsc|wsf|wsh)$/i;
const anAddress =
  /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;
const aMessageId = /^<[^\s<>]{1,900}>$/;

const isText = (value: unknown): value is string => typeof value === "string";
const isList = (value: unknown, of: RegExp): value is string[] =>
  Array.isArray(value) && value.every((each) => isText(each) && of.test(each));

// A letter as it was asked for, or why it can't be sent.
const letterIn = (body: string): Letter | string => {
  let asked: Partial<Record<keyof Letter, unknown>>;
  try {
    asked = Object(JSON.parse(body)) as typeof asked;
  } catch {
    return "That is no letter.";
  }
  const { alias, bcc, cc, files, html, key, references, subject, text, to } =
    asked;
  for (const list of [to, cc, bcc])
    if (!isList(list, anAddress))
      return "Check the addresses: one of them isn't an email address.";
  if (
    !isText(key) ||
    !/^[\w-]{16,100}$/.test(key) ||
    !(alias === null || (isText(alias) && aliased.test(alias))) ||
    !isText(subject) ||
    !isText(text) ||
    !(html === null || isText(html)) ||
    !isList(references, aMessageId) ||
    !Array.isArray(files)
  )
    return "That is no letter.";
  if (files.length > mostFiles)
    return `An email takes at most ${mostFiles} files.`;
  let bytes = 0;
  for (const file of files as Partial<Letter["files"][number]>[]) {
    if (
      !isText(file.name) ||
      !isText(file.type) ||
      !isText(file.data) ||
      !(file.cid === null || isText(file.cid))
    )
      return "That is no letter.";
    if (programs.test(file.name))
      return `${file.name} is a program, which can't be emailed.`;
    bytes += (file.data.length * 3) / 4;
  }
  if (bytes > mostBytes + 2 * files.length)
    return `An email's files hold at most ${mostBytes / 1024 / 1024} MB together.`;
  return {
    alias,
    bcc: bcc as string[],
    cc: cc as string[],
    files: files as Letter["files"],
    html,
    key,
    references: references.slice(-20),
    subject: subject.replace(/\s+/g, " ").trim(),
    text,
    to: to as string[],
  };
};

// What Resend says happened.
type Event = {
  type?: string;
  data?: {
    email_id?: string;
    created_at?: string;
    from?: string;
    to?: string[];
    cc?: string[] | null;
    bcc?: string[] | null;
    received_for?: string[] | null;
    tags?: { only?: string } | null;
    bounce?: { type?: string } | null;
  };
};

const hear = async (request: Request, env: Env) => {
  const body = await readBody(request, 1024 * 1024);
  if (body === null) return answer(413);
  if (!env.MAIL_DOMAIN || !env.RESEND_WEBHOOK_SECRET || !env.RESEND_API_KEY)
    return answer(503);
  const checked = await check(
    "standard",
    env.RESEND_WEBHOOK_SECRET,
    request.headers,
    body,
  );
  if (checked !== "take") return answer(401);
  const { data = {}, type } = JSON.parse(body) as Event;
  // The names at our domain among some addresses, each with those that are
  // its own: itself and its aliases.
  const named = (addresses: string[]) => {
    const names = new Map<string, string[]>();
    for (const address of new Set(addresses.map(addressIn))) {
      const at = address.lastIndexOf("@");
      const name = address.slice(0, at).split("+")[0]!;
      if (address.slice(at + 1) !== env.MAIL_DOMAIN || nameFault(name))
        continue;
      names.set(name, [...(names.get(name) ?? []), address]);
    }
    return names;
  };
  if (type === "email.received" && data.email_id) {
    const came = Date.parse(data.created_at ?? "");
    let kept = true;
    for (const [name, to] of named(
      [data.to, data.cc, data.bcc, data.received_for].flatMap(
        (addresses) => addresses ?? [],
      ),
    ))
      try {
        await env.MAILBOXES.getByName(name).receive(
          data.email_id,
          Number.isNaN(came) ? Date.now() : came,
          to,
        );
      } catch (error) {
        console.error("A mail could not be kept.", String(error));
        kept = false;
      }
    if (!kept) return answer(503);
  } else if (
    (type === "email.complained" ||
      (type === "email.bounced" && data.bounce?.type === "Permanent")) &&
    data.from &&
    // Of a message to several, it can't be told whose it was.
    data.tags?.only === "yes"
  ) {
    for (const name of named([data.from]).keys())
      for (const address of data.to ?? [])
        await env.MAILBOXES.getByName(name).block(addressIn(address));
  }
  return answer(200);
};

// Who asks, for what is limited by it: their address, or the network of an
// IPv6 one, as whoever has one has all of it; and a cloud of a user's, which
// has no address of its own, by its id, so long as there is such a cloud.
const askerOf = async (request: Request, env: Env) => {
  const cloud = request.headers.get("x-cloud") ?? "";
  if (/^[0-9a-f]{32}$/.test(cloud) && (await env.CLOUDS.getByName(cloud).on()))
    return `cloud ${cloud}`;
  const from = request.headers.get("cf-connecting-ip") ?? "";
  if (!from.includes(":")) return from;
  const [start = "", end = ""] = from.split("::");
  const groups = start.split(":").filter(Boolean);
  const last = end.split(":").filter(Boolean);
  while (from.includes("::") && groups.length + last.length < 8)
    groups.push("0");
  return [...groups, ...last].slice(0, 4).join(":");
};

// The user whose request it is, by their cloud's id, or null.
const userOf = async (request: Request, env: Env) => {
  const id = request.headers.get("x-openbots-cloud") ?? "";
  return /^[0-9a-f]{32}$/.test(id) &&
    (await env.CLOUDS.getByName(id).signed({
      at: request.headers.get("x-openbots-at") ?? "",
      body: "",
      method: request.method,
      path: new URL(request.url).pathname,
      signature: request.headers.get("x-openbots-signature") ?? "",
    }))
    ? id
    : null;
};
// Whether a user may claim an address.
const allowed = async (user: string | null, env: Env) =>
  user !== null &&
  (await Promise.all(invitesIn(env.MAIL_INVITES).map(cloudOf))).includes(user);

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}button{font:inherit;padding:.4rem .9rem}</style>${body}`,
    {
      headers: {
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "no-referrer",
      },
    },
  );

// Someone says they want no more email from an address, by the link it sent
// them.
const leave = async (
  request: Request,
  env: Env,
  name: string,
  token: string,
) => {
  if (request.method !== "GET" && request.method !== "POST") return answer(405);
  const left = request.method === "POST";
  if (!(await env.MAILBOXES.getByName(name).unsubscribe(token, left)))
    return answer(404, "That link isn't valid.");
  const address = `<b>${name}@${env.MAIL_DOMAIN}</b>`;
  return left
    ? page("Unsubscribed", `<p>${address} won't email you again.</p>`)
    : page(
        "Unsubscribe",
        `<p>Get no more email from ${address}?</p><form method="post"><button>Unsubscribe</button></form>`,
      );
};

export const mail = async (request: Request, env: Env): Promise<Response> => {
  const { origin, pathname } = new URL(request.url);
  const [, , name = "", id, token, ...rest] = pathname.split("/");
  const { method } = request;
  if (pathname === "/mail" && method === "POST") return hear(request, env);
  const open = env.MAIL_DOMAIN && env.RESEND_API_KEY;
  if (pathname !== "/mail" && (!open || rest.length)) return answer(404);
  if (id === "unsubscribe" && token) {
    if (nameFault(name) || !/^[0-9a-f]{32}$/.test(token)) return answer(404);
    if (!(await env.POSTS.limit({ key: `mail ${name}` })).success)
      return answer(429);
    return leave(request, env, name, token);
  }
  const from = await askerOf(request, env);
  if (!(await env.MAILS.limit({ key: from })).success)
    return json(429, { error: "Too many tries. Wait a minute." });
  if (pathname === "/mail")
    return method === "GET"
      ? json(200, {
          allowed: await allowed(await userOf(request, env), env),
          domain: open ? env.MAIL_DOMAIN : null,
        })
      : answer(405);
  const fault = nameFault(name);
  if (fault) return json(400, { error: fault });
  const address = `${name}@${env.MAIL_DOMAIN}`;
  const box = env.MAILBOXES.getByName(name);
  const secret = bearer(request);
  if (!secret) {
    if (method !== "GET" || id !== undefined) return answer(401);
    return json(200, { address, free: (await box.owner()) === null });
  }
  if (secret.length < 32 || secret.length > 200) return answer(401);
  const holder = await sha256(secret);
  if (method === "PUT" && id === undefined) {
    const taken = json(409, { error: `${address} is taken.` });
    const owner = await box.owner();
    if (owner !== null)
      return owner === holder ? json(200, { address }) : taken;
    const user = await userOf(request, env);
    if (user === null || !(await allowed(user, env)))
      return json(403, { error: "Email addresses aren't on for you yet." });
    const had = await env.ALLOWANCE.getByName(`user ${user}`).claim(
      name,
      holder,
    );
    return had === name
      ? json(200, { address })
      : had === null
        ? taken
        : json(409, {
            error: `You have an address already: ${had}@${env.MAIL_DOMAIN}.`,
          });
  }
  if ((await box.owner()) !== holder) return answer(401);
  if (method === "GET") {
    const listens = request.headers.get("upgrade")?.toLowerCase();
    return id === undefined && listens !== "websocket"
      ? json(200, { address, mail: await box.waiting() })
      : box.fetch(request);
  }
  if (method === "DELETE" && id !== undefined) {
    await box.drop(id);
    return answer(204);
  }
  if (method !== "POST" || id !== undefined) return answer(405);
  const body = await readBody(request, letterBytes);
  if (body === null)
    return json(422, {
      error: `An email's files hold at most ${mostBytes / 1024 / 1024} MB together.`,
    });
  const letter = letterIn(body);
  if (isText(letter)) return json(422, { error: letter });
  const posted = await box.send(
    letter,
    letter.alias ? `${name}+${letter.alias}@${env.MAIL_DOMAIN}` : address,
    `${origin}/mail/${name}`,
  );
  return "error" in posted
    ? json(posted.maybe ? 502 : 422, { error: posted.error })
    : json(200, posted);
};
