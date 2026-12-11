import { basename, extname, join } from "node:path";

import type { Disk } from "./disk";

// Writes a file under its own name in a folder, numbered when that is taken,
// and settles with the name it got. Created only where nothing is, a link
// included, so two at once each take their own name and nothing is written
// over.
export const writeNew = async (
  disk: Pick<Disk, "writeFile">,
  dir: string,
  name: string,
  data: Uint8Array,
) => {
  const original = basename(name.replaceAll("\\", "/")) || "file";
  const extension = extname(original);
  const stem = original.slice(0, original.length - extension.length);
  for (let copy = 1; ; copy += 1) {
    const free = copy === 1 ? original : `${stem} ${copy}${extension}`;
    const taken = await disk
      .writeFile(join(dir, free), data, { flag: "wx" })
      .then(
        () => false,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "EEXIST") return true;
          throw error;
        },
      );
    if (!taken) return free;
  }
};
