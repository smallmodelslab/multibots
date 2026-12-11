import { resolve, sep } from "node:path";

import type { Disk } from "../../disk";

// The images a bot hands a model and the images and videos it gets back, by
// their bytes.

export type Picture = {
  data: Buffer;
  type: "image/png" | "image/jpeg" | "image/webp";
  extension: "png" | "jpg" | "webp";
  width: number;
  height: number;
};

const jpegSize = (data: Buffer) => {
  // Each segment says how long it is; a frame's, how large the image.
  for (let at = 2; at + 9 < data.length && data[at] === 0xff;) {
    const marker = data[at + 1]!;
    const frame =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame)
      return {
        height: data.readUInt16BE(at + 5),
        width: data.readUInt16BE(at + 7),
      };
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
};

const webpSize = (data: Buffer) => {
  const kind = data.toString("latin1", 12, 16);
  if (kind === "VP8X")
    return {
      height: data.readUIntLE(27, 3) + 1,
      width: data.readUIntLE(24, 3) + 1,
    };
  if (kind === "VP8L") {
    const bits = data.readUInt32LE(21);
    return { height: ((bits >> 14) & 0x3fff) + 1, width: (bits & 0x3fff) + 1 };
  }
  return {
    height: data.readUInt16LE(28) & 0x3fff,
    width: data.readUInt16LE(26) & 0x3fff,
  };
};

// A PNG, JPEG or WebP, or null for anything else.
export const pictureOf = (data: Buffer): Picture | null => {
  if (data.length < 32) return null;
  if (data.readUInt32BE(0) === 0x89504e47)
    return {
      data,
      extension: "png",
      height: data.readUInt32BE(20),
      type: "image/png",
      width: data.readUInt32BE(16),
    };
  if (data.readUInt16BE(0) === 0xffd8) {
    const size = jpegSize(data);
    return size && { data, extension: "jpg", type: "image/jpeg", ...size };
  }
  if (
    data.toString("latin1", 0, 4) === "RIFF" &&
    data.toString("latin1", 8, 12) === "WEBP"
  )
    return { data, extension: "webp", type: "image/webp", ...webpSize(data) };
  return null;
};

export const dataUrl = ({ data, type }: Picture) =>
  `data:${type};base64,${data.toString("base64")}`;

// The size of an MP4's picture, as its first track with one says.
export const videoSize = (data: Buffer) => {
  if (data.toString("latin1", 4, 8) !== "ftyp") return null;
  for (
    let at = data.indexOf("tkhd");
    at !== -1 && at + 100 <= data.length;
    at = data.indexOf("tkhd", at + 4)
  ) {
    const size = at + (data[at + 4] === 1 ? 92 : 80);
    const width = data.readUInt16BE(size);
    const height = data.readUInt16BE(size + 4);
    if (width && height) return { height, width };
  }
  return null;
};

// What every model takes together, at most.
const mostBytes = 35 * 1024 * 1024;

// The images at `paths` in a bot's library, by path.
export const readPictures = async (
  disk: Disk,
  folder: string,
  paths: string[],
) => {
  const pictures = await Promise.all(
    [...new Set(paths)].map(async (path) => {
      const file = resolve(folder, path);
      if (!file.startsWith(folder + sep))
        throw new Error(`${path} is outside your folder. Copy it there first.`);
      const data = await disk.readFile(file).catch(() => null);
      if (!data) throw new Error(`There is no ${path} in your folder.`);
      const picture = pictureOf(data);
      if (!picture)
        throw new Error(`${path} is no PNG, JPEG or WebP. Convert it first.`);
      return [path, picture] as const;
    }),
  );
  if (pictures.reduce((sum, [, { data }]) => sum + data.length, 0) > mostBytes)
    throw new Error(
      "Those images are larger than 35 MB together. Use fewer, or make them smaller first.",
    );
  return new Map(pictures);
};
