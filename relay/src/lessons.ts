import { tool } from "ai";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { defineFeature } from "../../src/runtime/features";
import type { TeamLesson } from "../../src/shared/features/team";

// What a team bot learns for everyone in it. Someone teaches it in their own
// chat, and what its owner says there it knows at once; anything else waits
// until its owner approves it, seen by its owner alone meanwhile: what a
// member teaches, and what comes from a routine or a webhook, though it wakes
// the owner's own chat. So nobody else changes what the bot tells the others.

// Those waiting are for each person.
const most = { known: 100, length: 500, waiting: 20 };

// `lesson` is in the list it came from, whose other lessons it may replace.
export const approve = (lessons: TeamLesson[], lesson: TeamLesson) => {
  const left = lessons.filter(
    ({ id }) => id !== lesson.id && id !== lesson.replaces,
  );
  if (left.filter(({ waiting }) => !waiting).length >= most.known)
    throw new Error(
      `It knows ${most.known} things already. Remove one it no longer needs first.`,
    );
  const { replaces, ...known } = lesson;
  return [
    // What else was to take the place of the same now takes this one's.
    ...left.map((each) =>
      replaces && each.replaces === replaces
        ? { ...each, replaces: lesson.id }
        : each,
    ),
    { ...known, waiting: false },
  ];
};

export const lessons = (team: {
  known: () => TeamLesson[];
  owner: () => { id: string; name: string };
  // Who a chat is with, until they are out of the team.
  personOf: (chat: string) => { id: string; name: string } | undefined;
  keep: (lessons: TeamLesson[]) => Promise<void>;
}) =>
  defineFeature({
    name: "lessons",
    prompt: () => {
      const known = team.known().filter(({ waiting }) => !waiting);
      return known.length
        ? `What the team taught you, for everyone you work with: ${JSON.stringify(known.map(({ id, text }) => ({ id, text })))}`
        : "";
    },
    tools: ({ asked, botId }) => {
      const { id: ownerId, name: owner } = team.owner();
      const its = team.personOf(botId)?.id === ownerId;
      return {
        teach_team: tool({
          description: `Keep something for everyone who works with you: the team's decision, how it wants something done, or a better way to do a task. Use it when the user teaches you something the whole team should have, never for what concerns only them, which stays in this chat. ${
            its
              ? "The user owns you: what they tell you to keep you know in every chat from now on, and what a routine brings once they approve it."
              : `It is shown to ${owner}, your owner, with the user's name, and you know it once they approve it. Tell the user so.`
          }`,
          execute: async ({ replaces, text }) => {
            const all = team.known();
            if (
              replaces &&
              !all.some(({ id, waiting }) => id === replaces && !waiting)
            )
              throw new Error(`Nothing you know has the id ${replaces}.`);
            const from = team.personOf(botId);
            if (!from) throw new Error("The user is no longer in the team.");
            const waiting = !its || asked() === null;
            const lesson: TeamLesson = {
              at: Date.now(),
              by: from.name,
              id: randomBytes(4).toString("hex"),
              person: from.id,
              replaces,
              text,
              waiting,
            };
            if (
              waiting &&
              all.filter((each) => each.waiting && each.person === from.id)
                .length >= most.waiting
            )
              throw new Error(
                `${owner} has enough from this chat to review already. Try again later.`,
              );
            await team.keep(waiting ? [...all, lesson] : approve(all, lesson));
            return waiting
              ? `${owner} has it to review.`
              : "Every chat has it now.";
          },
          inputSchema: z.object({
            replaces: z
              .string()
              .optional()
              .describe(
                "The id of something the team taught you that this takes the place of",
              ),
            text: z
              .string()
              .trim()
              .min(1)
              .max(most.length)
              .describe(
                "What to know, whole in itself, without who said it or anything else of this chat",
              ),
          }),
        }),
      };
    },
  });
