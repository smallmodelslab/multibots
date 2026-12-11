import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { defineFeature, type Run } from "../features";

// Bots hand work to each other: one messages another, which wakes, does the
// work and may message it back later. The user sees each message in both
// conversations, and writes @ and a bot's name to say which they mean.

const others = ({ botId, host }: Run) =>
  host.bots.list().filter(({ id }) => id !== botId);

// A name as it is matched, however it is cased.
const key = (name: string) => name.trim().toLowerCase();

const aboutLength = 120;
// What a bot is told of others: their names, with their ids only where two
// have the same, and what they are for.
const entries = (bots: Bot[]) => {
  const named = new Map<string, number>();
  for (const { name } of bots)
    named.set(key(name), (named.get(key(name)) ?? 0) + 1);
  return JSON.stringify(
    bots.map(({ id, instructions, name }) => {
      const about = instructions.replace(/\s+/g, " ").trim();
      return {
        name,
        ...(named.get(key(name))! > 1 ? { id } : {}),
        ...(about
          ? {
              about:
                about.length > aboutLength
                  ? `${about.slice(0, aboutLength)}…`
                  : about,
            }
          : {}),
      };
    }),
  );
};

// The bot a name or an id means.
const find = (run: Run, named: string) => {
  const bots = others(run);
  const given = named.trim();
  // Its own name may open with an @, so that is tried first.
  const wanted = bots.some(({ name }) => key(name) === key(given))
    ? given
    : given.replace(/^@/, "");
  const found = bots.find(({ id }) => id === wanted);
  if (found) return found;
  const matches = bots.filter(({ name }) => key(name) === key(wanted));
  if (matches.length === 1) return matches[0]!;
  throw new Error(
    matches.length
      ? `${matches.length} bots are named ${wanted}. Give the id of the one you mean, or ask the user: ${entries(matches)}`
      : `No bot is named ${wanted}. The user's other bots: ${JSON.stringify(bots.map(({ name }) => name))}`,
  );
};

export const handoffs = defineFeature({
  // It hands work to another of the user's bots, whose own steps are checked
  // as theirs are.
  harmless: { message_bot: true },
  name: "handoffs",
  prompt: (run) => {
    const bots = others(run);
    if (!bots.length) return "";
    return [
      `The user's other bots: ${entries(bots)}. The user writes @ and a name to mean one of them.`,
      "message_bot hands one of them work. It sees neither your conversation nor your folder, so say all it needs and send the files with it. It wakes, does the work and may message you back later: never wait for it, end your turn and tell the user what you handed on.",
      // In a group chat the bots there read it too.
      ...(run.bot.workingOn
        ? []
        : [
            "Only the user reads your reply. When one of them asks you for something, call message_bot with what came of it, done or not, and the files it needs, before you reply to the user.",
          ]),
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
