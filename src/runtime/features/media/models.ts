import type { FeatureHost } from "../../features";
import { Refused, request } from "../../ownServer";

// The models that make images and videos, and how each is asked: ChatGPT's
// backend as Codex asks it, OpenAI's own API, which is the same, xAI's, and
// any other server as vLLM-Omni serves them, after OpenAI's.

export type Maker = ReturnType<FeatureHost["makers"]>[number];

export const nameOf = (maker: Maker) =>
  maker === "chatgpt" ? "ChatGPT" : maker.model;

export const dialectOf = (maker: Maker) => {
  if (maker === "chatgpt") return "openai";
  const { hostname } = new URL(maker.baseUrl);
  return hostname === "api.openai.com"
    ? "openai"
    : /(^|\.)api\.x\.ai$/.test(hostname)
      ? "xai"
      : "open";
};

// A model's content rules turned down what was asked of it.
export class Blocked extends Error {}

// Why a model made nothing, for the bot to tell the user.
export const because = (maker: Maker, status: number, body: string) => {
  let said = body.slice(0, 300);
  try {
    const { detail, error } = JSON.parse(body) as {
      detail?: unknown;
      error?: string | { message?: string };
    };
    const message = typeof error === "string" ? error : error?.message;
    said = message ?? (typeof detail === "string" ? detail : said);
  } catch {
    // No JSON: as it came.
  }
  const name = nameOf(maker);
  if (/moderation|content.?policy|content.?filter|safety/i.test(body))
    return new Blocked(
      `${name}'s content rules turned this down: ${said}\nTell the user, and suggest they describe what they want in their own words.`,
    );
  return new Error(
    status === 429 || status === 503
      ? `${name} is busy, or its limit is used up: ${said}\nTell the user, who can try again later.`
      : `${name} couldn't make it (${status}): ${said}`,
  );
};

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
  method: "POST",
});

// Asks a model's server: a form as it is, anything else as JSON, or with no
// body what is there.
export const ask = async (
  host: FeatureHost,
  maker: Maker,
  path: string,
  body: FormData | object | null,
  signal: AbortSignal,
  timeout: number,
) => {
  const init: RequestInit =
    body instanceof FormData
      ? { body, method: "POST" }
      : body
        ? json(body)
        : {};
  if (maker !== "chatgpt")
    return request(maker, path, init, timeout, signal).catch(
      (error: unknown) => {
        // A key turned down is said as such.
        if (error instanceof Refused && ![401, 403].includes(error.status))
          throw because(maker, error.status, error.body);
        throw error;
      },
    );
  const response = await host.chatgpt(path, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
  if (!response.ok)
    throw because(maker, response.status, await response.text());
  return response;
};
