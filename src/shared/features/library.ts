// What the library and results feature's two sides share.

// A part of a file in a bot's folder is at most this many bytes, so a large
// one crosses in many requests, none of which holds much in memory.
export const partSize = 4 * 1024 * 1024;

export type LibraryCommands = {
  // A part of a file in the bot's folder from `from` on, in base64, with the
  // size of the whole.
  read: {
    input: { path: string; from: number };
    result: { data: string; size: number };
  };
};
