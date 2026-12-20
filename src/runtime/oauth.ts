import type {
  AuthorizationServerMetadata,
  OAuthProtectedResourceMetadata,
} from "@modelcontextprotocol/client";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { isIPv4, type AddressInfo } from "node:net";

// Signing in to another app's MCP server: OAuth with PKCE, as the user
// allows it in their browser, which comes back to this computer. Multiwork
// (./multiwork.ts) and the connectors (./connectors) sign in with it.

// How long the user has to allow it.
const allowMs = 15 * 60_000;
const answerMs = 30_000;

// Where keys may go: over HTTPS, or to what is on the user's own computers
// and network, which Tailscale's is.
const ownIp =
  /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const ownName =
  /^(\[::1\]|\[f[cd][0-9a-f:]*\]|[^.[]+|.*\.(localhost|local|internal|ts\.net))$/;
export const localHost = (hostname: string) =>
  (isIPv4(hostname) ? ownIp : ownName).test(hostname);
export const addressOf = (url: string) => {
  const parsed = URL.parse(url);
  if (parsed?.protocol === "https:") return parsed;
  const { hostname } = parsed ?? { hostname: "" };
  if (parsed?.protocol === "http:" && localHost(hostname)) return parsed;
  throw new Error(
    parsed?.protocol === "http:"
      ? `${parsed.origin} isn't secure: over http:// anyone on the way reads what is sent. It has to start with https://.`
      : `${url} isn't the address of a server.`,
  );
};

// What renewing and revoking a sign-in take.
export type Grant = {
  client: { id: string; secret?: string; auth: "none" | "post" | "basic" };
  // The resource the tokens are for, when the server names one.
  resource?: string;
  tokenUrl: string;
  revokeUrl?: string;
};

// The app refused, by OAuth's name for why.
export class Refused extends Error {
  constructor(
    readonly code: string,
    said: string,
  ) {
    super(said);
  }
}

type Answer = Record<string, unknown>;

// An answer of an app's sign-in server, which says itself why it refuses. A
// refusal may come with any status.
const read = async (response: Response, name: string) => {
  const body = (await response.json().catch(() => null)) as Answer | null;
  if (typeof body?.error === "string")
    throw new Refused(
      body.error,
      typeof body.error_description === "string"
        ? body.error_description
        : `${name} refused: ${body.error}.`,
    );
  if (!response.ok || !body)
    throw new Error(`${name} answered ${response.status}.`);
  return body;
};

const post = (
  to: string,
  { client, resource }: Grant,
  fields: Record<string, string>,
  signal?: AbortSignal,
) =>
  fetch(to, {
    body: new URLSearchParams({
      ...fields,
      ...(resource === undefined ? {} : { resource }),
      ...(client.auth === "basic" ? {} : { client_id: client.id }),
      ...(client.auth === "post" ? { client_secret: client.secret! } : {}),
    }),
    headers: {
      accept: "application/json",
      ...(client.auth === "basic"
        ? {
            authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret!)}`).toString("base64")}`,
          }
        : {}),
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([
      AbortSignal.timeout(answerMs),
      ...(signal ? [signal] : []),
    ]),
  });

// Asks for tokens, with what earns them.
export const askTokens = async (
  name: string,
  grant: Grant,
  fields: Record<string, string>,
  signal?: AbortSignal,
) => {
  const answer = await read(
    await post(grant.tokenUrl, grant, fields, signal),
    name,
  );
  if (typeof answer.access_token !== "string" || !answer.access_token)
    throw new Error(`${name} gave no key.`);
  return answer as Answer & { access_token: string };
};

// Takes back a sign-in, where the app lets an app.
export const revoke = async (grant: Grant, token: string) => {
  if (grant.revokeUrl) await post(grant.revokeUrl, grant, { token });
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (each) => `&#${each.charCodeAt(0)};`);
const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><body style="font:16px system-ui;margin:20vh auto;max-width:28em;text-align:center"><h1 style="font-size:20px">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`;

const base64url = (bytes: Buffer) => bytes.toString("base64url");

// Multibots' own client, by the document that describes it, for the apps
// that read one rather than have each computer register. Only once it is
// there: an app refuses one that isn't in the browser, where nothing can be
// tried instead.
const documentUrl = () =>
  process.env.MULTIBOTS_OAUTH_CLIENT ??
  "https://multibots.ca/oauth/client.json";
const documentThere = async () => {
  const url = documentUrl();
  const served = await fetch(url, { signal: AbortSignal.timeout(5000) })
    .then(
      (response) =>
        response.json() as Promise<{
          client_id?: string;
          redirect_uris?: string[];
        }>,
    )
    .catch(() => null);
  return served?.client_id === url &&
    served.redirect_uris?.includes("http://127.0.0.1/callback")
    ? url
    : null;
};

export type Asking = {
  // The app, as messages name it.
  name: string;
  // Its MCP server, and where a refusal of it said to look for how to sign
  // in and what to ask for, if it did.
  url: string;
  metadataUrl?: URL;
  scope?: string;
  // What the app lists this client as, when it registers.
  client: string;
  // Whether it may go by Multibots' own document (`documentUrl`).
  document?: boolean;
  // A client the user registered with the app.
  registered?: { id: string; secret?: string };
  // What else the sign-in page is asked with.
  also?: Record<string, string>;
  // What the browser's tab says once it is done.
  done: { signedIn: string; failed: string };
  // What an error the browser came back with means, when not as usual.
  refused?: (code: string) => string | null;
  signal?: AbortSignal;
};

// A sign-in begun: what the browser opens, and what it comes to.
export type Begun = {
  url: string;
  // The grant and the app's whole answer, once the user allowed it.
  signedIn: Promise<{
    grant: Grant;
    answer: Answer & { access_token: string };
  }>;
  // The address the browser ended on, when it couldn't come back here.
  finish: (address: string) => void;
  // Ends it, the browser's tab saying how. Once ended it stays as it was.
  end: (signedIn: boolean, text: string) => void;
};

const clientOf = async (
  asking: Asking,
  server: AuthorizationServerMetadata,
  redirect: string,
  signal: AbortSignal,
): Promise<Grant["client"]> => {
  const { document, name, registered } = asking;
  const auth = (secret: string | undefined, method?: unknown) =>
    !secret
      ? ("none" as const)
      : method === "client_secret_post" ||
          (method === undefined &&
            server.token_endpoint_auth_methods_supported?.includes(
              "client_secret_post",
            ))
        ? ("post" as const)
        : ("basic" as const);
  if (registered)
    return {
      auth: auth(registered.secret),
      id: registered.id,
      secret: registered.secret,
    };
  const own =
    document && server.client_id_metadata_document_supported
      ? await documentThere()
      : null;
  if (own) return { auth: "none", id: own };
  if (!server.registration_endpoint)
    throw new Error(
      `${name} takes only apps registered with it: register one there and add it here with its client ID.`,
    );
  const made = await read(
    await fetch(server.registration_endpoint, {
      body: JSON.stringify({
        client_name: asking.client,
        grant_types: ["authorization_code", "refresh_token"],
        redirect_uris: [redirect],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(answerMs)]),
    }),
    name,
  );
  const secret =
    typeof made.client_secret === "string" ? made.client_secret : undefined;
  return {
    auth: auth(secret, made.token_endpoint_auth_method),
    id: String(made.client_id),
    secret,
  };
};

// What is asked for: what the app said it takes, and to stay signed in.
const scopeOf = (
  asked: string | undefined,
  resource: OAuthProtectedResourceMetadata | undefined,
  server: AuthorizationServerMetadata,
) => {
  const scope = asked ?? resource?.scopes_supported?.join(" ");
  const stay = "offline_access";
  return scope &&
    server.scopes_supported?.includes(stay) &&
    !scope.split(" ").includes(stay)
    ? `${scope} ${stay}`
    : scope;
};

// Begins a sign-in, which waits for the browser until it is ended.
export const beginSignIn = async (asking: Asking): Promise<Begun> => {
  const { name } = asking;
  const stop = new AbortController();
  const signal = asking.signal
    ? AbortSignal.any([asking.signal, stop.signal])
    : stop.signal;
  const listener: Server = createServer();
  // The browser's tab, answered once, when the sign-in ends.
  let tab: ServerResponse | null = null;
  let said: string | null = null;
  const tell = () => {
    if (!tab || said === null) return;
    tab.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    tab.end(said);
    tab = null;
  };
  const end = (signedIn: boolean, text: string) => {
    if (said !== null) return;
    said = page(signedIn ? asking.done.signedIn : asking.done.failed, text);
    tell();
    stop.abort();
    listener.close();
  };
  try {
    const {
      checkResourceAllowed,
      discoverOAuthServerInfo,
      validateAuthorizationResponseIssuer,
    } = await import("@modelcontextprotocol/client");
    const found = await discoverOAuthServerInfo(asking.url, {
      fetchFn: (url, init) =>
        fetch(url, {
          ...init,
          signal: AbortSignal.any([signal, AbortSignal.timeout(answerMs)]),
        }),
      resourceMetadataUrl: asking.metadataUrl,
    });
    const server = found.authorizationServerMetadata;
    if (!server) throw new Error(`${name} doesn't say how to sign in to it.`);
    for (const to of [
      server.authorization_endpoint,
      server.token_endpoint,
      server.registration_endpoint,
      (server as { revocation_endpoint?: string }).revocation_endpoint,
    ])
      if (to) addressOf(to);
    const resource = found.resourceMetadata?.resource;
    // Tokens asked for another app's server would be handed to this one.
    if (
      resource &&
      !checkResourceAllowed({
        configuredResource: resource,
        requestedResource: asking.url,
      })
    )
      throw new Error(`${name} signs in to ${resource}, not ${asking.url}.`);
    await new Promise<void>((done, fail) => {
      listener.once("error", fail);
      listener.listen(0, "127.0.0.1", done);
    });
    const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
    const grant: Grant = {
      client: await clientOf(asking, server, redirect, signal),
      resource,
      revokeUrl: (server as { revocation_endpoint?: string })
        .revocation_endpoint,
      tokenUrl: server.token_endpoint,
    };
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(16));
    const url = new URL(server.authorization_endpoint);
    const scope = scopeOf(asking.scope, found.resourceMetadata, server);
    for (const [key, value] of Object.entries({
      client_id: grant.client.id,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      redirect_uri: redirect,
      response_type: "code",
      state,
      ...(grant.resource ? { resource: grant.resource } : {}),
      ...(scope ? { scope } : {}),
      // Without it some give no key to stay signed in with.
      ...(scope?.split(" ").includes("offline_access")
        ? { prompt: "consent" }
        : {}),
      ...asking.also,
    }))
      url.searchParams.set(key, value);

    const { promise: code, reject, resolve } = Promise.withResolvers<string>();
    // Where the browser came back to; false for what isn't this sign-in's.
    const came = (at: URL) => {
      if (at.pathname !== "/callback" || at.searchParams.get("state") !== state)
        return false;
      const refused = at.searchParams.get("error");
      const given = at.searchParams.get("code");
      try {
        validateAuthorizationResponseIssuer({
          expectedIssuer: server.issuer,
          iss: at.searchParams.get("iss") ?? undefined,
          issParameterSupported:
            server.authorization_response_iss_parameter_supported === true,
        });
        if (given && !refused) resolve(given);
        else
          reject(
            new Error(
              (refused && asking.refused?.(refused)) ||
                (refused === "access_denied"
                  ? "It was turned down in the browser."
                  : `${name} didn't allow it${refused ? ` (${at.searchParams.get("error_description") ?? refused})` : ""}.`),
            ),
          );
      } catch (error) {
        reject(error);
      }
      return true;
    };
    listener.on("request", (request, response) => {
      if (tab || said !== null || !came(new URL(request.url ?? "/", redirect)))
        return void response.writeHead(404).end();
      tab = response;
    });
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
    const late = setTimeout(
      () => reject(new Error("That took too long. Try again.")),
      allowMs,
    );
    const signedIn = code
      .finally(() => clearTimeout(late))
      .then(async (given) => ({
        answer: await askTokens(
          name,
          grant,
          {
            code: given,
            code_verifier: verifier,
            grant_type: "authorization_code",
            redirect_uri: redirect,
          },
          signal,
        ),
        grant,
      }));
    signedIn.catch(() => {});
    return {
      end,
      finish: (address) => {
        const at = URL.parse(address.trim());
        if (!at || !came(at))
          throw new Error(
            "Paste the whole address your browser ended on, which starts with http://127.0.0.1.",
          );
      },
      signedIn,
      url: url.toString(),
    };
  } catch (error) {
    end(false, "");
    throw error;
  }
};
