import { setTimeout as delay } from "node:timers/promises";

import type { FeatureHost } from "../../features";
import { Refused, request } from "../../ownServer";
import type { Picture } from "../../pictures";
import { dataUrl } from "./files";
import { ratioOf } from "./images";
import { ask, because, dialectOf, nameOf, type Maker } from "./models";

export const videoShapes = [
  "16:9",
  "9:16",
  "1:1",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
] as const;

export type VideoAsk = {
  prompt: string;
  seconds: number;
  resolution: "480p" | "720p";
  // With none, that of the first image it shows, or 16:9.
  shape?: (typeof videoShapes)[number];
  first?: Picture;
  last?: Picture;
  references: Picture[];
  moments: { at: number; image: Picture }[];
};

// Whether a model can end a video on an image, or show one at a moment.
export const pins = (maker: Maker) => dialectOf(maker) === "xai";

const timeout = 60_000;
// How long a video may take, and how many times in a row its server may not
// answer for it.
const longest = 30 * 60_000;
const misses = 5;

// Asks after a video until `look` has it, or it can't be had: after a second,
// then ever less often, up to every five.
const until = async <T>(
  maker: Maker,
  signal: AbortSignal,
  look: () => Promise<T | null>,
) => {
  const end = Date.now() + longest;
  let missed = 0;
  for (let wait = 1_000; Date.now() < end; wait = Math.min(5_000, wait * 1.5)) {
    await delay(wait, undefined, { signal });
    try {
      const found = await look();
      if (found !== null) return found;
      missed = 0;
    } catch (error) {
      signal.throwIfAborted();
      missed += 1;
      if (missed === misses || error instanceof Failed) throw error;
    }
  }
  throw new Error(`${nameOf(maker)} made no video in half an hour.`);
};

// The server says it made no video, and why, so it is asked no more.
class Failed extends Error {
  constructor(readonly why: Error) {
    super(why.message);
  }
}

const failed = (maker: Maker, error: unknown) =>
  new Failed(because(maker, 500, JSON.stringify({ error })));

const fromXai = async (
  host: FeatureHost,
  maker: Exclude<Maker, "chatgpt">,
  asked: VideoAsk,
  signal: AbortSignal,
) => {
  const url = (image: Picture) => ({ url: dataUrl(image) });
  const { first, last, moments, references } = asked;
  const started = await ask(
    host,
    maker,
    "/videos/generations",
    {
      ...(asked.shape
        ? { aspect_ratio: asked.shape }
        : // From an image it keeps that one's shape.
          !first && { aspect_ratio: "16:9" }),
      duration: asked.seconds,
      ...(first && { image: url(first) }),
      ...(moments.length && {
        keyframes: moments.map(({ at, image }) => ({
          image: url(image),
          timestamp_s: at,
        })),
      }),
      ...(last && { last_frame: url(last) }),
      model: maker.model,
      prompt: asked.prompt,
      ...(references.length && { reference_images: references.map(url) }),
      resolution: asked.resolution,
    },
    signal,
    timeout,
  );
  const { request_id: id } = (await started.json()) as { request_id: string };
  const link = await until(maker, signal, async () => {
    const response = await ask(
      host,
      maker,
      `/videos/${encodeURIComponent(id)}`,
      null,
      signal,
      timeout,
    );
    const { error, status, video } = (await response.json()) as {
      error?: unknown;
      status: string;
      video?: { url?: string };
    };
    if (status === "failed" || status === "expired") throw failed(maker, error);
    return status === "done" ? (video?.url ?? "") : null;
  });
  // It made one and holds it back.
  if (!link) throw because(maker, 400, "moderation");
  const response = await fetch(link, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5 * timeout)]),
  });
  if (!response.ok)
    throw new Error(
      `${nameOf(maker)}'s video couldn't be fetched (${response.status}).`,
    );
  return Buffer.from(await response.arrayBuffer());
};

// A size of the shape asked for, or of the image it starts on, its short side
// the resolution's, in steps of 16.
const sizeOf = ({ first, resolution, shape }: VideoAsk) => {
  const ratio = shape
    ? ratioOf(shape)
    : first
      ? first.width / first.height
      : 16 / 9;
  const short = resolution === "720p" ? 720 : 480;
  const side = (length: number) => Math.round(length / 16) * 16;
  return ratio >= 1
    ? `${side(short * ratio)}x${short}`
    : `${short}x${side(short / ratio)}`;
};

const fromOpen = async (
  host: FeatureHost,
  maker: Exclude<Maker, "chatgpt">,
  asked: VideoAsk,
  signal: AbortSignal,
) => {
  const form = new FormData();
  form.append("model", maker.model);
  form.append("prompt", asked.prompt);
  form.append("seconds", String(asked.seconds));
  form.append("size", sizeOf(asked));
  const attach = (name: string, { data, extension, type }: Picture) =>
    form.append(
      name,
      new Blob([new Uint8Array(data)], { type }),
      `image.${extension}`,
    );
  if (asked.first) attach("input_reference", asked.first);
  for (const each of asked.references) attach("input_references", each);
  const started = await ask(host, maker, "/videos", form, signal, timeout);
  const { id } = (await started.json()) as { id: string };
  const at = `/videos/${encodeURIComponent(id)}`;
  // Stopped or given up on, it is made no further.
  try {
    await until(maker, signal, async () => {
      const response = await request(maker, at, {}, timeout, signal).catch(
        (error: unknown) => {
          // It answers for one that failed with that one's own status.
          if (error instanceof Refused && error.body.includes('"failed"'))
            throw failed(maker, JSON.parse(error.body).error);
          throw error;
        },
      );
      const { error, status } = (await response.json()) as {
        error?: unknown;
        status: string;
      };
      if (status === "failed" || status === "cancelled")
        throw failed(maker, error);
      return status === "completed" || null;
    });
  } catch (error) {
    if (!(error instanceof Failed))
      void request(maker, at, { method: "DELETE" }, timeout).catch(() => {});
    throw error;
  }
  const response = await ask(
    host,
    maker,
    `${at}/content`,
    null,
    signal,
    5 * timeout,
  );
  return Buffer.from(await response.arrayBuffer());
};

// A video of what is asked for, as an MP4.
export const makeVideo = async (
  host: FeatureHost,
  maker: Maker,
  asked: VideoAsk,
  signal: AbortSignal,
) => {
  if (maker === "chatgpt") throw new Error("ChatGPT makes no videos.");
  if ((asked.last || asked.moments.length) && !pins(maker))
    throw new Error(
      `${maker.model} takes an image only as the first frame or a reference.`,
    );
  const data = await (pins(maker) ? fromXai : fromOpen)(
    host,
    maker,
    asked,
    signal,
  ).catch((error: unknown) => {
    throw error instanceof Failed ? error.why : error;
  });
  if (data.toString("latin1", 4, 8) !== "ftyp")
    throw new Error(`${maker.model} answered without an MP4.`);
  return data;
};
