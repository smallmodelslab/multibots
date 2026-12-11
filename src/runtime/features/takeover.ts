import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { Step, TakeoverCommands } from "../../shared/features/takeover";
import { defineCard, defineFeature, type FeatureHost } from "../features";

// The user taking over the screen a bot uses, for a step only they can do:
// the bot asks with a card and its run ends; the user does the step, through
// a live view of that screen from another computer, and the bot goes on.
// While they have the screen its bots wait (../turns.ts).

// Whether a bot here uses a screen: this computer's, with or without Chrome
// alone, or another's.
const onScreen = ({ computer }: FeatureHost) =>
  computer.screen() === "ready" ||
  computer.chrome() ||
  computer.others().length > 0;

export const takeover = defineFeature<TakeoverCommands>({
  cards: {
    takeover: defineCard<Step>({
      decide: async ({ data }, { choice }) => ({
        wake:
          choice === "done"
            ? `The user did what you asked on ${data.computer}: ${data.step}\nLook at the screen again and go on.`
            : `The user skipped what you asked on ${data.computer}: ${data.step}\nGo on without it if you can, or tell them what is left undone.`,
      }),
      text: ({ choice, data, state }) =>
        state === "waiting"
          ? `On ${data.computer}: ${data.step}`
          : `${choice === "done" ? "Done" : "Skipped"} on ${data.computer}: ${data.step}`,
    }),
  },
  commands: {
    take: async ({ session }, { host }) => {
      host.computer.take(session);
      return null;
    },
  },
  // It only asks the user, on a card.
  harmless: { ask_takeover: true },
  name: "takeover",
  prompt: ({ host }) =>
    onScreen(host)
      ? "When a screen or page needs something only the user can do, such as single sign-on, a passkey, a CAPTCHA, an approval on another device, a QR code, a bank card check, or a site that wants a person, ask them with ask_takeover, leave it open where it is, and end your turn: you are woken once they did it. Ask once, not again while that card waits. Never ask for a password or a code in the conversation."
      : "",
  tools: ({ card, host }): ToolSet => {
    if (!onScreen(host)) return {};
    const others = host.computer.others();
    const step = z.string().trim().min(1).max(500);
    return {
      ask_takeover: tool({
        description:
          "Ask the user to take over the screen you use for a step only they can do. They see it as a card, take the screen with their own mouse and keyboard, do the step and give it back, which wakes you. Say the one step and where it is, such as “Sign in to Figma with your passkey, in the Chrome tab in front”.",
        execute: async ({ computer, step }) => {
          await card<Step>("takeover", {
            computer: computer ?? host.name,
            hostId: computer ? null : host.id,
            step,
          });
          return "Asked. End your turn: you are woken once they did it or skipped it.";
        },
        inputSchema: (others.length
          ? z.object({
              step,
              computer: z
                .enum(others as [string, ...string[]])
                .optional()
                .describe(
                  `Another of the user's computers the step is on; leave it out for ${host.name}`,
                ),
            })
          : z.object({ step })) as z.ZodType<{
          step: string;
          computer?: string;
        }>,
      }),
    };
  },
});
