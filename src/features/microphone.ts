import { toHearingRate, wav } from "../shared/hearing";
import { bridge, messageOf } from "./data";

// The microphone this window listens with, in a voice chat or while the user
// dictates: the one they picked in Settings while it is connected, else the
// system's.

export type Microphone = { id: string; name: string };

const key = "openbots.microphone";

export const pickedMicrophone = (): Microphone | null =>
  JSON.parse(localStorage.getItem(key) ?? "null") as Microphone | null;

export const pickMicrophone = (picked: Microphone | null) =>
  picked
    ? localStorage.setItem(key, JSON.stringify(picked))
    : localStorage.removeItem(key);

export const openMicrophone = () => {
  const picked = pickedMicrophone();
  return navigator.mediaDevices.getUserMedia({
    audio: {
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: true,
      // One that isn't connected leaves the system's.
      ...(picked ? { deviceId: { ideal: picked.id } } : {}),
    },
  });
};

export const closeMicrophone = (microphone: MediaStream | null) => {
  for (const track of microphone?.getTracks() ?? []) track.stop();
};

// Why the microphone, or what it was opened for, failed.
export const microphoneFailure = (error: unknown) => {
  const name = error instanceof DOMException ? error.name : null;
  return name === "NotAllowedError"
    ? `Multibots isn't allowed to use the microphone.${bridge.platform === "darwin" ? " Allow it in System Settings › Privacy & Security › Microphone." : ""}`
    : name === "NotFoundError"
      ? "No microphone was found. Connect one and try again."
      : messageOf(error);
};

// Chromium's, which TypeScript's DOM does not have yet.
declare class MediaStreamTrackProcessor {
  constructor(init: { maxBufferSize: number; track: MediaStreamTrack });
  readonly readable: ReadableStream<AudioData>;
}

// How many frames, of 10 ms each, wait for a busy window, which would drop
// them otherwise and lose words.
const maxBufferSize = 500;

// The microphone's samples at the hearing rate, as they come, until it
// closes.
export const listen = async (
  microphone: MediaStream,
  onSamples: (samples: Float32Array) => void,
) => {
  const track = microphone.getAudioTracks()[0]!;
  const reader = new MediaStreamTrackProcessor({
    maxBufferSize,
    track,
  }).readable.getReader();
  for (;;) {
    const { done, value: frame } = await reader.read();
    if (done) return;
    const raw = new Float32Array(frame.numberOfFrames);
    frame.copyTo(raw, { format: "f32-planar", planeIndex: 0 });
    const rate = frame.sampleRate;
    frame.close();
    onSamples(toHearingRate(raw, rate));
  }
};

// What was heard, as WAV in base64, as a server takes it.
export const heardAudio = (samples: Float32Array) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      done(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(new Blob([wav(samples)], { type: "audio/wav" }));
  });
