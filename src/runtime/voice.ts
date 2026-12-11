import { randomUUID } from "node:crypto";

import type { VoiceSettings } from "@wrkrsh/multibots-runtime";
import type { VoiceTurn } from "../shared/voice";
import type { Chatgpt } from "./chatgpt";
import { codex, headers, type Tokens } from "./codex";
import { inOrder } from "./fallback";
import type { OwnModels, OwnVoice, SpeechModel } from "./ownModels";
import { speechChars, synthesize, transcribe } from "./ownServer";

// A voice chat with a bot: on ChatGPT, or on the user's own models.
//
// On ChatGPT, it is placed as Codex (0.166) places its voice mode on a
// ChatGPT account. The window's WebRTC offer makes a call at Codex's
// endpoint, which answers it and names the call. A socket joined to the call
// then hears what the user asks for, which the voice hands on to the bot
// ("delegation"), and takes what the bot says, for the voice to say. The
// audio itself goes between the window and OpenAI: the bot's computer only
// places the call and keeps the socket.
//
// The voice keeps the instructions ChatGPT gives it: a call ignores others
// and refuses to change them. What it should know of the bot goes in as a
// message ahead of the conversation instead.

const model = "gpt-live-1-codex";
// What the bot says goes to the call in pieces of at most this many bytes,
// as Codex sends it.
const pieceBytes = 500;

// Node's WebSocket takes headers, which the browser's does not.
const Socket = WebSocket as unknown as new (
  url: string,
  init: { headers: Record<string, string> },
) => WebSocket;

export type Clip = { audio: string; type: string };

export type VoiceCall = {
  id: string;
  // What the bot says goes to the call, said in the voice's own words on
  // ChatGPT and read out as it is on the user's own models.
  speak: (text: string) => void;
  close: () => void;
  // What was said in it so far, in order.
  turns: () => VoiceTurn[];
} & (
  | {
      kind: "chatgpt";
      // The call's answer to the offer.
      sdp: string;
    }
  | {
      kind: "own";
      // Something the user said, as WAV.
      hear: (wav: Buffer) => Promise<void>;
      // The next thing the bot says; null after a while without one.
      listen: () => Promise<Clip | null>;
    }
);

type Handlers = {
  // The user asked the bot something.
  onAsk: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
};

const pieces = (text: string) => {
  const found = [""];
  let bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (bytes + size > pieceBytes) {
      found.push("");
      bytes = 0;
    }
    found[found.length - 1] += char;
    bytes += size;
  }
  return found;
};

export const startVoiceCall = async (
  tokens: Tokens,
  options: Handlers & {
    sdp: string;
    // What the voice should know, ahead of the conversation.
    context: string;
    voice: string;
  },
): Promise<VoiceCall> => {
  const callHeaders = {
    ...headers(tokens),
    "openai-alpha": "quicksilver=v2",
    "x-session-id": randomUUID(),
  };
  const response = await fetch(
    `${codex}/realtime/calls?intent=quicksilver&architecture=avas`,
    {
      body: JSON.stringify({
        sdp: options.sdp,
        session: {
          audio: { output: { voice: options.voice } },
          delegation: { type: "client" },
          initial_items: [
            {
              content: [{ text: options.context, type: "input_text" }],
              role: "developer",
              type: "message",
            },
          ],
          model,
        },
      }),
      headers: { ...callHeaders, "content-type": "application/json" },
      method: "POST",
    },
  );
  const answer = await response.text();
  if (!response.ok)
    throw new Error(
      `ChatGPT voice chat failed: ${response.status} ${answer.slice(0, 300)}`,
    );
  const id = response.headers.get("location")?.split("?")[0]?.split("/").pop();
  if (!id) throw new Error("ChatGPT answered the voice chat without a call.");

  const socket = new Socket(`wss://api.openai.com/v1/live/${id}`, {
    headers: callHeaders,
  });
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () =>
      fail(new Error("ChatGPT voice chat refused this computer's socket."));
  });
  socket.onerror = null;
  // What each said, as the call writes it down, and what it handed on and was
  // given to say, for a call that writes nothing down.
  const turns: VoiceTurn[] = [];
  const handed: VoiceTurn[] = [];
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    options.onEnd();
  };
  socket.onclose = end;
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(String(data)) as {
      type: string;
      item?: {
        type?: string;
        target?: string;
        content?: { type: string; text?: string }[];
      };
      turn?: { role?: string; transcript?: string };
      error?: { message?: string };
      message?: string;
    };
    if (event.type === "turn.done") {
      const text = event.turn?.transcript?.trim();
      if (text)
        turns.push({
          role: event.turn?.role === "user" ? "user" : "bot",
          text,
        });
    } else if (
      event.type === "delegation.created" &&
      event.item?.type === "delegation" &&
      event.item.target === "client"
    ) {
      const text = (event.item.content ?? [])
        .flatMap((part) => (part.type === "input_text" ? [part.text] : []))
        .join("")
        .trim();
      if (text) {
        handed.push({ role: "user", text });
        options.onAsk(text);
      }
    } else if (event.type === "error")
      options.onError(
        event.error?.message ?? event.message ?? JSON.stringify(event),
      );
  };
  return {
    close: () => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: "session.close" }));
      socket.close();
      end();
    },
    id,
    kind: "chatgpt",
    sdp: answer,
    speak: (text) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      handed.push({ role: "bot", text: speakable(text) });
      for (const piece of pieces(text))
        socket.send(
          JSON.stringify({
            channel: "speakable",
            content: [{ text: piece, type: "input_text" }],
            type: "session.context.append",
          }),
        );
    },
    turns: () => (turns.length ? turns : handed),
  };
};

// How long a listen waits for the bot to say something, and how long the
// window may go without listening before the call counts as hung up: it
// always listens while it is in the call.
const listenMs = 20_000;
const goneMs = 60_000;

// What a bot writes, as it is read aloud: no Markdown marks, and a link as
// its words.
const speakable = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|~]/g, "")
    .trim();

// Words too many for a speech server to say at once, in pieces it takes,
// each ending where a sentence does when one ends in its second half, else
// at a space.
const sayable = (words: string) => {
  const found: string[] = [];
  let rest = words;
  while (rest.length > speechChars) {
    const head = rest.slice(0, speechChars);
    let cut = -1;
    for (const end of head.matchAll(/[.!?]\s/g)) cut = end.index + 1;
    if (cut < speechChars / 2) cut = head.lastIndexOf(" ");
    // Not between the halves of a character outside the BMP.
    if (cut <= 0)
      cut = /[\uD800-\uDBFF]$/.test(head) ? speechChars - 1 : speechChars;
    found.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  return [...found, rest].filter(Boolean);
};

const nameOf = ({ model }: { model: string }) => model;

// Words read out by the first of the user's speech models that answers, in
// the voice where that model offers it.
const readOut = (
  models: SpeechModel[],
  words: {
    text: string;
    voice: VoiceSettings["ownVoice"];
    slow: boolean;
  },
  stopped: () => boolean,
  signal?: AbortSignal,
) =>
  inOrder(
    models,
    nameOf,
    (each) =>
      synthesize(
        each,
        {
          ...words,
          model: each.model,
          voice:
            words.voice && each.voices.includes(words.voice)
              ? words.voice
              : each.defaultVoice,
        },
        signal,
      ),
    stopped,
  );

// What a server writes down and reads out outside a voice chat, on what its
// voice chats run on: the user's models of each kind, in their order, and
// ChatGPT's transcription. ChatGPT reads nothing out outside a call.
export type ServerVoice = {
  hears: () => boolean;
  speaks: () => boolean;
  // What the user said, as WAV, in words.
  transcribe: (wav: Buffer) => Promise<string>;
  // At most `speechChars` of a bot's words, read out in its voice.
  say: (
    text: string,
    settings: VoiceSettings,
    signal?: AbortSignal,
  ) => Promise<{ audio: Buffer; type: string }>;
};

export const serverVoice = (
  chatgpt: Pick<Chatgpt, "state" | "transcribe">,
  own: Pick<OwnModels, "spoken">,
): ServerVoice => {
  const ways = () => {
    const { chatgptFirst, transcription } = own.spoken();
    const models = transcription.map((each) => ({
      hear: (wav: Buffer) => transcribe(each, each.model, wav),
      model: each.model,
    }));
    const theirs = chatgpt.state().signedIn
      ? [{ hear: (wav: Buffer) => chatgpt.transcribe(wav), model: "ChatGPT" }]
      : [];
    return chatgptFirst ? [...theirs, ...models] : [...models, ...theirs];
  };
  return {
    hears: () => ways().length > 0,
    say: (text, { ownVoice, speed }, signal) => {
      const { speech } = own.spoken();
      if (!speech.length) throw new Error("There is no speech model here.");
      return readOut(
        speech,
        { slow: speed === "slow", text: speakable(text), voice: ownVoice },
        () => signal?.aborted ?? false,
        signal,
      );
    },
    speaks: () => own.spoken().speech.length > 0,
    transcribe: (wav) => {
      const models = ways();
      if (!models.length)
        throw new Error("There is no transcription model here.");
      return inOrder(models, nameOf, ({ hear }) => hear(wav));
    },
  };
};

// A voice chat on the user's own models: the window sends what the user
// says, which the first transcription model that answers writes down and
// hands to the bot, and listens for what the bot says, which the first
// speech model that answers reads out, in order, in the bot's voice where
// that model offers it. The call ends when the window hangs up or stops
// listening, or when no speech model answers, which it says.
export const startOwnVoiceCall = (
  models: OwnVoice,
  options: Handlers & { voice: string | null; slow: boolean },
): VoiceCall => {
  const clips: Clip[] = [];
  let waiting: ((clip: Clip | null) => void) | null = null;
  let closed = false;
  // No speech model could say something: the call ends once the window
  // has what was said before.
  let ending = false;
  let saying = Promise.resolve();
  let gone: NodeJS.Timeout | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(gone);
    waiting?.(null);
    options.onEnd();
  };
  const unheard = () => {
    clearTimeout(gone);
    gone = setTimeout(close, goneMs);
  };
  unheard();
  const turns: VoiceTurn[] = [];
  return {
    close,
    hear: async (wav) => {
      const text = await inOrder(
        models.transcription,
        nameOf,
        (each) => transcribe(each, each.model, wav),
        () => closed,
      );
      if (!text || closed) return;
      turns.push({ role: "user", text });
      options.onAsk(text);
    },
    id: randomUUID(),
    kind: "own",
    listen: () => {
      const next = clips.shift();
      if (!next && ending) close();
      if (closed || next) return Promise.resolve(next ?? null);
      waiting?.(null);
      clearTimeout(gone);
      return new Promise((done) => {
        const answer = (clip: Clip | null) => {
          clearTimeout(timer);
          if (waiting === answer) waiting = null;
          if (!closed) unheard();
          done(clip);
        };
        const timer = setTimeout(() => answer(null), listenMs);
        waiting = answer;
      });
    },
    speak: (text) => {
      const whole = speakable(text);
      for (const [index, words] of sayable(whole).entries())
        saying = saying.then(async () => {
          if (closed || ending) return;
          const spoken = await readOut(
            models.speech,
            { slow: options.slow, text: words, voice: options.voice },
            () => closed,
          ).catch((error: unknown) => {
            // Ending first, so that what it says is not spoken in turn; at
            // once when the window has all that was said before.
            ending = true;
            if (!clips.length) close();
            options.onError(
              error instanceof Error ? error.message : String(error),
            );
            return null;
          });
          if (!spoken || closed) return;
          if (!index) turns.push({ role: "bot", text: whole });
          const clip = {
            audio: spoken.audio.toString("base64"),
            type: spoken.type,
          };
          if (waiting) waiting(clip);
          else clips.push(clip);
        });
    },
    turns: () => turns,
  };
};
