import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { inOrder } from "../fallback";
import { defineFeature, type Run } from "../features";
import { readPictures } from "./media/files";
import { imageShapes, makeImage } from "./media/images";
import { Blocked, nameOf, type Maker } from "./media/models";
import { makeVideo, pins, videoShapes } from "./media/videos";

// Images and short videos a bot makes when asked, with what its server has
// that makes them: the ChatGPT sign-in, which makes images, and models the
// user hosts (Settings). Each is kept in the bot's library and shown in the
// conversation. A bot on a server without says why it can't.

const images = "images/";
const videos = "videos/";

// What the bot calls a file, as a name any computer takes.
const fileName = (name: string) =>
  name
    .replace(/\.\w{2,4}$/, "")
    .replaceAll(/[^\p{L}\p{N} _-]+/gu, " ")
    .trim()
    .slice(0, 60) || "untitled";

// The first of `makers` that makes it, in the user's order. What one's
// content rules turn down is asked of no other.
const firstOf = async <T>(
  run: Run,
  makers: Maker[],
  make: (maker: Maker) => Promise<T>,
) => {
  let blocked = false;
  return inOrder(
    makers,
    nameOf,
    (maker) =>
      make(maker).catch((error: unknown) => {
        blocked = error instanceof Blocked;
        throw error;
      }),
    () => blocked || run.signal.aborted,
  );
};

// Keeps it in the bot's library and shows it.
const keep = async (
  run: Run,
  what: string,
  path: string,
  { data, height, width }: { data: Buffer; width: number; height: number },
) => {
  const file = await run.host.bot(run.botId).add(path, data);
  await run.show([{ ...file, height, width }], `${what}: ${file.path}`);
  return `Saved in your folder as ${file.path} (${width}x${height}), and the user sees it in the conversation: add no link to it.`;
};

const name = z
  .string()
  .describe("What to call the file, in a few words of the user's language.");
const path = z.string().describe("A PNG, JPEG or WebP, by its path.");

const createImage = (run: Run, makers: Maker[]) =>
  tool({
    description:
      "Makes one image and shows it to the user. Only when they ask for an image to be made or changed. Never for a chart, a diagram or a table, which you draw with code. To show what something real looks like, find a photo instead. For a well-known person, product or place, find a real photo first and give it as a reference.",
    execute: async ({ name: called, prompt, references = [], shape }) => {
      const pictures = await readPictures(
        run.host.disk,
        run.folder,
        references,
      );
      run.working("Making an image");
      const made = await firstOf(run, makers, (maker) =>
        makeImage(
          run.host,
          maker,
          {
            prompt,
            references: references.map((each) => pictures.get(each)!),
            shape,
          },
          run.signal,
        ),
      );
      return keep(
        run,
        "Image",
        `${images}${fileName(called)}.${made.extension}`,
        made,
      );
    },
    inputSchema: z.object({
      name,
      prompt: z
        .string()
        .describe(
          "What it shows, in full, or what to change of the references.",
        ),
      references: z
        .array(path)
        .max(5)
        .optional()
        .describe(
          "Images in your folder to change or go by, such as ones the user attached or you made.",
        ),
      shape: z
        .enum(imageShapes)
        .optional()
        .describe("Square, or as the first reference, unless given."),
    }),
  });

const createVideo = (run: Run, makers: Maker[]) => {
  // What only some models take is offered where one of them is.
  const pinned = makers.some(pins);
  const base = z.object({
    first_frame: path.optional().describe("The image it starts on."),
    name,
    prompt: z.string().describe("What happens in it, and how it is filmed."),
    references: z
      .array(path)
      .max(14)
      .optional()
      .describe("Images of what to show in it, such as a person or a product."),
    resolution: z
      .enum(["480p", "720p"])
      .default("480p")
      .describe("720p when the user asks for better quality."),
    seconds: z.number().int().min(1).max(15).default(6),
    shape: z
      .enum(videoShapes)
      .optional()
      .describe("16:9, or as the image it starts on, unless given."),
  });
  const pinning = z.object({
    last_frame: path
      .optional()
      .describe("The image it ends on; the same as the first for a loop."),
    moments: z
      .array(z.object({ image: path, second: z.number().min(0).max(15) }))
      .max(4)
      .optional()
      .describe("Images it shows at set moments between its ends."),
  });
  return tool({
    description:
      "Makes a short video, an MP4, and shows it to the user; it can take minutes. Only when they ask for one. Never for motion graphics, animated text or charts, which you make with code. Images it takes are in your folder, such as ones the user attached or you made.",
    execute: async (input: z.infer<typeof base> & z.infer<typeof pinning>) => {
      const { first_frame, last_frame, moments = [], references = [] } = input;
      const pictures = await readPictures(run.host.disk, run.folder, [
        ...references,
        ...moments.map(({ image }) => image),
        ...(first_frame ? [first_frame] : []),
        ...(last_frame ? [last_frame] : []),
      ]);
      const asked = {
        first: first_frame ? pictures.get(first_frame) : undefined,
        last: last_frame ? pictures.get(last_frame) : undefined,
        moments: moments.map(({ image, second }) => ({
          at: second,
          image: pictures.get(image)!,
        })),
        prompt: input.prompt,
        references: references.map((each) => pictures.get(each)!),
        resolution: input.resolution,
        seconds: input.seconds,
        shape: input.shape,
      };
      run.working("Making a video");
      const made = await firstOf(run, makers, (maker) =>
        makeVideo(run.host, maker, asked, run.signal),
      );
      return keep(run, "Video", `${videos}${fileName(input.name)}.mp4`, made);
    },
    inputSchema: pinned ? base.extend(pinning.shape) : base,
  });
};

export const media = defineFeature({
  name: "media",
  // Why it can't make what its server has no model for.
  prompt: ({ host }) => {
    const lacks = {
      images: !host.makers("images").length,
      videos: !host.makers("videos").length,
    };
    const settings =
      "in Multibots' Settings, on a computer of theirs with server mode on";
    return [
      lacks.images &&
        `You can't make images: ${host.name} has no model that does. Asked for one, first say you can't, and that you could once the user signs in to ChatGPT or adds an image model under Your models ${settings}.`,
      lacks.videos &&
        `You can't make videos: ${host.name} has no model that does. Asked for one, say you can't, and that you could once the user adds a video model under Your models ${settings}. ChatGPT makes none.`,
    ]
      .filter(Boolean)
      .join("\n");
  },
  tools: (run) => {
    const makes = run.host.makers("images");
    const films = run.host.makers("videos");
    const tools: ToolSet = {};
    if (makes.length) tools.create_image = createImage(run, makes);
    if (films.length) tools.create_video = createVideo(run, films);
    return tools;
  },
});
