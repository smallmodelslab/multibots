import type { Clip } from "../../shared/features/voice";
import { messageOf } from "../data";
import { toastError } from "../shell/Toasts";

export type Playing = "stopped" | "loading" | "playing" | "paused";
type Player = { pause: () => void; play: () => void; stop: () => void };

// One plays at a time in the window: another playing, or the microphone
// opening, pauses it where it is.
let current: Player | null = null;
export const pausePlaying = () => current?.pause();

// Plays a clip, had once it is first played.
export const createPlayer = ({
  load,
  onPlayed,
  onState,
}: {
  load: () => Promise<Clip>;
  // How much of it has played, from 0 to 1, as it does.
  onPlayed: (share: number) => void;
  onState: (state: Playing) => void;
}): Player => {
  let context: AudioContext | null = null;
  // When it began, by its context's clock, which stands still while paused,
  // and how long it is, once it plays.
  let sound: { began: number; seconds: number } | null = null;
  let frame = 0;
  const draw = () => {
    if (!context || !sound) return;
    onPlayed(Math.min(1, (context.currentTime - sound.began) / sound.seconds));
    frame = requestAnimationFrame(draw);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    void context?.close();
    context = null;
    sound = null;
    if (current === player) current = null;
    onPlayed(0);
    onState("stopped");
  };
  const begin = async () => {
    const own = new AudioContext();
    context = own;
    onState("loading");
    try {
      const { audio } = await load();
      const buffer = await own.decodeAudioData(
        Uint8Array.from(atob(audio), (char) => char.charCodeAt(0)).buffer,
      );
      if (context !== own) return;
      const source = own.createBufferSource();
      source.buffer = buffer;
      source.connect(own.destination);
      source.onended = () => {
        if (context === own) stop();
      };
      source.start();
      sound = { began: own.currentTime, seconds: buffer.duration };
      onState("playing");
      draw();
    } catch (error) {
      if (context !== own) return;
      stop();
      toastError(messageOf(error));
    }
  };
  const player: Player = {
    pause: () => {
      // Still on its way, it doesn't start.
      if (!sound) return stop();
      if (current === player) current = null;
      cancelAnimationFrame(frame);
      void context?.suspend();
      onState("paused");
    },
    play: () => {
      if (current !== player) current?.pause();
      current = player;
      if (!context) return void begin();
      void context.resume();
      onState("playing");
      draw();
    },
    stop,
  };
  return player;
};
