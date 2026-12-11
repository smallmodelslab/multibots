import type { BotStatus } from "@wrkrsh/multibots-runtime";
import {
  ask,
  goneStatus,
  Unpaired,
  type FromCloud,
  type HostEvent,
  type HostInfo,
  type ToCloud,
} from "../shared/peer";
import { signedSocket } from "./signedSocket";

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
  let socket: ReturnType<typeof signedSocket> | null = null;
  let retry: NodeJS.Timeout | undefined;
  let wait = 1000;
  const send = (said: ToCloud) => socket?.send(said);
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
    let online = false;
    const opened = signedSocket(address, code, {
      onDrop: () => {
        if (socket === opened) socket = null;
        if (online) options.onOffline();
        again();
      },
      onOpen: () => {
        wait = 1000;
        online = true;
        send({ event: { host: options.self() } });
        for (const [botId, status] of options.statuses())
          send({ event: { botId, status } });
        options.onOnline(info);
      },
      onSaid: (said) => {
        const from = said as FromCloud;
        if ("event" in from) options.onEvent(from.event, from.from);
        else if ("gone" in from) options.onGone(from.gone);
        else
          void options.answer(from.path, from.body).then(
            (result) => send({ answer: from.ask, result: result ?? null }),
            (error: unknown) =>
              send({
                answer: from.ask,
                error: error instanceof Error ? error.message : String(error),
              }),
          );
      },
    });
    socket = opened;
  };

  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    socket?.close();
  };
  void connect();
  return { send: (event: HostEvent) => send({ event }), stop };
};
