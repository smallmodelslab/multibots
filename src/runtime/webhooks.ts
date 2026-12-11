import { logError } from "./log";
import { relay } from "./relay";
import {
  changeWebhook,
  makeWebhook,
  urlOf,
  viewWebhook,
  type SavedWebhook,
} from "./webhook";

// Silence this long means the connection died, as it does when the computer
// sleeps, though nothing closed it; the relay answers each ping.
const pingMs = 30_000;
const silentMs = 75_000;
// How long the relay holds a request, after which it is gone from there.
const heldMs = 7 * 24 * 60 * 60_000;

// The webhooks this server listens to: those of the routines of the bots
// it writes. A new listener at the relay replaces the one before, so the
// server that writes a bot next takes its requests from then on.
export class Webhooks {
  // What stops listening to each, by routine, and what it listens with.
  private readonly listeners = new Map<
    string,
    { as: string; stop: () => void }
  >();

  constructor(
    private readonly options: {
      // A request for a routine's webhook, named by the secret it is
      // listened with, so one for a webhook since replaced is told apart:
      // what it carried, when it came and its id at the relay, both newer
      // for each new request, and its headers, a Standard Webhooks sender's
      // signature among them, to check again. The relay holds it until this has kept it,
      // and sends it again otherwise.
      onRequest: (
        routineId: string,
        listen: string,
        body: string,
        at: number,
        id: number,
        headers: Record<string, string> | null,
      ) => Promise<void>;
      // The relay took a routine's webhook as it was saved then.
      onRegistered: (routineId: string, saved: SavedWebhook) => void;
    },
  ) {}

  readonly make = makeWebhook;
  readonly view = viewWebhook;
  readonly change = changeWebhook;

  // A deleted routine's webhook goes from the relay too, tried again while
  // the relay is busy or can't be reached, each time a little later, up to
  // an hour, while the app runs; the relay in any case forgets one nothing
  // listened to for a month.
  delete(routineId: string, saved: SavedWebhook, wait = 60_000) {
    const failed = (error: unknown, retryMs?: number) =>
      logError("webhooks", "A webhook could not be deleted at its relay.", {
        error,
        relay,
        retryMs,
        routineId,
      });
    const retry = (error: unknown) => {
      failed(error, wait);
      setTimeout(
        () => this.delete(routineId, saved, Math.min(wait * 2, 3_600_000)),
        wait,
      ).unref();
    };
    void fetch(urlOf(saved.listen), {
      headers: { authorization: `Bearer ${saved.listen}` },
      method: "DELETE",
    }).then(({ ok, status }) => {
      if (ok) return;
      const error = new Error(`The relay answered ${status}.`);
      if (status === 429 || status >= 500) retry(error);
      else failed(error);
    }, retry);
  }

  // Listens to these webhooks, by routine, and to no others; one whose
  // sender or secret changed, anew.
  listen(webhooks: Map<string, SavedWebhook>) {
    for (const [id, listener] of this.listeners)
      if (webhooks.get(id) === undefined) {
        listener.stop();
        this.listeners.delete(id);
      }
    for (const [id, saved] of webhooks) {
      const as = `${saved.listen} ${saved.sender} ${saved.secret}`;
      const listener = this.listeners.get(id);
      if (listener?.as === as) continue;
      listener?.stop();
      this.listeners.set(id, { as, stop: this.follow(id, saved) });
    }
  }

  close() {
    for (const { stop } of this.listeners.values()) stop();
    this.listeners.clear();
  }

  // Listens to a routine's webhook, which registers it as it is saved, until
  // stopped, connecting again whenever the connection drops, each time a
  // little later, up to a minute.
  private follow(routineId: string, saved: SavedWebhook) {
    let stopped = false;
    let retry: NodeJS.Timeout | undefined;
    let wait = 1000;
    let drop = () => {};
    const connect = () => {
      let socket: WebSocket;
      try {
        // Node's WebSocket takes headers, which the DOM's type knows
        // nothing of.
        socket = new WebSocket(urlOf(saved.listen).replace(/^http/, "ws"), {
          headers: {
            authorization: `Bearer ${saved.listen}`,
            "x-sender": saved.sender,
            ...(saved.secret === null ? {} : { "x-secret": saved.secret }),
          },
        } as unknown as string[]);
      } catch (error) {
        // A secret a header can't carry, saved before they were turned
        // down, never connects: the routine stays not registered.
        logError("webhooks", "A webhook's secret can't be sent to its relay.", {
          error,
          routineId,
        });
        return;
      }
      let opened = false;
      let heard = Date.now();
      const beat = setInterval(() => {
        if (Date.now() - heard > silentMs) drop();
        else if (socket.readyState === WebSocket.OPEN) socket.send("ping");
      }, pingMs);
      let dropped = false;
      drop = () => {
        if (dropped) return;
        dropped = true;
        clearInterval(beat);
        socket.close();
        if (stopped) return;
        logError(
          "webhooks",
          opened
            ? "A webhook's connection to its relay dropped."
            : "A webhook could not reach its relay.",
          { relay, retryMs: wait, routineId },
        );
        retry = setTimeout(connect, wait);
        wait = Math.min(wait * 2, 60_000);
      };
      socket.onopen = () => {
        opened = true;
        wait = 1000;
        if (!saved.registered) this.options.onRegistered(routineId, saved);
      };
      socket.onmessage = ({ data }) => {
        heard = Date.now();
        if (data !== "pong")
          void this.take(routineId, saved.listen, socket, String(data));
      };
      socket.onclose = () => drop();
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      drop();
    };
  }

  // Hands a request on, and answers it once it is kept, so the relay holds
  // it until then. One that could not be kept is handed on again, each
  // time a little later, up to five minutes, while its connection lasts
  // and the relay still holds it: the relay sends a request again only to
  // a new connection.
  private async take(
    routineId: string,
    listen: string,
    socket: WebSocket,
    data: string,
  ) {
    let request: {
      at: number;
      body: string;
      id: number;
      headers?: Record<string, string> | null;
    };
    try {
      request = JSON.parse(data) as typeof request;
    } catch (error) {
      logError("webhooks", "The relay sent what isn't a request.", {
        error,
        routineId,
      });
      return;
    }
    const { at, body, id, headers = null } = request;
    for (let wait = 15_000; ; wait = Math.min(wait * 2, 300_000))
      try {
        await this.options.onRequest(routineId, listen, body, at, id, headers);
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ ack: id }));
        return;
      } catch (error) {
        logError("webhooks", "A webhook request could not be kept.", {
          error,
          retryMs: wait,
          routineId,
        });
        await new Promise((done) => setTimeout(done, wait));
        if (socket.readyState !== WebSocket.OPEN || Date.now() > at + heldMs)
          return;
      }
  }
}
