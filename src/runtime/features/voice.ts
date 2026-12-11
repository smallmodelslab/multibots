import { tool } from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  clock,
  type ChatCard,
  type Clip,
  type MemoCard,
  type VoiceCommands,
} from "../../shared/features/voice";
import { loudness, wav } from "../../shared/hearing";
import type { VoiceTurn } from "../../shared/voice";
import { defineCard, defineFeature, type FeatureHost } from "../features";

// Voice memos a bot sends, read out by the user's speech models; what is left
// of a voice chat, its length and what was said; and the user's dictation,
// written down on what its voice chats hear with. Each memo and chat is a file
// of its own under voice/, read once it is played or opened.

// Some two minutes of speech.
const memoChars = 2_000;
// How many bars a memo's sound is drawn in.
const bars = 48;
const keptRate = 22_050;

// Where a WAV's samples are, and how they are kept; null for anything else.
// Servers that send speech as they make it don't know its length when they
// write its head: the samples then go on to the file's end.
const wavOf = (audio: Buffer) => {
  if (
    audio.length < 12 ||
    audio.toString("latin1", 0, 4) !== "RIFF" ||
    audio.toString("latin1", 8, 12) !== "WAVE"
  )
    return null;
  let format: {
    bits: number;
    channels: number;
    floats: boolean;
    rate: number;
  } | null = null;
  for (let at = 12; at + 8 <= audio.length;) {
    const name = audio.toString("latin1", at, at + 4);
    const size = audio.readUInt32LE(at + 4);
    const from = at + 8;
    if (name === "fmt " && from + 16 <= audio.length)
      format = {
        bits: audio.readUInt16LE(from + 14),
        channels: audio.readUInt16LE(from + 2),
        floats: audio.readUInt16LE(from) === 3,
        rate: audio.readUInt32LE(from + 4),
      };
    if (name === "data")
      return format?.bits && format.channels && format.rate
        ? {
            ...format,
            from,
            to:
              size && from + size <= audio.length ? from + size : audio.length,
          }
        : null;
    at = from + size + (size % 2);
  }
  return null;
};

// A memo's sound as it is kept, how long it is and how loud along it. WAV, of
// 16 bits or of floats as speech servers send it, is brought to one channel
// of 16 bits at no less than `keptRate`, which is all a voice takes: a long
// memo then still fits where files are copied to. Anything else is kept as it
// came.
export const kept = (audio: Buffer) => {
  const found = wavOf(audio);
  const floats = found?.floats && found.bits === 32;
  if (!found || (found.bits !== 16 && !floats))
    return { audio, levels: null, seconds: null };
  const { channels, from, rate, to } = found;
  const bytes = floats ? 4 : 2;
  const sampleAt = (at: number) =>
    floats ? audio.readFloatLE(at) : audio.readInt16LE(at) / 0x7fff;
  const step = Math.max(1, Math.floor(rate / keptRate));
  // Each sample is the mean of those it stands for, of every channel.
  const each = step * channels;
  const samples = new Float32Array(Math.floor((to - from) / bytes / each));
  for (let index = 0; index < samples.length; index += 1) {
    let sum = 0;
    for (let at = 0; at < each; at += 1)
      sum += sampleAt(from + (index * each + at) * bytes);
    samples[index] = sum / each;
  }
  const loud = Array.from({ length: bars }, (_, bar) =>
    loudness(
      samples.subarray(
        Math.floor((bar * samples.length) / bars),
        Math.floor(((bar + 1) * samples.length) / bars),
      ),
    ),
  );
  const loudest = Math.max(...loud) || 1;
  return {
    audio: Buffer.from(wav(samples, rate / step)),
    levels: loud.map((level) => Math.round((level / loudest) * 100) / 100),
    seconds: (samples.length * step) / rate,
  };
};

const fileOf = (id: string) => `voice/${z.uuid().parse(id)}.json`;

const found = async <T>(
  { botId, host }: { botId?: string; host: FeatureHost },
  id: string,
  what: string,
) => {
  const file = await host.bot(botId!).read<T | null>(fileOf(id), null);
  if (!file) throw new Error(`${host.name} doesn't have that ${what} yet.`);
  return file;
};

const memoInput = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(memoChars)
    .describe("What you say, as spoken: no Markdown, lists or links."),
});

export const voice = defineFeature<VoiceCommands>({
  cards: {
    memo: defineCard<MemoCard>({
      text: ({ data }) => `Voice memo: ${data.text}`,
    }),
    voiceChat: defineCard<ChatCard>({
      known: true,
      text: ({ data }) => `Voice chat, ${clock(data.seconds)}`,
    }),
  },
  commands: {
    chat: ({ id }, at) => found<VoiceTurn[]>(at, id, "voice chat"),
    memo: ({ id }, at) => found<Clip>(at, id, "voice memo"),
    transcribe: ({ audio }, { host }) =>
      host.voice.transcribe(Buffer.from(audio, "base64")),
  },
  // A memo is a card in the bot's own conversation, as its reply is.
  harmless: { send_voice_memo: true },
  name: "voice",
  anytime: ["chat", "memo", "transcribe"],
  tools: ({ botId, card, host, signal, working }) => ({
    send_voice_memo: tool({
      description:
        "Sends the user a voice memo: your words read aloud in your voice, which they play in your conversation, with its transcript. For when they ask for one, or to hear something.",
      execute: async ({ text }) => {
        if (!host.voice.speaks())
          throw new Error(
            "Voice memos take a speech model, and this server has none. The user connects one under Your models in Settings, on a computer that is a server. Tell them, and answer in writing.",
          );
        working("Recording a voice memo");
        const said = await host.voice.say(botId, text, signal);
        const { audio, ...sound } = kept(said.audio);
        const id = randomUUID();
        await host.bot(botId).write(fileOf(id), {
          audio: audio.toString("base64"),
          type: said.type,
        } satisfies Clip);
        await card<MemoCard>("memo", { id, text, ...sound });
        return "Sent. They have its transcript too, so don't write it again.";
      },
      inputSchema: memoInput,
    }),
  }),
  voiceChat: async ({ began, ended, turns }, { botId, host }) => {
    const id = randomUUID();
    await host.bot(botId).write(fileOf(id), turns);
    await host.cards.show<ChatCard>(botId, "voiceChat", {
      id,
      seconds: Math.round((ended - began) / 1000),
    });
  },
});
