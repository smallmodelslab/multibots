// What an image or a video is, by its bytes.

export type Picture = {
  data: Buffer;
  type: "image/png" | "image/jpeg" | "image/webp";
  extension: "png" | "jpg" | "webp";
  width: number;
  height: number;
};

// Whether a JPEG's Exif has it shown on its side, as a phone held upright
// keeps its photos.
const onItsSide = (exif: Buffer) => {
  if (exif.length < 14 || exif.toString("latin1", 0, 4) !== "Exif")
    return false;
  const tiff = exif.subarray(6);
  const little = tiff.toString("latin1", 0, 2) === "II";
  const two = (at: number) =>
    at + 2 > tiff.length
      ? 0
      : little
        ? tiff.readUInt16LE(at)
        : tiff.readUInt16BE(at);
  const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let entry = 0; entry < two(start); entry += 1) {
    const at = start + 2 + entry * 12;
    if (two(at) === 0x0112) return two(at + 8) >= 5;
  }
  return false;
};

const jpegSize = (data: Buffer) => {
  let turned = false;
  // Each segment says how long it is; a frame's, how large the image.
  for (let at = 2; at + 9 < data.length && data[at] === 0xff;) {
    const marker = data[at + 1]!;
    const frame =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame) {
      const high = data.readUInt16BE(at + 5);
      const wide = data.readUInt16BE(at + 7);
      return turned
        ? { height: wide, width: high }
        : { height: high, width: wide };
    }
    const next = at + 2 + data.readUInt16BE(at + 2);
    if (marker === 0xe1) turned ||= onItsSide(data.subarray(at + 4, next));
    at = next;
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

// The size of an MP4's picture, as its first track with one says.
const videoSize = (data: Buffer) => {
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

// How large an image or a video is shown, in pixels, when its bytes say.
export const sizeOf = (data: Buffer) => {
  const { height, width } = pictureOf(data) ?? videoSize(data) ?? {};
  return width && height ? { height, width } : null;
};
