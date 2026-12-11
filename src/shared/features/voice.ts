import type { VoiceTurn } from "../voice";

// Voice memos and voice chats in a bot's conversation, and dictation.

// A clip, its audio in base64.
export type Clip = { audio: string; type: string };

export type VoiceCommands = {
  // Something the user dictated, as WAV in base64, in words.
  transcribe: { input: { audio: string }; result: string };
  // A voice memo's sound, by its id.
  memo: { input: { id: string }; result: Clip };
  // What was said in a voice chat, by its id.
  chat: { input: { id: string }; result: VoiceTurn[] };
};

// A card that plays a voice memo, its sound kept by its id: how long it is
// and how loud from its start to its end, from 0 to 1, when it is a WAV.
export type MemoCard = {
  id: string;
  text: string;
  seconds: number | null;
  levels: number[] | null;
};

// A card a voice chat leaves, what was said in it kept by its id.
export type ChatCard = { id: string; seconds: number };

// A length as a clock shows it, such as 1:05.
export const clock = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60)];
  const two = (part: number) => String(part % 60).padStart(2, "0");
  return hours
    ? `${hours}:${two(minutes)}:${two(whole)}`
    : `${minutes}:${two(whole)}`;
};
