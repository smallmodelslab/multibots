import type { BotStatus } from "@wrkrsh/multibots-runtime";
import {
  ask,
  beat,
  beatMs,
  goneStatus,
  signRequest,
  silentMs,
  Unpaired,
  urlOf,
  type FromCloud,
  type HostEvent,
  type HostInfo,
  type ToCloud,
} from "../shared/peer";

// This computer's connection to the user's Multibots Cloud
// (src/shared/peer.ts), kept open until stopped, connecting again whenever it
// drops, each time a little later, up to a minute.
export const linkCloud = (
  address: string,
  code: string,
  options: {
    self: () => HostInfo;
    statuses: () => [string, BotStatus][];
    // What the cloud asks this computer, as another computer would.
    answer: (path: string, body: unknown) => Promise<unknown>;
    onOnline: (cloud: HostInfo) => void;
    onOffline: () => void;
    onEvent: (event: HostEvent, from: string) => void;
    onGone: (hostId: string) => void;
    // The cloud was turned off.
    onOff: () => void;
  },
) => {
  let stopped = false;
  let socket: WebSocket | null = null;
  let retry: NodeJS.Timeout | undefined;
  let wait = 1000;
  const send = (said: ToCloud) => {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(said));
  };
  const again = () => {
    if (stopped) return;
    retry = setTimeout(() => void connect(), wait);
    wait = Math.min(wait * 2, 60_000);
  };
  const off = () => {
    stop();
    options.onOff();
  };

  const connect = async () => {
    let info: HostInfo;
    try {
      const answer = await ask(address, code, "", {
        signal: AbortSignal.timeout(15_000),
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          if (response.status === goneStatus) off();
          return response;
        },
      });
      if (!answer.ok) throw new Error(`The cloud answered ${answer.status}.`);
      info = (await answer.json()) as HostInfo;
    } catch (error) {
      // Another computer gave it a new code: this one waits for the user to
      // pair it again, looking now and then.
      if (error instanceof Unpaired) wait = 60_000;
      return again();
    }
    if (stopped) return;
    const at = String(Date.now());
    const path = "/openbots/link";
    // Node's and Bun's WebSocket take headers, which the DOM's type knows
    // nothing of.
    const opened = new WebSocket(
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
    socket = opened;
    let online = false;
    let heard = Date.now();
    const beats = setInterval(() => {
      if (Date.now() - heard > silentMs) drop();
      else if (opened.readyState === WebSocket.OPEN) opened.send(beat.ask);
    }, beatMs);
    let dropped = false;
    const drop = () => {
      if (dropped) return;
      dropped = true;
      clearInterval(beats);
      opened.close();
      if (socket === opened) socket = null;
      if (online) options.onOffline();
      again();
    };
    opened.onopen = () => {
      wait = 1000;
      online = true;
      send({ event: { host: options.self() } });
      for (const [botId, status] of options.statuses())
        send({ event: { botId, status } });
      options.onOnline(info);
    };
    opened.onmessage = ({ data }) => {
      heard = Date.now();
      if (data === beat.answer) return;
      const said = JSON.parse(String(data)) as FromCloud;
      if ("event" in said) options.onEvent(said.event, said.from);
      else if ("gone" in said) options.onGone(said.gone);
      else
        void options.answer(said.path, said.body).then(
          (result) => send({ answer: said.ask, result: result ?? null }),
          (error: unknown) =>
            send({
              answer: said.ask,
              error: error instanceof Error ? error.message : String(error),
            }),
        );
    };
    opened.onerror = () => drop();
    opened.onclose = () => drop();
  };

  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    socket?.close();
  };
  void connect();
  return { send: (event: HostEvent) => send({ event }), stop };
};
