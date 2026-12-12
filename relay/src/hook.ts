import { DurableObject } from "cloudflare:workers";
import { check, type Sender } from "@wrkrsh/webhooks";

import type { Env } from "./env";

// A webhook (./index.ts).

// Who calls a webhook, and their secret, null until the user gives it.
type Registered = { sender: Sender; secret: string | null };

// A cloud that writes the bot a webhook wakes (./cloud.ts), or a team bot
// (./team.ts): its id, the routine, and the secret it listens with.
export type Listener = {
  id: string;
  team?: true;
  routineId: string;
  listen: string;
};

const heldLimit = 100;
const heldBytes = 1024 * 1024;
const holdMs = 7 * 24 * 60 * 60_000;
// How long a computer that starts to listen waits for a cloud to take the
// request it is being handed.
const handOverWaitMs = 10_000;
// How long until a cloud that could not take a request is handed it again.
const againMs = 60_000;
const idleMs = 30 * 24 * 60 * 60_000;

// A request held, its headers as they are kept.
type Held = { id: number; at: number; body: string; headers: string | null };
const sent = ({ headers, ...held }: Held) => ({
  ...held,
  headers:
    headers === null
      ? null
      : (JSON.parse(headers) as { [name: string]: string }),
});

// What of a request's headers says nothing of what happened: how it came
// here, and what proves who sent it, which a bot never sees.
const unkept =
  /^(?:accept|cdn-|cf-|connection$|content-length$|host$|proxy-|svix-|true-client-ip$|via$|x-forwarded-|x-real-ip$)|(?:access|api|functions|private|subscription)-?key|auth|cookie|credential|hmac|password|secret|signature|token/;
const headerLimit = 1024;
const headersLimit = 50;

// A request's headers, kept as JSON for the routine it starts. Of a Standard
// Webhooks sender, its id, timestamp and signature too, under their standard
// names, for the computer to check the request again (Svix names them
// svix-*).
const keptHeaders = (sender: Sender, headers: Headers) => {
  const kept: Record<string, string> = Object.fromEntries(
    [...headers]
      .filter(
        ([name, value]) => !unkept.test(name) && value.length <= headerLimit,
      )
      .slice(0, headersLimit),
  );
  if (sender !== "standard") return JSON.stringify(kept);
  for (const name of ["id", "timestamp", "signature"]) {
    const value = headers.get(`webhook-${name}`) ?? headers.get(`svix-${name}`);
    if (value !== null) kept[`webhook-${name}`] = value;
  }
  return JSON.stringify(kept);
};

export class Hook extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  // The requests held, made before they are first used; a table from
  // before headers were kept gains them.
  private requests() {
    const { sql } = this.ctx.storage;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL, headers TEXT)",
    );
    if (
      !sql
        .exec<{ name: string }>("PRAGMA table_info(requests)")
        .toArray()
        .some(({ name }) => name === "headers")
    )
      sql.exec("ALTER TABLE requests ADD COLUMN headers TEXT");
    return sql;
  }

  // What has waited past its time is let go.
  private expire() {
    this.requests().exec(
      "DELETE FROM requests WHERE at < ?",
      Date.now() - holdMs,
    );
  }

  // Wakes when the oldest request held is due to go, or to hand what is held
  // to a cloud again, and when the webhook has had no listener for 30 days,
  // counted from when its last one left, or from now while one listens.
  private async schedule() {
    const { oldest } = this.requests()
      .exec<{ oldest: number | null }>("SELECT min(at) AS oldest FROM requests")
      .one();
    let since = Date.now();
    const cloud = await this.ctx.storage.get<Listener>("cloud");
    if (!cloud && !this.ctx.getWebSockets().length) {
      const left = await this.ctx.storage.get<number>("left");
      if (left !== undefined) since = left;
      else {
        // A webhook from before `left` was kept: its alarm says when its
        // listener left.
        const alarm = await this.ctx.storage.getAlarm();
        if (alarm !== null) since = Math.min(since, alarm - idleMs);
        await this.ctx.storage.put("left", since);
      }
    }
    await this.ctx.storage.setAlarm(
      Math.min(
        since + idleMs,
        oldest === null
          ? Infinity
          : cloud
            ? Date.now() + againMs
            : oldest + holdMs,
      ),
    );
  }

  // Hands a cloud listening what is held, oldest first, each let go once it
  // keeps it; a cloud that was turned off listens no more.
  private async hand() {
    for (;;) {
      const cloud = await this.ctx.storage.get<Listener>("cloud");
      const [held] = this.requests()
        .exec<Held>(
          "SELECT id, at, body, headers FROM requests ORDER BY id LIMIT 1",
        )
        .toArray();
      if (!cloud || !held) return;
      const { at, body, headers, id } = sent(held);
      const listener = cloud.team
        ? this.env.TEAMS.getByName(cloud.id)
        : this.env.CLOUDS.getByName(cloud.id);
      const took = await listener.called(cloud.routineId, cloud.listen, {
        at,
        body,
        headers,
        id,
      });
      if (took) this.requests().exec("DELETE FROM requests WHERE id = ?", id);
      else {
        await this.ctx.storage.delete("cloud");
        await this.ctx.storage.put("left", Date.now());
      }
    }
  }
  private handing: Promise<void> | null = null;
  private handOver() {
    this.handing ??= this.hand()
      // Held until the next alarm.
      .catch((error: unknown) =>
        console.error("A cloud did not take a request.", String(error)),
      )
      .finally(() => {
        this.handing = null;
      });
    return this.handing;
  }

  // A cloud listens, in place of whatever did.
  async listenFor(cloud: Listener, registered: Registered) {
    await this.ctx.storage.put({ cloud, registered });
    await this.ctx.storage.delete("left");
    for (const socket of this.ctx.getWebSockets())
      socket.close(1000, "Another listener took over.");
    this.expire();
    await this.schedule();
    this.ctx.waitUntil(this.handOver());
  }

  // A sender's request, its headers as entries.
  async post(
    headers: [string, string][],
    body: string,
  ): Promise<{ status: number; text?: string }> {
    const registered = await this.ctx.storage.get<Registered>("registered");
    if (!registered) return { status: 404 };
    const checked = await check(
      registered.sender,
      registered.secret,
      new Headers(headers),
      body,
    );
    if (checked === "refuse") return { status: 401 };
    if (checked !== "take") return { status: 200, text: checked.answer };
    const sql = this.requests();
    this.expire();
    const { bytes, held } = sql
      .exec<{ bytes: number; held: number }>(
        "SELECT count(*) AS held, coalesce(sum(length(CAST(body AS BLOB)) + coalesce(length(headers), 0)), 0) AS bytes FROM requests",
      )
      .one();
    if (
      held >= heldLimit ||
      bytes + new TextEncoder().encode(body).byteLength > heldBytes
    )
      return { status: 429 };
    const at = Date.now();
    const kept = keptHeaders(registered.sender, new Headers(headers));
    const { id } = sql
      .exec<{ id: number }>(
        "INSERT INTO requests (at, body, headers) VALUES (?, ?, ?) RETURNING id",
        at,
        body,
        kept,
      )
      .one();
    const request = JSON.stringify(sent({ at, body, headers: kept, id }));
    for (const socket of this.ctx.getWebSockets()) socket.send(request);
    await this.schedule();
    this.ctx.waitUntil(this.handOver());
    return { status: 202 };
  }

  // A listener, whose secret the Worker checked; it brings the sender and
  // the sender's secret.
  override async fetch(request: Request) {
    const sql = this.requests();
    await this.ctx.storage.put("registered", {
      secret: request.headers.get("x-secret"),
      sender: request.headers.get("x-sender") as Sender,
    } satisfies Registered);
    await this.ctx.storage.delete("cloud");
    // A request the cloud is being handed now is its own once it takes it,
    // so it isn't sent here too: this waits for that, a while at most, as a
    // cloud may not answer. A cloud that listened meanwhile came later, and
    // listens in this one's place.
    const until = Date.now() + handOverWaitMs;
    while (this.handing && Date.now() < until)
      await Promise.race([
        this.handing,
        new Promise((done) => setTimeout(done, until - Date.now())),
      ]);
    if (await this.ctx.storage.get("cloud"))
      return new Response("Another listener took over.", { status: 409 });
    for (const socket of this.ctx.getWebSockets())
      socket.close(1000, "Another listener took over.");
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    this.expire();
    for (const held of sql.exec<Held>(
      "SELECT id, at, body, headers FROM requests ORDER BY id",
    ))
      server.send(JSON.stringify(sent(held)));
    await this.ctx.storage.delete("left");
    await this.schedule();
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(_socket: WebSocket, message: string | ArrayBuffer) {
    try {
      const { ack } = JSON.parse(String(message)) as { ack?: unknown };
      if (typeof ack === "number")
        this.ctx.storage.sql.exec("DELETE FROM requests WHERE id = ?", ack);
    } catch {
      // Not an answer.
    }
  }

  // A webhook is kept 30 days from when its listener left.
  override async webSocketClose(socket: WebSocket) {
    if (!(await this.ctx.storage.get("registered"))) return;
    if (
      !(await this.ctx.storage.get("cloud")) &&
      !this.ctx.getWebSockets().some((each) => each !== socket)
    )
      await this.ctx.storage.put("left", Date.now());
    await this.schedule();
  }

  override async webSocketError(socket: WebSocket) {
    await this.webSocketClose(socket);
  }

  // Lets go of what waited 7 days, and of the whole webhook once nothing
  // listened to it for 30, as a webhook from before `left` was kept, whose
  // alarm was set for then.
  override async alarm() {
    await this.handOver();
    const left = await this.ctx.storage.get<number>("left");
    if (
      !(await this.ctx.storage.get("cloud")) &&
      !this.ctx.getWebSockets().length &&
      Date.now() >= (left ?? 0) + idleMs
    ) {
      await this.ctx.storage.deleteAll();
      return;
    }
    this.expire();
    await this.schedule();
  }

  async forget() {
    for (const socket of this.ctx.getWebSockets())
      socket.close(1000, "This webhook was deleted.");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
