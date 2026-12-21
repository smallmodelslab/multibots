import type { JSONValue, ModelMessage, ToolResultPart, ToolSet } from "ai";

import type { Action, Reviewed } from "./features";

// What stands between a bot's run and what its tools do: each call is
// reviewed as a feature's `review` says (./features.ts), and one that asks
// the user first ends the run there, kept with the bot (`Paused`) until the
// user answers, then goes on from where it was.

// A run that waits for the user: its last step, which the bot's context has
// yet to get, so others read and run meanwhile, with its calls that wait,
// each on its card. The server it was on takes it on again while it is
// online, as what a call names may be there.
export type Paused = {
  id: string;
  // What the run was reading, and that as text.
  reading: string[];
  woken: string;
  host: { id: string; name: string };
  messages: ModelMessage[];
  // What each is, as it was reviewed, which may be a part of what the bot
  // called, the rest done by what stands in for the tool (`Feature.wrap`).
  calls: { callId: string; cardId: string; input: unknown; tool: string }[];
  // When its cards close unanswered, if they do.
  until: number | null;
  // It began doing what the user allowed, and what came of each call that
  // has ended: one cut off there is never done twice.
  begun?: { done: ToolResultPart[] };
  // It doesn't go on: the user stopped it, or sent something else instead
  // of answering. The bot's next run is told what became of its calls.
  closed?: true;
};

// A call that waits for the user, on the card that asks.
export type Ask = Paused["calls"][number] & { until: number | null };

const waits = "This waits for the user's answer.";

// A run's tools, each call of one that runs here reviewed first. Those of a
// step are reviewed at once, beside each other. One that asks is given to
// `ask`, and its result, taken out again (`pausedStep`), stops the run.
export const reviewed = (
  tools: ToolSet,
  review: (
    call: Pick<Action, "input" | "messages" | "tool">,
  ) => Promise<Reviewed>,
  ask: (
    call: Pick<Ask, "callId" | "input" | "tool">,
    asks: Extract<Reviewed, { ask: unknown }>["ask"],
  ) => Promise<void>,
): ToolSet =>
  Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      tool.execute
        ? {
            ...tool,
            execute: async (
              input: unknown,
              options: Parameters<typeof tool.execute>[1],
            ) => {
              const verdict = await review({
                input,
                messages: options.messages,
                tool: name,
              });
              options.abortSignal?.throwIfAborted();
              if (!verdict) return tool.execute!(input as never, options);
              if ("refuse" in verdict) throw new Error(verdict.refuse);
              await ask(
                { callId: options.toolCallId, input, tool: name },
                verdict.ask,
              );
              throw new Error(waits);
            },
          }
        : tool,
    ]),
  ) as ToolSet;

// A step's messages without the results of the calls that wait.
export const pausedStep = (messages: ModelMessage[], asks: Ask[]) =>
  messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "tool") return [message];
    const content = message.content.filter(
      (part) =>
        part.type !== "tool-result" ||
        !asks.some(({ callId }) => callId === part.toolCallId),
    );
    return content.length ? [{ ...message, content }] : [];
  });

// A call as the bot made it.
const calledIn = (messages: ModelMessage[], callId: string) => {
  for (const { content } of messages)
    for (const part of Array.isArray(content) ? content : [])
      if (part.type === "tool-call" && part.toolCallId === callId)
        return { input: part.input, tool: part.toolName };
};

// What the user answered about a call: true for one to do, or why not.
type Goes = (cardId: string) => true | string;

const result = (
  { messages }: Paused,
  { callId, tool }: Paused["calls"][number],
  output: ToolResultPart["output"],
): ToolResultPart => ({
  output,
  toolCallId: callId,
  toolName: calledIn(messages, callId)?.tool ?? tool,
  type: "tool-result",
});

// What its run is told of a call that isn't done now: what came of it when
// it was, or why it wasn't. `instead` says so of one the user allowed; null
// for one to do without it.
const settled = (
  paused: Paused,
  call: Paused["calls"][number],
  goes: Goes,
  instead?: string,
) => {
  const done = paused.begun?.done.find(
    ({ toolCallId }) => toolCallId === call.callId,
  );
  if (done) return done;
  const answer = goes(call.cardId);
  const reason =
    answer !== true
      ? answer
      : paused.begun
        ? "The user allowed this and it was begun, but then cut off, so it may have been done, in part or whole. See whether it was before you do it again."
        : instead;
  return reason === undefined
    ? null
    : result(paused, call, { reason, type: "execution-denied" });
};

// What became of the calls of one that closed.
export const closing = (paused: Paused, goes: Goes): ModelMessage => ({
  content: paused.calls.map((call) =>
    settled(
      paused,
      call,
      goes,
      "The user allowed this, but your run ended before it was done. Do it only if they still want it.",
    )!,
  ),
  role: "tool",
});

// Whether any of its calls is to be done.
export const doable = ({ begun, calls }: Paused, goes: Goes) =>
  !begun && calls.some(({ cardId }) => goes(cardId) === true);

// The results of a paused run's calls, now its cards are answered, doing
// with `tools`, as `wrap` has them called, what the user allowed, unless `instead` says why that can't be
// done here. `keep` keeps that they begin, before any does, and then what
// came of each as it ends; false when it can't, and none is done.
export const results = async (
  paused: Paused,
  goes: Goes,
  {
    instead,
    beforeRun,
    keep,
    signal,
    tools,
    wrap,
  }: {
    instead?: string;
    beforeRun: (cardId: string) => Promise<void>;
    keep: (done: ToolResultPart[]) => Promise<boolean>;
    signal: AbortSignal;
    tools: ToolSet;
    wrap: (tools: ToolSet) => ToolSet;
  },
): Promise<ModelMessage | null> => {
  // Said of all before any is done, as that begins them.
  const said = paused.calls.map((call) => settled(paused, call, goes, instead));
  if (said.includes(null) && !(await keep([]))) return null;
  return {
    content: await Promise.all(
      paused.calls.map(async (call, index) => {
        const already = said[index];
        if (already) return already;
        const made = result(
          paused,
          call,
          await perform(call, paused.messages, tools, wrap, signal, beforeRun),
        );
        // Stopped meanwhile, what it says isn't what came of it.
        if (!signal.aborted) await keep([made]);
        return made;
      }),
    ),
    role: "tool",
  };
};

// Makes a call anew as the bot made it, its tool doing what the user allowed
// and nothing else.
const perform = async (
  call: Paused["calls"][number],
  messages: ModelMessage[],
  tools: ToolSet,
  wrap: (tools: ToolSet) => ToolSet,
  signal: AbortSignal,
  beforeRun: (cardId: string) => Promise<void>,
): Promise<ToolResultPart["output"]> => {
  const { callId } = call;
  const { input, tool: name } = calledIn(messages, callId) ?? call;
  try {
    await beforeRun(call.cardId);
    const allowed = tools[call.tool];
    const tool = wrap({
      ...tools,
      ...(allowed?.execute && {
        [call.tool]: {
          ...allowed,
          execute: (given: unknown, options: never) => {
            if (JSON.stringify(given) !== JSON.stringify(call.input))
              throw new Error(
                "It would now do something else than the user allowed, so it wasn't done. Call it again.",
              );
            return allowed.execute!(given as never, options);
          },
        } as ToolSet[string],
      }),
    })[name];
    if (!tool?.execute)
      throw new Error("That tool isn't available in this run.");
    const output: unknown = await tool.execute(input as never, {
      abortSignal: signal,
      context: undefined as never,
      messages,
      toolCallId: callId,
    });
    if (tool.toModelOutput)
      return await tool.toModelOutput({
        input: input as never,
        output: output as never,
        toolCallId: callId,
      });
    return typeof output === "string"
      ? { type: "text", value: output }
      : {
          type: "json",
          value: JSON.parse(JSON.stringify(output ?? null)) as JSONValue,
        };
  } catch (error) {
    return {
      type: "error-text",
      value: error instanceof Error ? error.message : String(error),
    };
  }
};
