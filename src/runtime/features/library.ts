import { resolve, sep } from "node:path";

import { partSize, type LibraryCommands } from "../../shared/features/library";
import { defineFeature, type FeatureHost } from "../features";

// The library and results: the files the bot sends and the user sends it,
// read and written in parts (src/main/files.ts shows them).

// A file in a bot's folder on this server, with its size.
const fileIn = async (host: FeatureHost, botId: string, path: string) => {
  const { folder } = host.bot(botId);
  const file = resolve(folder, path);
  if (!file.startsWith(folder + sep))
    throw new Error("That file is outside the bot's folder.");
  const info = await host.disk.lstat(file).catch(() => null);
  if (!info?.isFile()) throw new Error("That file is gone.");
  return { file, size: info.size };
};

export const library = defineFeature<LibraryCommands>({
  commands: {
    read: async ({ from, path }, { botId, host }) => {
      const { file, size } = await fileIn(host, botId!, path);
      const part = await host.disk.readPart(file, from, from + partSize);
      return { data: part.toString("base64"), size };
    },
  },
  name: "library",
});
