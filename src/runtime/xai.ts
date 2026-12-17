import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModelV4FilePart } from "@ai-sdk/provider";
import {
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type ModelMessage,
} from "ai";

import { RefreshRefused, type CallableModel } from "./codex";
import { streamed } from "./streamed";

// The user's Grok subscription as a bot's model: xAI's RFC 8628 device-code
// OAuth flow (using xAI's shared public Grok CLI client id; the consent page
// may name Grok Build) and the CLI Responses proxy. Fetch only.

const clientId = "b1a00492-073a-47ea-816f-4c329264a828";
const issuer = "https://auth.x.ai";
const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
const defaultTokenEndpoint = `${issuer}/oauth2/token`;
const scope = "openid profile email offline_access grok-cli:access api:access";
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
export const grokProxy = "https://cli-chat-proxy.grok.com/v1";
const clientVersion = "1.0.45";

const requestMs = 20_000;
const defaultContextWindow = 256_000;
const defaultIntervalSeconds = 5;
export const slowDownStepSeconds = 5;
const defaultExpiresSeconds = 10 * 60;

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
type Effort = (typeof efforts)[number];
const isEffort = (value: unknown): value is Effort =>
  typeof value === "string" && (efforts as readonly string[]).includes(value);

const terminalRefreshErrors = new Set([
  "invalid_grant",
  "invalid_client",
  "access_denied",
  "invalid_request",
]);

const chatBackends = new Set(["responses", "chat", "language"]);

export type GrokTokens = {
  access: string;
  email: string | null;
  expiresAt: number;
  refresh: string;
  tokenEndpoint?: string;
  userId: string | null;
};

export type GrokLogin = {
  deviceCode: string;
  expiresInSeconds: number;
  intervalSeconds: number;
  tokenEndpoint: string;
  userCode: string;
  verificationUri: string;
};

export type GrokModel = {
  contextWindow: number;
  effort: Effort | null;
  id: string;
  isDefault: boolean;
  quickEffort: Effort | null;
};

const signalOf = (signal?: AbortSignal) =>
  signal
    ? AbortSignal.any([AbortSignal.timeout(requestMs), signal])
    : AbortSignal.timeout(requestMs);

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const nonEmpty = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

const positive = (value: unknown): number | null => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
};

const trustedXaiUrl = (raw: unknown, label: string) => {
  const value = nonEmpty(raw);
  if (!value || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error(`Grok returned an invalid ${label}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Grok returned an invalid ${label}.`);
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "x.ai" && !url.hostname.endsWith(".x.ai"))
  )
    throw new Error(`Grok returned an untrusted ${label}.`);
  return value;
};

const parseJson = (text: string) => {
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
};

// Best-effort JWT payload decode; xAI may issue opaque access tokens.
const claims = (token: string | null) => {
  const payload = token?.split(".")[1];
  if (!payload) return {};
  try {
    const padded = payload.replaceAll("-", "+").replaceAll("_", "/");
    return (
      parseJson(
        Buffer.from(
          padded + "=".repeat((4 - (padded.length % 4)) % 4),
          "base64",
        ).toString("utf8"),
      ) ?? {}
    );
  } catch {
    return {};
  }
};

const oauthHeaders = (form = false) => ({
  accept: "application/json",
  "user-agent": "multibots",
  "x-grok-client-surface": "ui",
  "x-grok-client-version": clientVersion,
  ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
});

const failureDetail = (body: Record<string, unknown> | null, text: string) =>
  nonEmpty(body?.error_description) ??
  nonEmpty(body?.error) ??
  text.slice(0, 300);

const readOk = async (response: Response, what: string) => {
  const text = await response.text();
  const body = parseJson(text);
  if (!response.ok)
    throw new Error(
      `Grok ${what} failed: ${response.status} ${failureDetail(body, text)}`,
    );
  if (!body) throw new Error(`Grok answered ${what} without JSON.`);
  return body;
};

const discover = async (signal?: AbortSignal) => {
  const body = await readOk(
    await fetch(discoveryUrl, {
      headers: oauthHeaders(),
      signal: signalOf(signal),
    }),
    "sign-in discovery",
  );
  return {
    deviceEndpoint: trustedXaiUrl(
      body.device_authorization_endpoint,
      "device authorization endpoint",
    ),
    tokenEndpoint: trustedXaiUrl(body.token_endpoint, "token endpoint"),
  };
};

const tokensOf = (
  body: Record<string, unknown>,
  previous: Pick<GrokTokens, "email" | "refresh" | "userId"> | null,
  tokenEndpoint: string,
  requireRefresh: boolean,
): GrokTokens => {
  const access = nonEmpty(body.access_token);
  const refresh = nonEmpty(body.refresh_token) ?? previous?.refresh ?? null;
  if (!access || (requireRefresh && !nonEmpty(body.refresh_token)) || !refresh)
    throw new Error("Grok answered without tokens.");
  const accessClaims = claims(access);
  const idClaims = claims(nonEmpty(body.id_token));
  const expiresIn = positive(body.expires_in);
  const exp = positive(accessClaims.exp);
  const expiresAt = expiresIn
    ? Date.now() + expiresIn * 1_000
    : exp
      ? exp * 1_000
      : null;
  if (!expiresAt) throw new Error("Grok answered without a token expiry.");
  return {
    access,
    email:
      nonEmpty(idClaims.email) ??
      nonEmpty(accessClaims.email) ??
      previous?.email ??
      null,
    expiresAt,
    refresh,
    tokenEndpoint,
    userId:
      nonEmpty(idClaims.sub) ??
      nonEmpty(accessClaims.sub) ??
      previous?.userId ??
      null,
  };
};

// Asks xAI for a device code the user enters at verificationUri.
export const startLogin = async (signal?: AbortSignal): Promise<GrokLogin> => {
  const { deviceEndpoint, tokenEndpoint } = await discover(signal);
  const body = await readOk(
    await fetch(deviceEndpoint, {
      body: new URLSearchParams({ client_id: clientId, scope }),
      headers: oauthHeaders(true),
      method: "POST",
      signal: signalOf(signal),
    }),
    "sign-in",
  );
  const deviceCode = nonEmpty(body.device_code);
  const userCode = nonEmpty(body.user_code);
  if (!deviceCode || !userCode || !/^[A-Za-z0-9-]+$/.test(userCode))
    throw new Error("Grok answered the sign-in oddly.");
  return {
    deviceCode,
    expiresInSeconds: positive(body.expires_in) ?? defaultExpiresSeconds,
    intervalSeconds: Math.max(
      1,
      positive(body.interval) ?? defaultIntervalSeconds,
    ),
    tokenEndpoint,
    userCode,
    verificationUri: trustedXaiUrl(body.verification_uri, "verification URI"),
  };
};

// Polls xAI's token endpoint once for a pending device-code sign-in.
export const pollLogin = async (
  login: Pick<GrokLogin, "deviceCode" | "tokenEndpoint">,
  signal?: AbortSignal,
): Promise<
  | { status: "pending" }
  | { status: "ready"; tokens: GrokTokens }
  | { status: "slow_down" }
> => {
  const response = await fetch(login.tokenEndpoint, {
    body: new URLSearchParams({
      client_id: clientId,
      device_code: login.deviceCode,
      grant_type: deviceGrant,
    }),
    headers: oauthHeaders(true),
    method: "POST",
    signal: signalOf(signal),
  });
  const text = await response.text();
  const body = parseJson(text);
  if (response.ok) {
    if (!body) throw new Error("Grok answered sign-in without JSON.");
    return {
      status: "ready",
      tokens: tokensOf(body, null, login.tokenEndpoint, true),
    };
  }
  const code = nonEmpty(body?.error);
  if (code === "authorization_pending") return { status: "pending" };
  if (code === "slow_down") return { status: "slow_down" };
  if (code === "access_denied" || code === "authorization_denied")
    throw new Error("Grok sign-in was declined.");
  if (code === "expired_token") throw new Error("The Grok code expired.");
  throw new Error(
    `Grok sign-in failed: ${response.status} ${failureDetail(body, text)}`,
  );
};

// Exchanges a refresh token for a new access token. Only terminal OAuth errors
// throw RefreshRefused so transient proxy or Cloudflare failures keep the session.
export const refreshTokens = async (tokens: GrokTokens) => {
  const endpoint = tokens.tokenEndpoint
    ? trustedXaiUrl(tokens.tokenEndpoint, "token endpoint")
    : defaultTokenEndpoint;
  const response = await fetch(endpoint, {
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "refresh_token",
      refresh_token: tokens.refresh,
    }),
    headers: oauthHeaders(true),
    method: "POST",
    signal: signalOf(),
  });
  const text = await response.text();
  const body = parseJson(text);
  if (!response.ok) {
    const code = nonEmpty(body?.error);
    const failure = `Grok refresh failed: ${response.status} ${failureDetail(body, text)}`;
    if (
      (response.status === 400 || response.status === 401) &&
      code &&
      terminalRefreshErrors.has(code)
    )
      throw new RefreshRefused(failure);
    throw new Error(failure);
  }
  if (!body) throw new Error("Grok answered refresh without JSON.");
  return tokensOf(body, tokens, endpoint, false);
};

export const headers = (
  tokens: Pick<GrokTokens, "access" | "email" | "userId">,
) => ({
  authorization: `Bearer ${tokens.access}`,
  "X-XAI-Token-Auth": "xai-grok-cli",
  "x-authenticateresponse": "authenticate-response",
  "x-grok-client-identifier": "multibots",
  "x-grok-client-mode": "headless",
  "x-grok-client-version": clientVersion,
  ...(tokens.userId ? { "x-userid": tokens.userId } : {}),
  ...(tokens.email ? { "x-email": tokens.email } : {}),
});

const parseEfforts = (entry: Record<string, unknown>) => {
  if (
    (entry.supports_reasoning_effort ?? entry.supportsReasoningEffort) !== true
  )
    return { effort: null, quickEffort: null };
  const raw = entry.reasoning_efforts ?? entry.reasoningEfforts;
  const listed: Effort[] = [];
  let chosen: Effort | null = null;
  if (Array.isArray(raw))
    for (const item of raw) {
      const obj = record(item);
      const value = obj ? obj.value : item;
      if (!isEffort(value)) continue;
      if (!listed.includes(value)) listed.push(value);
      if (obj?.default === true && !chosen) chosen = value;
    }
  const scalar = entry.reasoning_effort ?? entry.reasoningEffort;
  if (
    !chosen &&
    isEffort(scalar) &&
    (!listed.length || listed.includes(scalar))
  )
    chosen = scalar;
  if (!chosen)
    chosen = listed.includes("medium")
      ? "medium"
      : listed.includes("high")
        ? "high"
        : (listed[0] ?? null);
  if (!chosen) return { effort: null, quickEffort: null };
  const quickEffort: Effort = listed.length
    ? (listed.find((e) => e === "low") ??
      listed.find((e) => e === "minimal") ??
      listed.find((e) => e === "none") ??
      listed[0]!)
    : "low";
  return { effort: chosen, quickEffort };
};

// The chat models the account offers on the Grok CLI proxy.
export const listModels = async (
  tokens: Pick<GrokTokens, "access" | "email" | "userId">,
  signal?: AbortSignal,
): Promise<GrokModel[]> => {
  const body = await readOk(
    await fetch(`${grokProxy}/models`, {
      headers: { accept: "application/json", ...headers(tokens) },
      signal: signalOf(signal),
    }),
    "models",
  );
  const serverDefault = nonEmpty(body.default);
  const rows = Array.isArray(body.data) ? body.data : [];
  const models: GrokModel[] = [];
  for (const row of rows) {
    const entry = record(row);
    if (!entry) continue;
    const id = nonEmpty(entry.id) ?? nonEmpty(entry.model);
    if (!id) continue;
    const lower = id.toLowerCase();
    if (lower.startsWith("grok-imagine-") || lower.includes("multi-agent"))
      continue;
    const backend = nonEmpty(
      entry.api_backend ?? entry.apiBackend ?? entry.backend,
    )?.toLowerCase();
    if (backend && !chatBackends.has(backend)) continue;
    const windows = entry.context_windows ?? entry.contextWindows;
    const maxWindow = Array.isArray(windows)
      ? Math.max(0, ...windows.map((w) => positive(w) ?? 0))
      : 0;
    const contextWindow =
      positive(entry.context_window ?? entry.contextWindow) ??
      (maxWindow || defaultContextWindow);
    const { effort, quickEffort } = parseEfforts(entry);
    models.push({
      contextWindow,
      effort,
      id,
      isDefault:
        id === serverDefault ||
        entry.default === true ||
        entry.is_default === true,
      quickEffort,
    });
  }
  return models;
};

const grokError = (raw: unknown) => {
  const event = record(raw);
  if (event?.type !== "error" && event?.type !== "response.failed") return null;
  const failure =
    event.type === "error"
      ? record(event.error)
      : record(record(event.response)?.error);
  return new Error(
    `Grok: ${nonEmpty(failure?.message) ?? "the request failed."}`,
  );
};

const reasoningItemId = (meta: unknown) => {
  const openai = record(record(meta)?.openai);
  return nonEmpty(openai?.itemId);
};

const tagGrok = <M extends Record<string, unknown> | undefined>(meta: M) =>
  ({ ...meta, grok: { owned: true } }) as M & { grok: { owned: true } };

// Streamed Responses calls for Grok's proxy: strips provider-executed tools
// and encrypted reasoning from other providers, tags Grok's own reasoning so
// ChatGPT drops it on fallback, and lifts file parts out of tool results into
// a following user message (the proxy takes string outputs).
const grokMiddleware = (
  ownedReasoning: Set<string>,
): LanguageModelMiddleware => {
  const remember = (meta: unknown) => {
    const id = reasoningItemId(meta);
    if (id) ownedReasoning.add(id);
  };
  return {
    transformParams: async ({ params }) => ({
      ...params,
      includeRawChunks: true,
      prompt: params.prompt.flatMap((message): typeof params.prompt => {
        if (message.role === "assistant") {
          const content = message.content.filter((part) => {
            if (part.type === "tool-result") return false;
            if (part.type === "tool-call" && part.providerExecuted)
              return false;
            if (part.type === "reasoning") {
              const id = reasoningItemId(part.providerOptions);
              return Boolean(id && ownedReasoning.has(id));
            }
            return true;
          });
          return content.length ? [{ ...message, content }] : [];
        }
        if (message.role !== "tool") return [message];
        const files: LanguageModelV4FilePart[] = [];
        const content = message.content.map((part) => {
          if (part.type !== "tool-result" || part.output.type !== "content")
            return part;
          const text: string[] = [];
          let hasFile = false;
          for (const piece of part.output.value)
            if (piece.type === "text") text.push(piece.text);
            else if (piece.type === "file") {
              hasFile = true;
              files.push(piece);
            }
          return {
            ...part,
            output: {
              type: "text" as const,
              value: text.join("\n") || (hasFile ? "(see attached media)" : ""),
            },
          };
        });
        return [
          { ...message, content },
          ...(files.length ? [{ content: files, role: "user" as const }] : []),
        ];
      }),
      tools: params.tools?.filter((tool) => tool.type !== "provider"),
    }),
    wrapStream: async ({ doStream }) => {
      const { stream, ...rest } = await doStream();
      return {
        ...rest,
        stream: stream.pipeThrough(
          new TransformStream({
            transform: (part, controller) => {
              if (
                part.type === "reasoning-start" ||
                part.type === "reasoning-delta" ||
                part.type === "reasoning-end" ||
                part.type === "tool-result" ||
                (part.type === "tool-call" && part.providerExecuted)
              ) {
                if (
                  part.type === "reasoning-start" ||
                  part.type === "reasoning-delta" ||
                  part.type === "reasoning-end"
                )
                  remember(part.providerMetadata);
                controller.enqueue({
                  ...part,
                  providerMetadata: tagGrok(part.providerMetadata),
                });
                return;
              }
              if (part.type !== "raw") controller.enqueue(part);
              else {
                const error = grokError(part.rawValue);
                if (error) controller.enqueue({ error, type: "error" });
              }
            },
          }),
        ),
      };
    },
    wrapGenerate: async ({ model, params }) => {
      const answer = await streamed(
        "Grok",
        (abortSignal) => model.doStream({ ...params, abortSignal }),
        params.abortSignal,
        grokError,
      );
      return {
        ...answer,
        content: answer.content.map((part) => {
          if (
            part.type !== "reasoning" &&
            part.type !== "tool-result" &&
            !(part.type === "tool-call" && part.providerExecuted)
          )
            return part;
          if (part.type === "reasoning") remember(part.providerMetadata);
          return {
            ...part,
            providerMetadata: tagGrok(part.providerMetadata),
          };
        }),
      };
    },
  };
};

// Strip only Grok-emitted reasoning and provider-executed tool parts before
// saving to bot context, leaving ChatGPT's own items intact when both ran in
// the same fallback run.
const portable = (messages: ModelMessage[]) =>
  messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "assistant" || typeof message.content === "string")
      return [message];
    const content = message.content.filter(
      (part) =>
        !(
          (part.type === "reasoning" ||
            part.type === "tool-result" ||
            (part.type === "tool-call" && part.providerExecuted)) &&
          part.providerOptions?.grok
        ),
    );
    return content.length ? [{ ...message, content }] : [];
  });

const reasoningOptions = (effort: Effort | null, cacheKey: string) => ({
  openai: {
    forceReasoning: effort !== null,
    include: ["reasoning.encrypted_content"],
    promptCacheKey: cacheKey,
    store: false,
    systemMessageMode: "system",
    ...(effort ? { reasoningEffort: effort, reasoningSummary: "auto" } : {}),
  },
});

// A model of the Grok account's, for a bot: one prompt cache per bot.
export const grokModel = (
  getTokens: () => Promise<Pick<GrokTokens, "access" | "email" | "userId">>,
  model: GrokModel,
  cacheKey: string,
): CallableModel => {
  const ownedReasoning = new Set<string>();
  return {
    about: "the user's Grok subscription",
    contextWindow: model.contextWindow,
    keep: portable,
    model: wrapLanguageModel({
      middleware: grokMiddleware(ownedReasoning),
      model: createOpenAI({
        apiKey: "oauth",
        baseURL: grokProxy,
        fetch: (async (input, init) => {
          init?.signal?.throwIfAborted();
          const current = await getTokens();
          const merged = new Headers(
            init?.headers ??
              (input instanceof Request ? input.headers : undefined),
          );
          merged.delete("x-userid");
          merged.delete("x-email");
          for (const [name, value] of Object.entries(headers(current)))
            merged.set(name, value);
          return globalThis.fetch(input, { ...init, headers: merged });
        }) as typeof globalThis.fetch,
        headers: {
          "x-grok-conv-id": cacheKey,
          "x-grok-model-override": model.id,
          "x-grok-session-id": cacheKey,
        },
      }).responses(model.id),
    }),
    providerOptions: reasoningOptions(model.effort, cacheKey),
    quick: reasoningOptions(model.quickEffort, `${cacheKey} quick`),
    tools: {},
  };
};
