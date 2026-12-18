import { useSyncExternalStore } from "react";

import { call, messageOf } from "../data";

// Codecs in Multidesktop's order: the bot's computer answers with the first
// it can encode.
const codecs = ["video/av1", "video/h265", "video/h264"];

const preferCodecs = (transceiver: RTCRtpTransceiver) => {
  const available = RTCRtpReceiver.getCapabilities("video")?.codecs ?? [];
  const rank = (codec: RTCRtpCodec) =>
    codecs.indexOf(codec.mimeType.toLowerCase());
  const media = available
    .filter((codec) => rank(codec) >= 0)
    .sort((a, b) => rank(a) - rank(b));
  const repair = available.filter((codec) =>
    /\/(rtx|red|ulpfec)$/i.test(codec.mimeType),
  );
  if (media.length) transceiver.setCodecPreferences([...media, ...repair]);
};

// What a session with the screen says: what the video it sends is of, the
// pointer there, null while the video draws it, and what was copied there.
type Status = {
  type: "status";
  width: number;
  height: number;
  quality?: { scale?: number };
  // The screen, in the pixels input goes by.
  screen?: { width: number; height: number };
};
export type RemoteCursor = {
  // Its shape, when that changed.
  png?: string;
  width: number;
  height: number;
  hotspot_x: number;
  hotspot_y: number;
};
type Said =
  | Status
  | { type: "reply"; id: number; ok: boolean; error?: string }
  | { type: "cursor"; cursor: RemoteCursor | null }
  | { type: "clipboard" };

// What the user does with their mouse and keyboard, as Multidesktop takes it
// (`Input` in multidesktop/proto).
export type ScreenInput =
  | { type: "move"; x: number; y: number }
  | { type: "button"; button: "left" | "middle" | "right"; down: boolean }
  | { type: "scroll"; dx: number; dy: number }
  | { type: "key"; key: string; down: boolean }
  | { type: "text"; text: string };

export type ScreenView = {
  // By its host, for `takeover`.
  session: () => string | null;
  // The screen's size in the pixels input goes by, once known.
  size: () => { width: number; height: number } | null;
  send: (...events: ScreenInput[]) => void;
  // Puts text on the clipboard there.
  copy: (text: string) => void;
  // Whether what was sent has yet to be done there.
  behind: () => boolean;
  // Leaves the pointer out of the video, for this window to draw its own.
  ownCursor: () => void;
  // Stops watching, but leaves the screen the user's there if they took it
  // in this view: until `close`, or for a while (src/runtime/turns.ts).
  leave: () => void;
  close: () => void;
};

// A screen shown large covers those shown small, which stop meanwhile: the
// two would stream the same screen at two qualities.
let large = 0;
const heard = new Set<() => void>();
export const showLarge = () => {
  const count = (by: number) => {
    large += by;
    for (const listener of heard) listener();
  };
  count(1);
  return () => count(-1);
};
export const useShownLarge = () =>
  useSyncExternalStore(
    (listener) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    () => large > 0,
  );

// Another computer's screen, live in `video`: a session of its Multidesktop's,
// offered from here and answered through Multibots on that computer. The video
// is only as sharp as it is shown, and as smooth as `fps`, 0 for all it can:
// one of another rate makes Multidesktop look at the screen anew, where a
// second of the same gets no picture of a still one until it changes.
export const viewScreen = (
  hostId: string,
  video: HTMLVideoElement,
  on: {
    live: () => void;
    problem: (problem: string) => void;
    // It didn't do what the user did.
    refused?: (problem: string) => void;
    cursor?: (cursor: RemoteCursor | null) => void;
    clipboard?: () => void;
  },
  fps = 0,
): ScreenView => {
  let ended = false;
  let session: string | null = null;
  let status: Status | null = null;
  const peer = new RTCPeerConnection();
  preferCodecs(peer.addTransceiver("video", { direction: "recvonly" }));
  peer.addTransceiver("audio", { direction: "recvonly" });
  const control = peer.createDataChannel("control");
  let id = 0;
  // The video is set up anew for each of these, the last in place of those
  // before it.
  let setUp = 0;
  let playing = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, string>();
  const request = (operation: { op: string; [field: string]: unknown }) => {
    if (control.readyState !== "open") return;
    pending.set((id += 1), operation.op);
    if (operation.op === "quality" || operation.op === "stream") setUp = id;
    control.send(JSON.stringify({ id, type: "request", ...operation }));
  };
  const fail = (problem: string) => {
    if (!ended) on.problem(problem);
  };

  let scale = 1;
  let ownCursor = false;
  const setQuality = () =>
    request({ fps, local_cursor: ownCursor, op: "quality", scale });
  const fit = () => {
    if (!status || !video.clientWidth) return;
    const native = status.quality?.scale || 1;
    const wanted = Math.max(
      0.1,
      Math.min(
        1,
        (video.clientWidth * devicePixelRatio) / (status.width / native),
        (video.clientHeight * devicePixelRatio) / (status.height / native),
      ),
    );
    if (Math.abs(wanted - scale) <= 0.05) return;
    scale = wanted;
    setQuality();
  };
  let settling: ReturnType<typeof setTimeout> | undefined;
  const resized = new ResizeObserver(() => {
    clearTimeout(settling);
    settling = setTimeout(fit, 250);
  });
  resized.observe(video);

  control.onopen = () => {
    setQuality();
    request({ audio: false, op: "stream", video: true });
  };
  control.onmessage = ({ data }) => {
    if (typeof data !== "string" || ended) return;
    const said = JSON.parse(data) as Said;
    if (said.type === "status") {
      status = said;
      fit();
    } else if (said.type === "cursor") on.cursor?.(said.cursor);
    else if (said.type === "clipboard") on.clipboard?.();
    else if (said.type === "reply") {
      const asked = pending.get(said.id);
      pending.delete(said.id);
      if (said.ok) return;
      const problem = said.error ?? "The screen refused.";
      if (asked === "input" || asked === "clipboard") on.refused?.(problem);
      else if (said.id !== setUp) return;
      else if (!playing) fail(problem);
      else {
        // The video goes on as it was. A still screen gives the new one no
        // picture to start with, until it changes.
        clearTimeout(again);
        again = setTimeout(setQuality, 3000);
      }
    }
  };
  // The video element outlives this view: a retry gives it to the next one.
  const loaded = () => {
    playing = true;
    if (!ended) on.live();
  };
  peer.ontrack = ({ receiver, track }) => {
    if (track.kind !== "video") return;
    receiver.jitterBufferTarget = 0;
    video.addEventListener("loadeddata", loaded, { once: true });
    video.srcObject = new MediaStream([track]);
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "failed") fail("Can't reach the screen.");
  };
  control.onclose = () => fail("The screen closed.");
  void (async () => {
    await peer.setLocalDescription(await peer.createOffer());
    const answer = await call({
      hostId,
      sdp: peer.localDescription!.sdp,
      type: "screen.view",
    });
    if (ended) {
      void call({ hostId, session: answer.session, type: "screen.close" });
      return;
    }
    session = answer.session;
    await peer.setRemoteDescription({ sdp: answer.sdp, type: "answer" });
  })().catch((error: unknown) => fail(messageOf(error)));

  const leave = () => {
    ended = true;
    video.removeEventListener("loadeddata", loaded);
    clearTimeout(settling);
    clearTimeout(again);
    resized.disconnect();
    peer.close();
  };
  return {
    behind: () => control.bufferedAmount > 4096 || pending.size >= 16,
    close: () => {
      leave();
      if (session)
        void call({ hostId, session, type: "screen.close" }).catch(() => {});
    },
    leave,
    copy: (text) => request({ content: { text }, op: "clipboard" }),
    ownCursor: () => {
      ownCursor = true;
      setQuality();
    },
    send: (...events) => request({ events, op: "input" }),
    session: () => session,
    size: () => status?.screen ?? null,
  };
};
