import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { defineFeature, type Run } from "../features";

// Bots hand work to each other: one messages another, which wakes, does the
// work and may message it back later. The user sees each message in both
// conversations, and writes @ and a bot's name to say which they mean.

const others = ({ botId, host }: Run) =>
  host.bots.list().filter(({ id }) => id !== botId);

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const aboutLength = 120;
// What a bot is told of another: its name, its id only when another has that
// name too, and what it is for.
const entry = ({ id, instructions, name }: Bot, among: Bot[]) => {
  const about = instructions.replace(/\s+/g, " ").trim();
  return {
    name,
    ...(among.some((each) => each.id !== id && same(each.name, name))
      ? { id }
      : {}),
    ...(about
      ? {
          about:
            about.length > aboutLength
              ? `${about.slice(0, aboutLength)}…`
              : about,
        }
      : {}),
  };
};

// The bot a name or an id means.
const find = (run: Run, named: string) => {
  const bots = others(run);
  const wanted = named.trim().replace(/^@/, "");
  const found = bots.find(({ id }) => id === wanted);
  if (found) return found;
  const matches = bots.filter(({ name }) => same(name, wanted));
  if (matches.length === 1) return matches[0]!;
  throw new Error(
    matches.length
      ? `${matches.length} bots are named ${wanted}. Give the id of the one you mean, or ask the user: ${JSON.stringify(matches.map((each) => entry(each, matches)))}`
      : `No bot is named ${wanted}. The user's other bots: ${JSON.stringify(bots.map(({ name }) => name))}`,
  );
};

export const handoffs = defineFeature({
  name: "handoffs",
  prompt: (run) => {
    const bots = others(run);
    if (!bots.length) return "";
    return [
      `The user's other bots: ${JSON.stringify(bots.map((bot) => entry(bot, bots)))}. The user writes @ and a name to mean one of them.`,
      "message_bot hands one of them work. It sees neither your conversation nor your folder, so say all it needs and send the files with it. It wakes, does the work and may message you back later: never wait for it, end your turn and tell the user what you handed on.",
      "When one of them asks you for something, message it what came of that, done or not, with the files it needs: your reply goes to the user alone.",
      "Give each piece of work to one bot, and message another only when there is work to hand on or an answer it needs, never to thank it or say you got its message. When the user says not to message other bots, don't: ask them first.",
    ].join(" ");
  },
  tools: (run): ToolSet => {
    if (!others(run).length) return {};
    return {
      message_bot: tool({
        description:
          "Sends another of the user's bots a message, which wakes it. The user sees it in both your conversations. It settles once sent, not answered: an answer comes later, as a message from that bot.",
        execute: async ({ files, text, to }) => {
          const bot = find(run, to);
          run.signal.throwIfAborted();
          run.working(`Messaging ${bot.name}`);
          await run.host.bots.send(run.botId, bot.id, text, files);
          return `Sent to ${bot.name}.`;
        },
        inputSchema: z.object({
          files: z
            .array(z.string())
            .optional()
            .describe("Files to send with it, by their paths in your folder"),
          text: z
            .string()
            .trim()
            .min(1)
            .describe("The message, in Markdown when it helps"),
          to: z.string().describe("The bot's name, or its id"),
        }),
      }),
    };
  },
});
