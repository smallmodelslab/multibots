import { beat, beatMs, signRequest, silentMs, urlOf } from "../shared/peer";

// A WebSocket to something of Multibots' on the internet at `address`, signed
// as any request to it is (src/shared/peer.ts), and dropped once it closes or
// goes quiet, as when this computer slept.
export const signedSocket = (
  address: string,
  code: string,
  options: {
    onOpen?: () => void;
    onSaid: (said: unknown) => void;
    // Once, opened or not.
    onDrop: () => void;
  },
) => {
  const at = String(Date.now());
  const path = "/openbots/link";
  // Node's and Bun's WebSocket take headers, which the DOM's type knows
  // nothing of.
  const socket = new WebSocket(
    `${urlOf(address).replace(/^http/, "ws")}${path}`,
    {
      headers: {
        "x-openbots-at": at,
        "x-openbots-signature": signRequest(code, {
          address,
          at,
          body: "",
          method: "GET",
          path,
        }),
      },
    } as unknown as string[],
  );
  let heard = Date.now();
  const beats = setInterval(() => {
    if (Date.now() - heard > silentMs) drop();
    else if (socket.readyState === WebSocket.OPEN) socket.send(beat.ask);
  }, beatMs);
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    clearInterval(beats);
    socket.close();
    options.onDrop();
  };
  socket.onopen = () => options.onOpen?.();
  socket.onmessage = ({ data }) => {
    heard = Date.now();
    if (data !== beat.answer) options.onSaid(JSON.parse(String(data)));
  };
  socket.onerror = drop;
  socket.onclose = drop;
  return {
    close: () => socket.close(),
    send: (said: unknown) => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(said));
    },
  };
};
