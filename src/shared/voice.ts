import type { VoiceSettings } from "@wrkrsh/multibots-runtime";

// Something said in a voice chat, in words.
export type VoiceTurn = { role: "user" | "bot"; text: string };

// What a server that writes down what the user says outside a voice chat
// says it can do (`Host.can`), while it has what that takes.
export const hearsName = "voice:hears";

export const defaultVoice: VoiceSettings = {
  language: null,
  ownVoice: null,
  speed: "normal",
  voice: "cove",
};

export const voices = [
  "arbor",
  "aube",
  "breeze",
  "bubbie",
  "cove",
  "ember",
  "haetsal",
  "hanul",
  "himari",
  "juniper",
  "leher",
  "maple",
  "miko",
  "neer",
  "porto",
  "rindo",
  "rio",
  "rivage",
  "selva",
  "sol",
  "sonna",
  "spruce",
  "tinta",
  "vale",
  "viola",
];

export const speeds: Record<VoiceSettings["speed"], string> = {
  normal: "Normal",
  slow: "Slow",
};

export const languages = [
  "English",
  "Arabic",
  "Bengali",
  "Catalan",
  "Chinese (Mandarin)",
  "Danish",
  "Dutch",
  "Finnish",
  "French",
  "German",
  "Hindi",
  "Hungarian",
  "Indonesian",
  "Italian",
  "Japanese",
  "Korean",
  "Polish",
  "Portuguese (Brazil)",
  "Portuguese (Portugal)",
  "Russian",
  "Spanish (Mexico)",
  "Spanish (Spain)",
  "Swedish",
  "Thai",
  "Turkish",
  "Vietnamese",
];
