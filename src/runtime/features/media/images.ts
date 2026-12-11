import type { FeatureHost } from "../../features";
import { pictureOf, type Picture } from "../../pictures";
import { dataUrl } from "./files";
import { ask, dialectOf, nameOf, type Maker } from "./models";

// The shapes of an image, as the prompt of a model that takes no size says
// each.
const words = {
  "1:1": "Square 1:1 aspect ratio.",
  "16:9": "Wide 16:9 aspect ratio.",
  "3:4": "Portrait 3:4 aspect ratio.",
  "4:3": "Landscape 4:3 aspect ratio.",
  "9:16": "Tall 9:16 aspect ratio.",
};
export type ImageShape = keyof typeof words;
export const imageShapes = Object.keys(words) as ImageShape[];

export const ratioOf = (shape: string) => {
  const [width, height] = shape.split(":").map(Number);
  return width! / height!;
};

// About a megapixel, which open models are trained on, in steps of 32.
const sizeOf = (shape: ImageShape) => {
  const ratio = ratioOf(shape);
  const side = (length: number) => Math.round(length / 32) * 32;
  return `${side(1024 * Math.sqrt(ratio))}x${side(1024 / Math.sqrt(ratio))}`;
};

const timeout = 5 * 60_000;

// An image of what `prompt` says, after the `references` when there are any;
// with no shape, in theirs, or square.
export const makeImage = async (
  host: FeatureHost,
  maker: Maker,
  {
    prompt,
    references,
    shape,
  }: { prompt: string; references: Picture[]; shape?: ImageShape },
  signal: AbortSignal,
): Promise<Picture> => {
  const edits = references.length > 0;
  const path = edits ? "/images/edits" : "/images/generations";
  const dialect = dialectOf(maker);
  const given = shape ?? (edits ? undefined : "1:1");
  const body = (): FormData | object => {
    if (dialect === "openai")
      return {
        background: "auto",
        // It goes by what the prompt says of the shape, whatever `size` is.
        prompt: `${prompt}\n\n${given ? words[given] : "Keep the aspect ratio of the first image."}`,
        model: maker === "chatgpt" ? "gpt-image-2" : maker.model,
        quality: "auto",
        size: "auto",
        ...(edits && {
          images: references.map((each) => ({ image_url: dataUrl(each) })),
        }),
      };
    const { model } = maker as Exclude<Maker, "chatgpt">;
    if (dialect === "xai")
      return {
        ...(given && { aspect_ratio: given }),
        model,
        prompt,
        response_format: "b64_json",
        ...(edits && {
          images: references.map((each) => ({ url: dataUrl(each) })),
        }),
      };
    const asked = {
      model,
      n: 1,
      prompt,
      response_format: "b64_json",
      // Left out, an edit keeps the size of what it edits.
      ...(given && { size: sizeOf(given) }),
    };
    if (!edits) return asked;
    const form = new FormData();
    for (const [name, value] of Object.entries(asked))
      form.append(name, String(value));
    for (const [index, { data, extension, type }] of references.entries())
      form.append(
        "image",
        new Blob([new Uint8Array(data)], { type }),
        `${index + 1}.${extension}`,
      );
    return form;
  };
  const response = await ask(host, maker, path, body(), signal, timeout);
  const answer = (await response.json()) as {
    data?: { b64_json?: string }[];
  };
  const image = answer.data?.[0]?.b64_json;
  const made = image ? pictureOf(Buffer.from(image, "base64")) : null;
  if (!made) throw new Error(`${nameOf(maker)} answered without an image.`);
  return made;
};
