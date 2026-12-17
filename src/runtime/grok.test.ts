import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { openai } from "@ai-sdk/openai";
import { generateText, tool } from "ai";
import { mock as bunMock } from "bun:test";
import { z } from "zod";

let failWrite = false;
let failRemove = false;
let onWrite: (() => Promise<void>) | null = null;
// Keep sealed credential files as plain JSON so tests never touch the OS keyring.
bunMock.module("./seal", () => ({
  appSealed: async () => [],
  readSealed: async <T>(file: string) =>
    readFile(file, "utf8").then(
      (text) => JSON.parse(text) as T,
      () => null,
    ),
  removeSealed: async (file: string) => {
    if (failRemove) throw new Error("permission denied");
    await rm(file, { force: true });
  },
  sealedFiles: async () => [],
  unseal: async <T>(saved: Buffer) => JSON.parse(saved.toString("utf8")) as T,
  writeSealed: async (file: string, value: unknown) => {
    if (failWrite) throw new Error("keychain locked");
    await writeFile(file, JSON.stringify(value));
    if (onWrite) await onWrite();
  },
}));

const { Chatgpt } = await import("./chatgpt");
const { Grok } = await import("./grok");
const { OwnModels } = await import("./ownModels");
const { chatgptModel, RefreshRefused } = await import("./codex");
const { fallback } = await import("./fallback");
const { grokModel, pollLogin, refreshTokens, startLogin } =
  await import("./xai");

const dirs: string[] = [];
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "multibots-grok-"));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  failWrite = false;
  failRemove = false;
  onWrite = null;
  mock.restoreAll();
  while (dirs.length) await rm(dirs.pop()!, { force: true, recursive: true });
});

const jwt = (payload: Record<string, unknown>) =>
  `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

const jsonResponse = (body: unknown, status = 200, extra?: HeadersInit) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...extra },
    status,
  });

const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

test("Chatgpt prefers gpt-6.3-astra when the account lists it", async () => {
  const dir = await tempDir();
  const file = join(dir, "chatgpt.json");
  await writeFile(
    file,
    JSON.stringify({
      access: "tok",
      accountId: "acct-1",
      email: "a@example.com",
      expiresAt: Date.now() + 60 * 60_000,
      refresh: "ref",
    }),
  );
  mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      models: [
        {
          context_window: 200_000,
          default_reasoning_level: "medium",
          priority: 1,
          slug: "gpt-6.1-terra",
          visibility: "list",
        },
        {
          context_window: 400_000,
          default_reasoning_level: "high",
          priority: 2,
          slug: "gpt-6.3-astra",
          visibility: "list",
        },
      ],
    }),
  );

  const chatgpt = new Chatgpt(file, () => {});
  await chatgpt.load();
  const chosen = await chatgpt.model("bot-1");
  assert.equal(chosen.model.modelId, "gpt-6.3-astra");
  assert.equal(chosen.contextWindow, 400_000);
});

test("Grok signs in via device code, picks the newest frontier model, and streams with proxy headers", async () => {
  const dir = await tempDir();
  const file = join(dir, "grok.json");
  let polls = 0;
  let capturedBody: Record<string, unknown> | null = null;
  let capturedHeaders: Headers | null = null;
  const states: string[] = [];

  mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "https://auth.x.ai/.well-known/openid-configuration")
        return jsonResponse({
          device_authorization_endpoint: "https://auth.x.ai/oauth2/device/code",
          token_endpoint: "https://auth.x.ai/oauth2/token",
        });
      if (url === "https://auth.x.ai/oauth2/device/code")
        return jsonResponse({
          device_code: "dev-1",
          expires_in: 300,
          interval: 0.01,
          user_code: "ABCD-1234",
          verification_uri: "https://accounts.x.ai/oauth2/device",
        });
      if (url === "https://auth.x.ai/oauth2/token") {
        polls += 1;
        if (polls === 1)
          return jsonResponse({ error: "authorization_pending" }, 400);
        return jsonResponse({
          access_token: "opaque-access-token",
          expires_in: 3600,
          id_token: jwt({ email: "user@x.ai", sub: "u-42" }),
          refresh_token: "ref-1",
        });
      }
      if (url === "https://cli-chat-proxy.grok.com/v1/models") {
        const h = new Headers(init?.headers);
        assert.equal(h.get("authorization"), "Bearer opaque-access-token");
        assert.equal(h.get("x-xai-token-auth"), "xai-grok-cli");
        assert.equal(h.get("x-userid"), "u-42");
        return jsonResponse({
          data: [
            { api_backend: "responses", id: "grok-composer-2.5-fast" },
            { api_backend: "responses", id: "grok-4.20-0309" },
            { api_backend: "responses", id: "grok-4.7-0115" },
            { api_backend: "responses", id: "grok-4.7-latest" },
            { api_backend: "image", id: "grok-imagine-image" },
            {
              api_backend: "responses",
              context_window: 500_000,
              id: "grok-4.7",
              reasoning_efforts: [
                { value: "low" },
                { default: true, value: "high" },
              ],
              supports_reasoning_effort: true,
            },
            { api_backend: "responses", id: "grok-4.5" },
          ],
        });
      }
      if (url === "https://cli-chat-proxy.grok.com/v1/responses") {
        capturedHeaders = new Headers(init?.headers);
        capturedBody = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        return sse([
          {
            response: {
              created_at: 1_700_000_000,
              id: "resp_1",
              model: "grok-4.7",
              status: "in_progress",
            },
            type: "response.created",
          },
          {
            item: {
              content: [],
              id: "msg_1",
              role: "assistant",
              status: "in_progress",
              type: "message",
            },
            output_index: 0,
            type: "response.output_item.added",
          },
          {
            content_index: 0,
            delta: "Hello from Grok",
            item_id: "msg_1",
            output_index: 0,
            type: "response.output_text.delta",
          },
          {
            response: {
              created_at: 1_700_000_000,
              id: "resp_1",
              incomplete_details: null,
              model: "grok-4.7",
              output: [],
              status: "completed",
              usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
            },
            type: "response.completed",
          },
        ]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );

  const grok = new Grok(file, () => {
    const s = grok.state();
    if (s.pending) states.push(`pending:${s.pending.code}`);
    else if (s.signedIn) states.push(`signedIn:${s.email}`);
  });
  await grok.signIn();
  assert.deepEqual(states, ["pending:ABCD-1234", "signedIn:user@x.ai"]);
  assert.equal(polls, 2);

  const chosen = await grok.model("bot-9");
  assert.equal(chosen.model.modelId, "grok-4.7");
  assert.equal(chosen.contextWindow, 500_000);

  const reply = await generateText({
    messages: [
      {
        content: [
          {
            providerOptions: { openai: { itemId: "rs_foreign" } },
            text: "from chatgpt",
            type: "reasoning",
          },
          { text: "earlier", type: "text" },
          {
            input: {},
            toolCallId: "call_1",
            toolName: "ping",
            type: "tool-call",
          },
        ],
        role: "assistant",
      },
      {
        content: [
          {
            output: {
              type: "content",
              value: [
                {
                  data: { data: "iVBORw0KGgo=", type: "data" },
                  mediaType: "image/png",
                  type: "file",
                },
              ],
            },
            toolCallId: "call_1",
            toolName: "ping",
            type: "tool-result",
          },
          {
            output: { type: "content", value: [] },
            toolCallId: "call_2",
            toolName: "ping",
            type: "tool-result",
          },
        ],
        role: "tool",
      },
      { content: "hi", role: "user" },
    ],
    model: chosen.model,
    providerOptions: chosen.providerOptions,
    system: "You are helpful.",
    tools: {
      ping: tool({
        description: "ping",
        execute: async () => "pong",
        inputSchema: z.object({}),
      }),
      web_search: openai.tools.webSearch({}),
    },
  });

  assert.equal(reply.text, "Hello from Grok");
  assert.equal(capturedHeaders!.get("x-grok-model-override"), "grok-4.7");
  assert.equal(capturedHeaders!.get("x-grok-conv-id"), "bot-9");
  assert.equal(capturedHeaders!.get("x-xai-token-auth"), "xai-grok-cli");
  assert.equal(capturedBody!.store, false);
  assert.deepEqual(capturedBody!.reasoning, {
    effort: "high",
    summary: "auto",
  });
  assert.equal(capturedBody!.prompt_cache_key, "bot-9");
  const tools = capturedBody!.tools as { type: string; name?: string }[];
  assert.deepEqual(
    tools.map((t) => t.name ?? t.type),
    ["ping"],
  );
  const input = capturedBody!.input as Record<string, unknown>[];
  const serializedInput = JSON.stringify(input);
  assert.ok(!serializedInput.includes("rs_foreign"));
  assert.ok(serializedInput.includes('"role":"system"'));
  const callOutputs = input.filter(
    (item) => item.type === "function_call_output",
  );
  assert.equal(callOutputs[0]?.output, "(see attached media)");
  assert.equal(callOutputs[1]?.output, "");
  assert.ok(serializedInput.includes("data:image/png;base64,iVBORw0KGgo="));
});

test("Grok rejects untrusted OAuth discovery URLs and keeps sessions on transient refresh errors", async () => {
  mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      device_authorization_endpoint: "https://evil.example/device",
      token_endpoint: "https://auth.x.ai/oauth2/token",
    }),
  );
  await assert.rejects(() => startLogin(), /untrusted/i);

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () =>
    jsonResponse({ error: "slow_down" }, 400),
  );
  assert.deepEqual(
    await pollLogin({
      deviceCode: "d",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
    }),
    { status: "slow_down" },
  );

  mock.restoreAll();
  const baseTokens = {
    access: "old",
    email: "keep@x.ai",
    expiresAt: Date.now() - 1_000,
    refresh: "ref-1",
    tokenEndpoint: "https://auth.x.ai/oauth2/token",
    userId: "u-1",
  };

  // Cloudflare 403 challenge must not sign the user out.
  mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("<html>challenge</html>", {
        headers: { "cf-mitigated": "challenge", "content-type": "text/html" },
        status: 403,
      }),
  );
  await assert.rejects(
    () => refreshTokens(baseTokens),
    (error: unknown) => !(error instanceof RefreshRefused),
  );

  // Terminal invalid_grant throws RefreshRefused and signs Grok out.
  mock.restoreAll();
  const dir = await tempDir();
  const file = join(dir, "grok.json");
  await writeFile(file, JSON.stringify(baseTokens));
  mock.method(globalThis, "fetch", async () =>
    jsonResponse({ error: "invalid_grant" }, 400),
  );
  const grok = new Grok(file, () => {});
  await grok.load();
  await assert.rejects(() => grok.model("bot-1"), /signed this computer out/i);
  assert.equal(grok.state().signedIn, false);
});

test("OwnModels appends grok when loading an existing list without it", async () => {
  const dir = await tempDir();
  const file = join(dir, "own-models.json");
  await writeFile(
    file,
    JSON.stringify({
      models: {
        bots: [
          "chatgpt",
          {
            baseUrl: "http://localhost:8000/v1",
            contextWindow: 32_768,
            id: "local-1",
            key: null,
            kind: "bots",
            model: "qwen",
            window: null,
          },
        ],
        images: ["chatgpt"],
        videos: [],
        voice: ["chatgpt"],
      },
    }),
  );
  const own = new OwnModels(file, () => {});
  await own.load();
  assert.deepEqual(
    own.bots().map((e) => (typeof e === "string" ? e : e.id)),
    ["chatgpt", "local-1", "grok"],
  );
  await own.order("bots", ["grok", "local-1", "chatgpt"]);
  assert.deepEqual(
    own.bots().map((e) => (typeof e === "string" ? e : e.id)),
    ["grok", "local-1", "chatgpt"],
  );
});

test("Grok does not cache empty model lists and stays signed out when sealing fails", async () => {
  const dir = await tempDir();
  const file = join(dir, "grok.json");
  await writeFile(
    file,
    JSON.stringify({
      access: "tok",
      email: "u@x.ai",
      expiresAt: Date.now() + 60 * 60_000,
      refresh: "ref",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
      userId: "u-1",
    }),
  );
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return jsonResponse({
      data: calls === 1 ? [] : [{ api_backend: "responses", id: "grok-4.7" }],
    });
  });
  const grok = new Grok(file, () => {});
  await grok.load();
  await assert.rejects(() => grok.model("bot-1"), /offers no models/i);
  const chosen = await grok.model("bot-1");
  assert.equal(chosen.model.modelId, "grok-4.7");
  assert.equal(calls, 2);

  mock.restoreAll();
  failWrite = true;
  const file2 = join(dir, "grok2.json");
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.endsWith("openid-configuration"))
      return jsonResponse({
        device_authorization_endpoint: "https://auth.x.ai/oauth2/device/code",
        token_endpoint: "https://auth.x.ai/oauth2/token",
      });
    if (url.endsWith("/device/code"))
      return jsonResponse({
        device_code: "d",
        expires_in: 60,
        interval: 0.01,
        user_code: "CODE-1",
        verification_uri: "https://accounts.x.ai/oauth2/device",
      });
    return jsonResponse({
      access_token: "a",
      expires_in: 3600,
      id_token: jwt({ email: "u@x.ai", sub: "u-1" }),
      refresh_token: "r",
    });
  });
  const grok2 = new Grok(file2, () => {});
  await assert.rejects(() => grok2.signIn(), /keychain locked/);
  assert.equal(grok2.state().signedIn, false);
});

test("Grok reasoning is tagged and stripped when falling back to ChatGPT", async () => {
  let chatgptCalls = 0;
  let chatgptBody: Record<string, unknown> | null = null;
  mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.startsWith("https://chatgpt.com/")) {
        chatgptCalls += 1;
        if (chatgptCalls === 1) return new Response("busy", { status: 429 });
        chatgptBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sse([
          {
            response: {
              created_at: 1_700_000_000,
              id: "resp_c",
              model: "gpt-6.3-astra",
              status: "in_progress",
            },
            type: "response.created",
          },
          {
            item: {
              content: [],
              id: "msg_c",
              role: "assistant",
              status: "in_progress",
              type: "message",
            },
            output_index: 0,
            type: "response.output_item.added",
          },
          {
            content_index: 0,
            delta: "from chatgpt",
            item_id: "msg_c",
            output_index: 0,
            type: "response.output_text.delta",
          },
          {
            response: {
              created_at: 1_700_000_000,
              id: "resp_c",
              incomplete_details: null,
              model: "gpt-6.3-astra",
              output: [],
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
            },
            type: "response.completed",
          },
        ]);
      }
      return sse([
        {
          response: {
            created_at: 1_700_000_000,
            id: "resp_g",
            model: "grok-4.7",
            status: "in_progress",
          },
          type: "response.created",
        },
        {
          item: {
            encrypted_content: "grok_enc_blob",
            id: "rs_grok",
            summary: [],
            type: "reasoning",
          },
          output_index: 0,
          type: "response.output_item.added",
        },
        {
          delta: "thinking",
          item_id: "rs_grok",
          output_index: 0,
          summary_index: 0,
          type: "response.reasoning_summary_text.delta",
        },
        {
          item: {
            encrypted_content: "grok_enc_blob",
            id: "rs_grok",
            summary: [{ text: "thinking", type: "summary_text" }],
            type: "reasoning",
          },
          output_index: 0,
          type: "response.output_item.done",
        },
        {
          item: {
            content: [],
            id: "msg_g",
            role: "assistant",
            status: "in_progress",
            type: "message",
          },
          output_index: 1,
          type: "response.output_item.added",
        },
        {
          content_index: 0,
          delta: "from grok",
          item_id: "msg_g",
          output_index: 1,
          type: "response.output_text.delta",
        },
        {
          response: {
            created_at: 1_700_000_000,
            id: "resp_g",
            incomplete_details: null,
            model: "grok-4.7",
            output: [],
            status: "completed",
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
          },
          type: "response.completed",
        },
      ]);
    },
  );

  const combined = await fallback(
    [
      {
        model: () =>
          chatgptModel(
            async () => ({ access: "c", accountId: "a" }),
            {
              compactAt: null,
              contextWindow: 400_000,
              effort: "medium",
              id: "gpt-6.3-astra",
            },
            "bot-1",
          ),
        name: "ChatGPT",
      },
      {
        model: () =>
          grokModel(
            async () => ({ access: "g", email: "u@x.ai", userId: "u" }),
            {
              contextWindow: 500_000,
              effort: "high",
              id: "grok-4.7",
              isDefault: true,
              quickEffort: "low",
            },
            "bot-1",
          ),
        name: "Grok",
      },
    ],
    new AbortController().signal,
    () => 1,
  );

  const first = await generateText({
    maxRetries: 0,
    model: combined.model,
    prompt: "hi",
  });
  assert.equal(first.text, "from grok");
  const kept = combined.keep!([
    {
      content: [
        {
          providerOptions: { openai: { itemId: "rs_chatgpt" } },
          text: "chatgpt thinking",
          type: "reasoning",
        },
        {
          input: { query: "news" },
          providerExecuted: true,
          toolCallId: "ws_1",
          toolName: "web_search",
          type: "tool-call",
        },
      ],
      role: "assistant",
    },
    ...first.response.messages,
  ]);
  const keptJson = JSON.stringify(kept);
  assert.ok(!keptJson.includes("grok_enc_blob"));
  assert.ok(keptJson.includes("rs_chatgpt"));
  assert.ok(keptJson.includes("ws_1"));

  // Even unstripped in-memory messages must not send Grok's reasoning to ChatGPT.
  const second = await generateText({
    maxRetries: 0,
    messages: [
      { content: "hi", role: "user" },
      ...first.response.messages,
      { content: "next", role: "user" },
    ],
    model: combined.model,
  });
  assert.equal(second.text, "from chatgpt");
  assert.ok(!JSON.stringify(chatgptBody!.input).includes("grok_enc_blob"));
  assert.ok(!JSON.stringify(chatgptBody!.input).includes("rs_grok"));
});

test("Grok preserves state on failed signOut and reverts disk on superseded signIn", async () => {
  const dir = await tempDir();
  const file = join(dir, "grok.json");
  await writeFile(
    file,
    JSON.stringify({
      access: "tok",
      email: "u@x.ai",
      expiresAt: Date.now() + 60 * 60_000,
      refresh: "ref",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
      userId: "u-1",
    }),
  );
  let changes = 0;
  const grok = new Grok(file, () => {
    changes += 1;
  });
  await grok.load();
  failRemove = true;
  await assert.rejects(() => grok.signOut(), /permission denied/);
  assert.equal(grok.state().signedIn, true);
  assert.equal(changes, 1);

  failRemove = false;
  const file2 = join(dir, "grok2.json");
  let releaseWrite!: () => void;
  let startedWrite!: () => void;
  const writeStarted = new Promise<void>((r) => (startedWrite = r));
  let firstWrite = true;
  onWrite = async () => {
    if (!firstWrite) return;
    firstWrite = false;
    startedWrite();
    await new Promise<void>((r) => (releaseWrite = r));
  };
  let discoveries = 0;
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.endsWith("openid-configuration")) {
      discoveries += 1;
      if (discoveries === 2) return new Response("down", { status: 503 });
      return jsonResponse({
        device_authorization_endpoint: "https://auth.x.ai/oauth2/device/code",
        token_endpoint: "https://auth.x.ai/oauth2/token",
      });
    }
    if (url.endsWith("/device/code"))
      return jsonResponse({
        device_code: "d",
        expires_in: 60,
        interval: 0.01,
        user_code: "CODE-1",
        verification_uri: "https://accounts.x.ai/oauth2/device",
      });
    return jsonResponse({
      access_token: "stale-access",
      expires_in: 3600,
      id_token: jwt({ email: "u@x.ai", sub: "u-1" }),
      refresh_token: "stale-ref",
    });
  });

  const grok2 = new Grok(file2, () => {});
  const attempt1 = grok2.signIn();
  await writeStarted;
  const attempt2 = grok2.signIn().catch((error: unknown) => error);
  releaseWrite();
  await attempt1;
  assert.match(String(await attempt2), /503/);
  assert.equal(grok2.state().signedIn, false);
  await assert.rejects(() => readFile(file2));

  // Cancelled signIn suppresses a late writeSealed rejection.
  mock.restoreAll();
  const file3 = join(dir, "grok3.json");
  let rejectWrite!: (error: Error) => void;
  let started3!: () => void;
  const write3 = new Promise<void>((r) => (started3 = r));
  onWrite = () => {
    started3();
    return new Promise<void>((_, reject) => (rejectWrite = reject));
  };
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.endsWith("openid-configuration"))
      return jsonResponse({
        device_authorization_endpoint: "https://auth.x.ai/oauth2/device/code",
        token_endpoint: "https://auth.x.ai/oauth2/token",
      });
    if (url.endsWith("/device/code"))
      return jsonResponse({
        device_code: "d",
        expires_in: 60,
        interval: 0.01,
        user_code: "CODE-3",
        verification_uri: "https://accounts.x.ai/oauth2/device",
      });
    return jsonResponse({
      access_token: "a3",
      expires_in: 3600,
      id_token: jwt({ email: "u@x.ai", sub: "u-3" }),
      refresh_token: "r3",
    });
  });
  const grok3 = new Grok(file3, () => {});
  const pending3 = grok3.signIn();
  await write3;
  const cancelling = grok3.signOut();
  rejectWrite(new Error("keychain locked"));
  await pending3;
  await cancelling;
  assert.equal(grok3.state().signedIn, false);

  // Failed signOut during a refresh write keeps the rotated token instead of
  // rolling back to the stale one.
  mock.restoreAll();
  onWrite = null;
  const file4 = join(dir, "grok4.json");
  await writeFile(
    file4,
    JSON.stringify({
      access: "t1",
      email: "u@x.ai",
      expiresAt: Date.now() - 1_000,
      refresh: "r1",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
      userId: "u-4",
    }),
  );
  const grok4 = new Grok(file4, () => {});
  await grok4.load();
  let release4!: () => void;
  let started4!: () => void;
  const write4 = new Promise<void>((r) => (started4 = r));
  onWrite = () => {
    started4();
    return new Promise<void>((r) => (release4 = r));
  };
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.endsWith("/oauth2/token"))
      return jsonResponse({
        access_token: "t2",
        expires_in: 3600,
        refresh_token: "r2",
      });
    return jsonResponse({
      data: [{ api_backend: "responses", id: "grok-4.7" }],
    });
  });
  failRemove = true;
  const loading = grok4.model("bot-4");
  await write4;
  const failingSignOut = grok4.signOut().catch((error: unknown) => error);
  release4();
  await loading;
  assert.match(String(await failingSignOut), /permission denied/);
  const saved4 = JSON.parse(await readFile(file4, "utf8")) as {
    access: string;
    refresh: string;
  };
  assert.equal(saved4.access, "t2");
  assert.equal(saved4.refresh, "r2");
});

test("follow-up runtime concurrency, per-request refresh, cancel, and fallback", async () => {
  const dir = await tempDir();

  // 1. Chatgpt doesn't cache empty model lists and preserves state on failed signOut.
  const chatFile = join(dir, "chatgpt.json");
  await writeFile(
    chatFile,
    JSON.stringify({
      access: "c1",
      accountId: "acct-1",
      email: "a@example.com",
      expiresAt: Date.now() + 60 * 60_000,
      refresh: "cr1",
    }),
  );
  let emptyOnce = true;
  mock.method(globalThis, "fetch", async () => {
    if (emptyOnce) {
      emptyOnce = false;
      return jsonResponse({ models: [] });
    }
    return jsonResponse({
      models: [
        {
          context_window: 400_000,
          default_reasoning_level: "medium",
          priority: 1,
          slug: "gpt-6.3-astra",
          visibility: "list",
        },
      ],
    });
  });
  const chatgpt = new Chatgpt(chatFile, () => {});
  await chatgpt.load();
  await assert.rejects(() => chatgpt.model("b"), /offers no models/);
  await chatgpt.model("b");
  failRemove = true;
  await assert.rejects(() => chatgpt.signOut(), /permission denied/);
  assert.equal(chatgpt.state().signedIn, true);
  failRemove = false;

  // 2. Chatgpt.cancel() aborts an in-flight signIn without clearing saved tokens.
  mock.restoreAll();
  const signals: (AbortSignal | null | undefined)[] = [];
  let startedLogin!: () => void;
  const loginStarted = new Promise<void>((r) => (startedLogin = r));
  mock.method(
    globalThis,
    "fetch",
    async (_input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal);
      startedLogin();
      return await new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      });
    },
  );
  const signingIn = chatgpt.signIn();
  await loginStarted;
  chatgpt.cancel();
  await signingIn;
  assert.equal(Boolean(signals[0]?.aborted), true);
  assert.equal(chatgpt.state().signedIn, true);

  // 3. Grok.model() resolves a fresh token on each request rather than snapshotting once.
  mock.restoreAll();
  const grokFile = join(dir, "grok.json");
  await writeFile(
    grokFile,
    JSON.stringify({
      access: "g1",
      email: "u@x.ai",
      expiresAt: Date.now() + 60 * 60_000,
      refresh: "gr1",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
      userId: "u-1",
    }),
  );
  const grok = new Grok(grokFile, () => {});
  await grok.load();
  const seenAuth: string[] = [];
  let tokenCount = 0;
  mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith("/models"))
        return jsonResponse({
          data: [{ api_backend: "responses", id: "grok-4.7" }],
        });
      if (url.endsWith("/oauth2/token")) {
        tokenCount += 1;
        return jsonResponse({
          access_token: `g${tokenCount + 1}`,
          expires_in: 3600,
          refresh_token: `gr${tokenCount + 1}`,
        });
      }
      seenAuth.push(new Headers(init?.headers).get("authorization") ?? "");
      return sse([
        {
          response: {
            created_at: 1_700_000_000,
            id: `r${seenAuth.length}`,
            model: "grok-4.7",
          },
          type: "response.created",
        },
        {
          delta: "ok",
          item_id: "m1",
          type: "response.output_text.delta",
        },
        {
          response: {
            created_at: 1_700_000_000,
            id: `r${seenAuth.length}`,
            incomplete_details: null,
            status: "completed",
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
          type: "response.completed",
        },
      ]);
    },
  );
  const callable = await grok.model("bot-refresh");
  await generateText({ model: callable.model, prompt: "first" });
  // Expire the in-memory token before the second request on the same model.
  (grok as unknown as { tokens: { expiresAt: number } }).tokens.expiresAt =
    Date.now() - 1_000;
  await generateText({ model: callable.model, prompt: "second" });
  assert.deepEqual(seenAuth, ["Bearer g1", "Bearer g2"]);

  // 4. OwnModels keeps prior lists when writeSealed fails.
  mock.restoreAll();
  const ownFile = join(dir, "own.json");
  const own = new OwnModels(ownFile, () => {});
  failWrite = true;
  await assert.rejects(
    () => own.order("bots", ["grok", "chatgpt"]),
    /keychain locked/,
  );
  assert.deepEqual(own.state().bots, ["chatgpt", "grok"]);
  failWrite = false;

  // 5. fallback reports every setup failure when multiple models fail to initialize.
  await assert.rejects(
    () =>
      fallback(
        [
          {
            model: () => Promise.reject(new Error("chatgpt down")),
            name: "ChatGPT",
          },
          { model: () => Promise.reject(new Error("grok down")), name: "Grok" },
        ],
        new AbortController().signal,
        () => 1,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /ChatGPT: chatgpt down/);
      assert.match(error.message, /Grok: grok down/);
      return true;
    },
  );
});
