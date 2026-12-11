import { resolve, sep } from "node:path";

import type { Disk } from "../../disk";
import { pictureOf, type Picture } from "../../pictures";

// The images a bot hands a model.

export const dataUrl = ({ data, type }: Picture) =>
  `data:${type};base64,${data.toString("base64")}`;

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
