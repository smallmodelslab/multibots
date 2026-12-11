import type { Attachment, Message } from "@wrkrsh/multibots-runtime";

// What the library and results feature's two sides share.

// A file crosses in parts of at most this many bytes, so a large one is never
// held whole in a request.
export const partSize = 4 * 1024 * 1024;

// How much a message carries, as Grok Bot's does as far as the servers copy a
// file between each other (`largestFile` in src/runtime/replica.ts): how many
// files, how large an image and all of them together may be, and how large any
// other file.
const mb = 1024 * 1024;
export const sendLimits = {
  count: 20,
  file: 200 * mb,
  image: 25 * mb,
  images: 200 * mb,
};

// Where what the user sends a bot goes in its folder: theirs, so its library
// leaves it out.
export const attachedIn = "attachments/";

// What a tool gave the bot, as the card that opens it holds it.
export const resultFormats = ["markdown", "text", "csv", "json"] as const;
export type Result = {
  title: string;
  text: string;
  format: (typeof resultFormats)[number];
};

// What a page says it is, for the card of a link to it.
export type LinkPreview = {
  title: string | null;
  description: string | null;
  image: string | null;
};

export type LibraryCommands = {
  // A part of a file in the bot's folder from `from` on, in base64, with the
  // size of the whole.
  read: {
    input: { path: string; from: number };
    result: { data: string; size: number };
  };
  // The part of a file the user sends that starts at `at`, each once the one
  // before is there: with its last the file is in the bot's folder, for
  // `send`.
  upload: {
    input: {
      // The same for each of its parts.
      id: string;
      name: string;
      type: string;
      size: number;
      at: number;
      data: string;
    };
    result: Attachment | null;
  };
  // A message of the user's, with the files uploaded for it.
  send: {
    input: Pick<Message, "comments"> & {
      text: string;
      replyTo?: string;
      files: Attachment[];
    };
    result: Message;
  };
  // What the user pinned of the bot's library, by its id there.
  pins: { input: null; result: string[] };
  pin: { input: { id: string; pinned: boolean }; result: null };
  // About no bot: what the page at an address says it is.
  link: { input: { url: string }; result: LinkPreview };
};
