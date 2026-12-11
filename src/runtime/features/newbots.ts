import { tool, zodSchema } from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  defaultAccessories,
  glasses,
  hats,
} from "../../features/avatars/appearance";
import { botColors, nextHue } from "../../features/bots/colors";
import type {
  NewbotsCommands,
  SuggestedBot,
} from "../../shared/features/newbots";
import { defineCard, defineFeature } from "../features";

const colors = botColors.map(({ name }) => name.toLowerCase());

// What a bot says of the one it suggests, made into its tool's JSON schema
// once rather than every run.
const suggestion = zodSchema(
  z.object({
    name: z.string().trim().min(1).max(40),
    job: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .describe(
        "What the bot is for, said to it, as its lasting instructions: the job, when and where it does it, and what to ask the user before. The user reads it on the card, so keep it short, but whole: the bot sees nothing of your conversation or files.",
      ),
    color: z
      .enum(colors)
      .optional()
      .describe("Left out, one no bot of theirs wears"),
    hat: z.enum(hats).optional(),
    glasses: z.enum(glasses).optional(),
  }),
);

// What a copy of a bot is called: "Ada copy", then "Ada copy 2".
const copyName = (name: string, taken: string[]) => {
  const copy = `${name.replace(/ copy(?: \d+)?$/, "")} copy`;
  let free = copy;
  for (let n = 2; taken.includes(free); n += 1) free = `${copy} ${n}`;
  return free;
};

// Bots make new bots: one suggests another with a card, and it exists once
// the user adds it. And a bot's copy, which the user asks for from its menu.
export const newbots = defineFeature<NewbotsCommands>({
  cards: {
    newBot: defineCard<SuggestedBot>({
      // The card's id is the bot's, so adding it again makes no other.
      decide: async (card, { choice }, { botId, host }) => {
        if (choice !== "add") return;
        const { accessories, hue, job, name } = card.data;
        await host.bots.create({
          accessories,
          hello: {
            from: botId,
            text: "Welcome! Start on the job in your instructions: do what you can now, set the routines it needs, and ask for what you are missing.",
          },
          hue,
          id: card.id,
          instructions: job,
          name,
        });
        return {
          wake: `The user added ${name}, the bot you suggested. It has its job and is starting on it in its own conversation. If nothing is worth telling the user, reply with nothing.`,
        };
      },
      text: ({ choice, data: { job, name }, state }) =>
        `${
          state === "waiting"
            ? `Add a new bot, ${name}?`
            : choice === "add"
              ? `Added ${name}, a new bot.`
              : `Dismissed ${name}, a new bot.`
        } Its job: ${job}`,
    }),
  },
  commands: {
    duplicate: async (_input, { botId, host }) => {
      const bots = host.bots.list();
      const { accessories, hue, instructions, name, runsOn, voice } = bots.find(
        ({ id }) => id === botId,
      )!;
      const routines = host.routines.of(botId!);
      const bot = await host.bots.create({
        accessories,
        copyOf: botId,
        hue,
        instructions,
        name: copyName(
          name,
          bots.map((each) => each.name),
        ),
        routines: routines.map(
          ({ instructions, schedule, title, triggers }) => ({
            enabled: false,
            instructions,
            schedule,
            title,
            ...(triggers && { triggers }),
          }),
        ),
        runsOn,
        voice,
      });
      return {
        bot,
        paused: host.routines
          .of(bot.id)
          .flatMap(({ id }, index) => (routines[index]?.enabled ? [id] : [])),
      };
    },
  },
  // It only shows the user a card.
  harmless: { suggest_bot: true },
  name: "newbots",
  tools: (run) => {
    // The colours of those it suggests in this run, so each has its own.
    const worn: number[] = [];
    return {
      suggest_bot: tool({
        description:
          "Suggest a new bot to the user, on a card with Dismiss and Add: when they ask for one, or when a job should have a bot of its own, one that lasts and is apart from yours. It exists only once they press Add, and then starts on its job at once; you are told when they do. Suggest one bot for each job, and don't suggest again one they dismissed unless they ask.",
        execute: async ({ color, glasses, hat, job, name }) => {
          const bots = run.host.bots.list();
          const same = bots.find(
            (bot) => bot.name.toLowerCase() === name.toLowerCase(),
          );
          if (same)
            throw new Error(
              `The user already has a bot named ${same.name}${same.instructions ? `, whose instructions are: ${same.instructions}` : ""}. Suggest one of another name only for another job.`,
            );
          const look = defaultAccessories(randomUUID());
          const hue =
            botColors[colors.indexOf(color ?? "")]?.hue ??
            nextHue([...bots.map((bot) => bot.hue), ...worn]);
          worn.push(hue);
          await run.card<SuggestedBot>("newBot", {
            accessories: {
              glasses: glasses ?? look.glasses,
              hat: hat ?? look.hat,
            },
            hue,
            job,
            name,
          });
          return "The user sees the card. The bot doesn't exist until they press Add.";
        },
        inputSchema: suggestion,
      }),
    };
  },
});
