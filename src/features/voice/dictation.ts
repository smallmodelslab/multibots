import { useSyncExternalStore } from "react";

import { createHearing, hearingRate, loudness } from "../../shared/hearing";
import type { VoiceCommands } from "../../shared/features/voice";
import { featureClient, messageOf } from "../data";
import {
  closeMicrophone,
  heardAudio,
  listen,
  microphoneFailure,
  openMicrophone,
} from "../microphone";
import { toastError } from "../shell/Toasts";

export const { call } = featureClient<VoiceCommands>("voice");

// Whether the user is dictating, in this window.
let dictating = false;
const listeners = new Set<() => void>();
const setDictating = (next: boolean) => {
  dictating = next;
  for (const listener of listeners) listener();
};
export const useDictating = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => dictating,
  );

// Silence that ends what the user was saying, as a pause of theirs does.
const pause = new Float32Array(hearingRate);
// A dictation shorter than this that heard nothing was a slip.
const slipMs = 1_500;

// The user dictating to a bot: what they say between pauses is written down
// by the bot's server as they go on, and put in the composer in the order they
// said it. Once it stops, what they were saying goes too, and it settles when
// all of it is written. `onLevel` hears how loud the microphone is.
export const dictate = (
  botId: string,
  {
    after,
    onEnd,
    onLevel,
    write,
  }: {
    // What was dictated before it, written first.
    after: Promise<void>;
    // It listens no more, which it may come to by itself.
    onEnd: () => void;
    onLevel: (level: number) => void;
    write: (words: string) => void;
  },
) => {
  const began = Date.now();
  let microphone: MediaStream | null = null;
  let stopped = false;
  let heard = false;
  let failed = false;
  let writing = after;
  setDictating(true);
  const fail = (message: string) => {
    if (!failed) toastError(message);
    failed = true;
    stop();
  };
  const hear = createHearing((samples) => {
    heard = true;
    const asked = heardAudio(samples).then((audio) =>
      call("transcribe", { audio }, botId),
    );
    // Seen to below, once what was said before it is written.
    asked.catch(() => {});
    writing = writing.then(async () => {
      try {
        const words = (await asked).trim();
        if (words) write(words);
      } catch (error) {
        fail(messageOf(error));
      }
    });
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    setDictating(false);
    closeMicrophone(microphone);
    if (microphone) hear(pause, false);
    onEnd();
    if (!heard && !failed && microphone && Date.now() - began > slipMs)
      toastError(
        "Multibots heard nothing. Check the microphone under Voice in Settings.",
      );
  };
  const done = (async () => {
    try {
      microphone = await openMicrophone();
      if (stopped) return closeMicrophone(microphone);
      await listen(microphone, (samples) => {
        if (stopped) return;
        onLevel(loudness(samples));
        hear(samples, false);
      });
      // Unplugged, say: it ended by itself.
      stop();
    } catch (error) {
      fail(microphoneFailure(error));
    }
  })();
  return { done: done.then(() => writing), stop };
};
