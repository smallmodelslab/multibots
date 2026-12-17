import { createHash } from "node:crypto";

import type { FeatureHost } from "../../features";
import { MaybeSent } from "../../plugins";
import { addressOf, arrived, kept, link, type Held } from "./inbox";

// The bots' address at a domain of the user's own that Resend receives and
// sends for, on the user's Resend API key, in place of one at the relay. Its
// mail is taken by asking Resend for what came, so nothing has to reach this
// computer from outside.

const api = "https://api.resend.com";
const unreached = "Resend can't be reached. Try again.";

const resend = async <T>(key: string, path: string, init: RequestInit = {}) => {
  const got = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    signal: AbortSignal.timeout(120_000),
  }).catch(() => {
    throw new Error(unreached);
  });
  const body = (await got.json().catch(() => null)) as
    | (T & { message?: string; name?: string })
    | null;
  // An answer that went but can't be read says nothing of what was done.
  if (got.ok && !body) throw new Error("Resend's answer couldn't be read.");
  if (!got.ok || !body)
    throw Object.assign(
      new Error(
        body?.name === "restricted_api_key"
          ? "Resend turned down the API key: use one with full access."
          : (body?.message ?? `Resend answered ${got.status}.`),
      ),
      { status: got.status },
    );
  return body;
};

type Domain = {
  name: string;
  status: string;
  capabilities?: { sending?: string; receiving?: string };
};

// Links an address at one of the user's Resend domains, once it is sure
// Resend receives and sends there.
export const linkResend = async (
  host: FeatureHost,
  key: string,
  address: string,
) => {
  const held = await addressOf(host);
  if (held)
    throw new Error(`Your bots have an address already: ${held.address}.`);
  const wanted = address.trim().toLowerCase();
  if (!/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(wanted))
    throw new Error("Type an address such as bots@example.com.");
  const [name, at] = wanted.split("@") as [string, string];
  const { data } = await resend<{ data: Domain[] }>(
    key.trim(),
    "/domains?limit=100",
  );
  const domain = data.find((each) => each.name === at);
  if (!domain) throw new Error(`${at} isn't a domain of that Resend account.`);
  if (domain.capabilities?.receiving !== "enabled")
    throw new Error(
      `Resend doesn't receive mail at ${at} yet: turn on receiving for it in Resend first.`,
    );
  if (domain.status !== "verified" || domain.capabilities.sending !== "enabled")
    throw new Error(
      `Resend can't send from ${at} yet: verify it in Resend first.`,
    );
  return link(host, key.trim(), {
    address: wanted,
    name,
    resend: { since: Date.now() },
  });
};

// Whether mail to this address is the bots': their own, or an alias of it.
const ours = (address: string, to: string) => {
  const [name, at] = address.split("@");
  const [local, domain] = to.toLowerCase().split("@");
  return (
    domain === at && (local === name || Boolean(local?.startsWith(`${name}+`)))
  );
};
const bare = (from: string) =>
  (/<([^<>\s]+@[^<>\s]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

type Came = {
  id: string;
  attachments?: { size: number }[];
  to: string[];
  cc: string[];
  bcc?: string[];
  from: string;
  created_at: string;
};
type Whole = Came & {
  received_for?: string[];
  authentication: { dmarc: string } | null;
  raw: { download_url: string } | null;
};

// When it last took all that came, less a minute for what Resend lists late.
const cursorFile = "email/resend.json";
const lateMs = 60_000;
// The mail to the domain's other addresses, by Resend's id, known on each
// server so it is not read again.
const others = new WeakMap<FeatureHost, Set<string>>();

// Takes what came to the bots' address since it last looked, and looks from
// there next time once all of it is kept.
export const collectResend = async (host: FeatureHost, held: Held) => {
  const { address, resend: linked, secret } = held;
  if (!linked) return;
  const began = Date.now();
  const { after } = await host.shared.read(cursorFile, { after: 0 });
  const start = new Date(Math.max(linked.since, after) - lateMs).toISOString();
  const theirs = others.get(host) ?? new Set<string>();
  others.set(host, theirs);
  const retrieve = (id: string) =>
    resend<Whole>(secret, `/emails/receiving/${id}`);
  let failure: unknown = null;
  // When the oldest mail too large for this server came: it waits for one
  // that keeps it, and the next look starts no later.
  let waits = Infinity;
  let cursor = "";
  // Beyond what Resend keeps, the start is refused: then all it keeps.
  let since = `&start_date=${encodeURIComponent(start)}`;
  for (;;) {
    let page: { data: Came[]; has_more: boolean };
    try {
      page = await resend(
        secret,
        `/emails/receiving?limit=100${since}${cursor && `&after=${cursor}`}`,
      );
    } catch (error) {
      if ((error as { status?: number }).status !== 422 || !since) throw error;
      since = "";
      continue;
    }
    for (const came of page.data) {
      const at = Date.parse(came.created_at);
      if (at < linked.since || theirs.has(came.id)) continue;
      const id = `${new Date(at).toISOString().slice(0, 10)}-${createHash("sha256").update(`resend ${came.id}`).digest("hex").slice(0, 10)}`;
      const size = (came.attachments ?? []).reduce(
        (all, { size }) => all + size,
        0,
      );
      if (size > host.largest) {
        waits = Math.min(waits, at);
        continue;
      }
      try {
        // Mail its header doesn't name it in, as by Bcc or a list, is
        // known by whom Resend received it for.
        let whole: Whole | null = null;
        let named = [...came.to, ...came.cc, ...(came.bcc ?? [])]
          .map(bare)
          .filter((to) => ours(address, to));
        if (!named.length) {
          whole = await retrieve(came.id);
          named = (whole.received_for ?? [])
            .map(bare)
            .filter((to) => ours(address, to));
          if (!named.length) {
            theirs.add(came.id);
            continue;
          }
        }
        await arrived(host, id, async () => {
          whole ??= await retrieve(came.id);
          if (!whole.raw) throw new Error("Resend has no copy of an email.");
          const got = await fetch(whole.raw.download_url, {
            signal: AbortSignal.timeout(120_000),
          }).catch(() => {
            throw new Error(unreached);
          });
          if (!got.ok)
            throw new Error(`Resend answered ${got.status} for an email.`);
          const bytes = new Uint8Array(await got.arrayBuffer());
          // Taken by a server that keeps it, once one leads.
          if (bytes.byteLength > host.largest)
            throw new Error(`${host.name} doesn't keep an email this large.`);
          return kept(
            host,
            {
              at,
              authenticated: whole.authentication?.dmarc === "pass",
              from: bare(came.from),
              id,
              to: named,
            },
            bytes,
          );
        });
      } catch (error) {
        failure ??= error;
      }
    }
    cursor = page.data.at(-1)?.id ?? "";
    if (!page.has_more || !cursor) break;
  }
  if (failure) throw failure;
  await host.shared.write(cursorFile, { after: Math.min(began, waits) });
};

// Sends a letter through Resend, by the key that makes one sent twice go
// once, and settles with whom it went to.
export const sendResend = async (
  secret: string,
  from: string,
  letter: {
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    text: string;
    html: string | null;
    references: string[];
    files: { cid: string | null; data: string; name: string; type: string }[];
  },
  key: string,
) => {
  try {
    await resend(secret, "/emails", {
      body: JSON.stringify({
        attachments: letter.files.map(({ cid, data, name, type }) => ({
          content: data,
          content_type: type,
          filename: name,
          ...(cid && { content_id: cid }),
        })),
        bcc: letter.bcc,
        cc: letter.cc,
        from,
        headers: letter.references.length
          ? {
              "In-Reply-To": letter.references.at(-1),
              References: letter.references.join(" "),
            }
          : undefined,
        ...(letter.html && { html: letter.html }),
        subject: letter.subject,
        text: letter.text,
        to: letter.to,
      }),
      headers: { "idempotency-key": key },
      method: "POST",
    });
  } catch (error) {
    // Another send by the same key may be under way (409).
    const status = (error as { status?: number }).status;
    if (status === undefined || status === 409 || status >= 500)
      throw new MaybeSent((error as Error).message);
    throw error;
  }
  return [...letter.to, ...letter.cc, ...letter.bcc].map((each) =>
    each.toLowerCase(),
  );
};
