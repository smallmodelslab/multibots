import {
  createAnthropic,
  type AnthropicLanguageModelOptions,
} from "@ai-sdk/anthropic";
import {
  APICallError,
  wrapLanguageModel,
  type AssistantModelMessage,
  type JSONValue,
  type LanguageModelMiddleware,
  type ModelMessage,
} from "ai";

import type { CallableModel } from "./codex";
import { streamed } from "./streamed";

// Claude as a bot's model, on the user's own Anthropic API key: what bots run
// on in Multibots Cloud. Fetch only.

const modelId = "claude-opus-5-5";
const name = "Claude";

// Whether Anthropic takes a key for the bots' model, and why not.
export const checkKey = async (key: string, baseUrl: string) => {
  const answer = await fetch(`${baseUrl}/models/${modelId}`, {
    headers: { "anthropic-version": "2023-06-01", "x-api-key": key },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!answer) throw new Error("Anthropic can't be reached. Try again.");
  if (answer.ok) return;
  throw new Error(
    answer.status === 401 || answer.status === 403
      ? "Anthropic doesn't take that API key."
      : answer.status === 404
        ? "That API key can't use Claude Opus 5.5."
        : `Anthropic answered ${answer.status}. Try again.`,
  );
};

// What a search found, as it is kept: the pages without their text, which
// only its provider reads. Without the note, Claude takes what it said of them
// for made up.
const found = (value: JSONValue) => ({
  found: Array.isArray(value)
    ? value.map((page) => {
        const { title, url } = Object(page) as { title?: string; url?: string };
        return { title: title ?? null, url: url ?? null };
      })
    : value,
  note: "You read this in full when you answered. Its text isn't kept between runs.",
});

// The messages with each call that `theirs` names, of those a provider ran
// itself, as one answered here, which any model reads.
const asCalls = (
  messages: ModelMessage[],
  theirs: (callId: string) => boolean,
) => {
  const inputs = new Map<string, unknown>();
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "assistant" || typeof message.content === "string")
      return [message];
    const kept: ModelMessage[] = [];
    let said: typeof message.content = [];
    const flush = () => {
      if (said.length) kept.push({ ...message, content: said });
      said = [];
    };
    for (const part of message.content) {
      if (
        part.type === "tool-call" &&
        part.providerExecuted &&
        theirs(part.toolCallId)
      )
        inputs.set(part.toolCallId, part.input);
      else if (part.type === "tool-result" && theirs(part.toolCallId)) {
        const { output, toolCallId: id, toolName } = part;
        const toolCallId = id.replace("srvtoolu_", "toolu_");
        said.push({
          input: inputs.get(id) ?? {},
          toolCallId,
          toolName,
          type: "tool-call",
        });
        flush();
        kept.push({
          content: [
            {
              output:
                output.type === "json"
                  ? { type: "json", value: found(output.value) }
                  : output,
              toolCallId,
              toolName,
              type: "tool-result",
            },
          ],
          role: "tool",
        });
      } else said.push(part);
    }
    flush();
    return kept;
  });
};

// Each assistant's message with the parts `keep` keeps of it.
const only = (
  messages: ModelMessage[],
  keep: (
    part: Exclude<AssistantModelMessage["content"], string>[number],
  ) => boolean,
) =>
  messages.map((message): ModelMessage =>
    message.role === "assistant" && typeof message.content !== "string"
      ? { ...message, content: message.content.filter(keep) }
      : message,
  );

// What Claude reads of a conversation: not another model's reasoning, and
// what its provider's own tools did as calls answered here.
const readable = (messages: ModelMessage[]) =>
  asCalls(
    only(
      messages,
      (part) =>
        part.type !== "reasoning" || Boolean(part.providerOptions?.anthropic),
    ),
    (id) => !id.startsWith("srvtoolu_"),
  );

// What is kept of Claude's messages, for any model to read. Its thinking
// serves the run it belongs to.
const portable = (messages: ModelMessage[]) =>
  asCalls(
    only(messages, (part) => part.type !== "reasoning"),
    () => true,
  );

const middleware = (refused: string): LanguageModelMiddleware => ({
  transformParams: async ({ params }) => ({
    ...params,
    // A prompt's messages are the AI SDK's own, put one way.
    prompt: readable(params.prompt as ModelMessage[]) as typeof params.prompt,
  }),
  wrapGenerate: async ({ model, params }) => {
    try {
      const answer = await streamed(
        name,
        (abortSignal) => model.doStream({ ...params, abortSignal }),
        params.abortSignal,
      );
      if (answer.finishReason.unified === "content-filter")
        throw new Error("Claude declined to answer that.");
      return answer;
    } catch (error) {
      if (
        APICallError.isInstance(error) &&
        (error.statusCode === 401 || error.statusCode === 403)
      )
        throw new Error(refused, { cause: error });
      throw error;
    }
  },
});

// `whose` key it is, as the bot is told, and what is said when Anthropic
// turns it down.
export const claudeModel = (
  key: string,
  baseUrl: string,
  timeZone: string,
  {
    refused = "Anthropic turned down your API key. Give Multibots Cloud another in Settings.",
    whose = "the user's",
  } = {},
): CallableModel => {
  const anthropic = createAnthropic({ apiKey: key, baseURL: baseUrl });
  return {
    about: `Claude Opus 5.5, on ${whose} Anthropic API key`,
    contextWindow: 1_000_000,
    keep: portable,
    model: wrapLanguageModel({
      middleware: middleware(refused),
      model: anthropic(modelId),
    }),
    providerOptions: {
      anthropic: {
        cacheControl: { type: "ephemeral" },
        effort: "medium",
        // One Claude declines is tried on the model Anthropic picks for it.
        fallbacks: "default",
        // A long run's oldest results are left out of what it reads (`fits`),
        // which its thinking since doesn't outlive.
        thinking: {
          blockBinding: { prefixMismatchBehavior: "drop_block" },
          type: "adaptive",
        },
        // Each call comes whole, checked.
        toolStreaming: false,
      } satisfies AnthropicLanguageModelOptions,
    },
    quick: {
      anthropic: {
        cacheControl: { type: "ephemeral" },
        effort: "low",
        fallbacks: "default",
        thinking: { type: "adaptive" },
      } satisfies AnthropicLanguageModelOptions,
    },
    tools: {
      // Later versions filter what they find with code of their own, whose
      // results come a step late beside calls answered here, which the AI SDK
      // fails on.
      web_search: anthropic.tools.webSearch_20250305({
        userLocation: { timezone: timeZone, type: "approximate" },
      }),
    },
  };
};
