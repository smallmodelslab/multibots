import type { LanguageModelMiddleware } from "ai";

type Streamed = Parameters<
  NonNullable<LanguageModelMiddleware["wrapGenerate"]>
>[0]["doStream"];
type Generated = Awaited<
  ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>
>;

// An answer that sends nothing for this long has stalled, as Codex judges
// its own streams, and fails, so the next model in the user's order is tried.
const idleMs = 300_000;

// One whole answer of a model that is better streamed, called `name`. The
// request is called off once nothing has come for idleMs, from when it is
// sent: the provider waits for the answer's first event before it hands the
// stream over.
export const streamed = async (
  name: string,
  doStream: (signal: AbortSignal) => ReturnType<Streamed>,
  signal?: AbortSignal,
  errorOf: (raw: unknown) => Error | null = () => null,
): Promise<Generated> => {
  const quiet = new AbortController();
  const stalled = new Error(
    `${name} sent nothing for ${idleMs / 60_000} minutes.`,
  );
  let idle: NodeJS.Timeout | undefined;
  const heard = () => {
    clearTimeout(idle);
    idle = setTimeout(() => quiet.abort(stalled), idleMs);
  };
  heard();
  try {
    return await answer(
      name,
      await doStream(
        signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal,
      ),
      heard,
      errorOf,
    );
  } catch (error) {
    throw quiet.signal.aborted && !signal?.aborted ? stalled : error;
  } finally {
    clearTimeout(idle);
  }
};

// One whole answer, put together from a model's stream, `heard` told of each
// part as it comes, and `errorOf` finding the errors in its raw chunks.
const answer = async (
  name: string,
  { stream, request, response }: Awaited<ReturnType<Streamed>>,
  heard: () => void,
  errorOf: (raw: unknown) => Error | null,
): Promise<Generated> => {
  const content: Generated["content"] = [];
  const open = new Map<string, { providerMetadata?: unknown; text: string }>();
  const reader = stream.getReader();
  let warnings: Generated["warnings"] = [];
  let result: Pick<
    Generated,
    "finishReason" | "providerMetadata" | "usage"
  > | null = null;
  for (;;) {
    const { done, value: part } = await reader.read();
    heard();
    if (done) break;
    switch (part.type) {
      case "text-start":
      case "reasoning-start": {
        const started = {
          providerMetadata: part.providerMetadata,
          text: "",
          type: part.type === "text-start" ? "text" : "reasoning",
        } as const;
        content.push(started);
        open.set(`${started.type}:${part.id}`, started);
        break;
      }
      case "text-delta":
      case "reasoning-delta": {
        const kind = part.type === "text-delta" ? "text" : "reasoning";
        const target = open.get(`${kind}:${part.id}`);
        if (!target) break;
        target.text += part.delta;
        // Claude signs its thinking in its last delta.
        if (part.providerMetadata)
          target.providerMetadata = part.providerMetadata;
        break;
      }
      case "text-end":
      case "reasoning-end": {
        const kind = part.type === "text-end" ? "text" : "reasoning";
        const target = open.get(`${kind}:${part.id}`);
        // The end carries what the provider needs back (the encrypted
        // reasoning).
        if (target && part.providerMetadata)
          target.providerMetadata = part.providerMetadata;
        open.delete(`${kind}:${part.id}`);
        break;
      }
      case "tool-call":
      case "tool-result":
      case "tool-approval-request":
      case "file":
      case "reasoning-file":
      case "source":
      case "custom":
        content.push(part);
        break;
      case "stream-start":
        warnings = part.warnings;
        break;
      case "finish":
        result = {
          finishReason: part.finishReason,
          providerMetadata: part.providerMetadata,
          usage: part.usage,
        };
        break;
      case "raw": {
        const error = errorOf(part.rawValue);
        if (error) throw error;
        break;
      }
      case "error":
        throw part.error;
    }
  }
  if (!result) throw new Error(`${name} ended its answer early.`);
  return { ...result, content, request, response, warnings };
};
