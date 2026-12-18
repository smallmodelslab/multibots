import type { Upload } from "@wrkrsh/multibots-runtime";

// A message for the user to copy. It has no delivery address or send action.
export type CopyDraft = { title: string; destination?: string; body: string };

// What both sides know of a message a bot writes for the user (`Outgoing`,
// src/runtime/features.ts).
export type Written = {
  // Where it goes out, as the user knows it, such as "Gmail".
  app: string;
  kind: "chat" | "email";
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body: string;
  // What else there is to know of it before it is sent, by its name, such as
  // when it goes out.
  more?: [name: string, value: string][];
  // What of it can't be changed, as whom a reply goes to.
  fixed?: ("bcc" | "body" | "cc" | "files" | "subject" | "to")[];
};

// A file that goes with it, by its path in the bot's folder, as it was when
// the user was last shown it; `changed` says what became of it since the
// draft was made, which the user is asked to look at before it is sent.
export type DraftFile = {
  path: string;
  name: string;
  size: number;
  hash: string;
  changed?: "changed" | "gone";
};

// What a draft's card holds (its kind is `outgoing`).
export type DraftCard = Written & {
  by: string;
  with?: unknown;
  files: DraftFile[];
  // The server it was written on, whose apps it goes out through.
  from: { id: string; name: string };
  // Why it wasn't sent, or may have been.
  error?: string;
  // The user changed it.
  edited?: boolean;
  outcome?: "discarded" | "replaced" | "sent";
};

// What the user sends in its place, with the files they add. The choices are
// `send` and `discard`.
export type DraftEdit = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  // The paths of the files it keeps.
  files: string[];
  added: Upload[];
};

export type DraftsCommands = {
  // Whether a bot sends what the user asks for at once, with no draft, and
  // the user saying so.
  off: { input: null; result: boolean };
  setOff: { input: { off: boolean }; result: null };
  // Between servers: whether one is there, and a message sent through its
  // apps, its files' bytes in base64.
  here: { input: null; result: true };
  deliver: {
    input: { botId: string; message: unknown };
    result: { error?: string; maybe?: true };
  };
};
