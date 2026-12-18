import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { isIP } from "node:net";

import {
  ask,
  askAt,
  codeFrom,
  codeLength,
  defaultPort,
  formatCode,
  isCloud,
  normalizeCode,
  proofOf,
  readEvents,
  signRequest,
  silentMs,
  skewMs,
  Unpaired,
  userHeaders,
  type HostEvent,
  type HostInfo as Info,
} from "../shared/peer";
import {
  uploadLimits,
  type RuntimeState,
  type Change,
  type BotStatus,
  type Command,
  type Host,
} from "@wrkrsh/multibots-runtime";
import type { Copy, Manifests } from "./replica";
import { linkCloud } from "./cloudLink";
import { relay } from "./relay";
import { readSealed, removeSealed, writeSealed } from "./seal";

// Multibots on the user's other computers, found and reached over their
// tailnet: nothing on the internet between them. Each client listens on its
// own tailnet address and answers only the computers of the same Tailscale
// user, whose addresses Tailscale vouches for. A tagged device keeps the ID
// of the user who made it but belongs to its tags, such as a shared server,
// so it is not the user's. Of those, it answers only the clients that hold
// its pairing code (src/shared/peer.ts), and it reaches only those. A client
// asks the servers about the bots, and hears what changes on their events
// streams; the servers send each other their copies of the bots
// (src/runtime/replica.ts), and what a bot one of them writes is doing.
//
// The user's Multibots Cloud, once they turn it on, is one more server, over
// the internet, with the same code; and through it computers reach each other
// where the tailnet doesn't.

type Status = {
  BackendState: string;
  Self: { HostName: string; TailscaleIPs: string[] | null; UserID: number };
  Peer?: Record<
    string,
    {
      HostName: string;
      TailscaleIPs: string[] | null;
      UserID: number;
      Online: boolean;
      Tags?: string[];
    }
  >;
};

// The CLI is on the PATH only when the user put it there; each platform's
// app keeps one of its own.
const tailscaleCommands =
  process.platform === "darwin"
    ? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
    : process.platform === "win32"
      ? ["tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"]
      : ["tailscale"];

export const tailscaleStatus = async (
  commands = tailscaleCommands,
): Promise<Status | "missing"> => {
  for (const command of commands) {
    const output = await new Promise<string | null>((done) =>
      execFile(
        command,
        ["status", "--json"],
        {
          // Without a terminal, the Mac app can start its GUI instead of the CLI.
          env:
            process.platform === "darwin"
              ? { ...process.env, TAILSCALE_BE_CLI: "1" }
              : process.env,
          maxBuffer: 64 * 1024 * 1024,
          timeout: 10_000,
          windowsHide: true,
        },
        (error, stdout) => done(error && !stdout ? null : stdout),
      ),
    );
    if (!output) continue;
    try {
      const status = JSON.parse(output) as Status;
      if (status?.BackendState) return status;
    } catch {
      // A broken wrapper on PATH can print a diagnostic instead of JSON.
    }
  }
  return "missing";
};

const ipv4 = (ips: string[] | null) =>
  ips?.find((ip) => isIP(ip) === 4) ?? null;

// Decoded once it is all in, so no character is split between pieces and
// the body is the text that was signed.
const readBody = (request: IncomingMessage, limit: number) =>
  new Promise<string>((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) request.destroy(new Error("Too large."));
    });
    request.on("end", () => done(Buffer.concat(chunks).toString()));
    request.on("error", fail);
  });

type Peer = {
  info: Info;
  // Where it is asked: its own address, or at the cloud that reaches it.
  address: string;
  at: string;
  stop: AbortController;
};

export class Peers {
  private readonly peers = new Map<string, Peer>();
  // The user's computers the cloud reaches, asked through it while this one
  // doesn't reach them itself.
  private readonly through = new Map<string, Peer>();
  // The user's Multibots Cloud.
  private cloud: {
    address: string;
    link: ReturnType<typeof linkCloud> | null;
    // Its host's id, while it is online.
    id: string | null;
  } | null = null;
  private readonly subscribers = new Set<ServerResponse>();
  private readonly connecting = new Set<string>();
  // The user's computers whose Multibots holds another code, by address.
  private readonly unpaired = new Map<string, string>();
  // The user's tailnet addresses, this computer's included.
  private allowed = new Set<string>();
  private code = "";
  private server: Server | null = null;
  private listening: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  tailscale: RuntimeState["tailscale"] = "stopped";

  constructor(
    private readonly options: {
      // Where the pairing code is kept, sealed, and the cloud's address.
      file: string;
      cloudFile: string;
      port: number;
      self: () => Info;
      // What another of the user's computers asks, or their cloud
      // (src/runtime/route.ts).
      answer: (path: string, body: unknown) => Promise<unknown>;
      onHosts: () => void;
      onChange: (change: Change, from: string, status?: BotStatus) => void;
      // What the bots this server writes are doing, those doing anything.
      statuses: () => [string, BotStatus][];
    },
  ) {}

  // The first launch makes a code of its own.
  async load() {
    const saved = await readSealed<{ code: string }>(this.options.file);
    if (saved) this.code = saved.code;
    else await this.pair(null);
    const cloud = await readSealed<{ address: string }>(this.options.cloudFile);
    if (cloud) this.cloud = { address: cloud.address, id: null, link: null };
  }

  cloudState(): RuntimeState["cloud"] {
    return !this.cloud ? "off" : this.cloud.id ? "online" : "offline";
  }

  cloudAddress() {
    return this.cloud?.address;
  }

  // Says to the relay that the user asks, by their cloud.
  asUser(request: { method: string; path: string }) {
    return this.cloud
      ? userHeaders(this.cloud.address, this.code, request)
      : null;
  }

  // Turns the user's cloud on; every computer that holds the pairing code
  // reaches it then.
  async turnOnCloud(invite: string, key: string, timeZone: string) {
    const answer = await fetch(`${relay}/cloud`, {
      body: JSON.stringify({ code: this.code, invite, key, timeZone }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    const said = (await answer?.json().catch(() => null)) as {
      address?: string;
      error?: string;
    } | null;
    if (!said?.address)
      throw new Error(said?.error ?? "Multibots Cloud can't be reached.");
    await this.setCloud(said.address);
  }

  // Gives the cloud another key for its bots to run on.
  async changeCloudKey(key: string) {
    if (!this.cloud) throw new Error("Multibots Cloud is off.");
    await askAt(this.cloud.address, this.code, "/key", { key });
  }

  // Settles once another server has every bot, and the cloud keeps nothing.
  async turnOffCloud() {
    if (!this.cloud) return;
    const { address } = this.cloud;
    try {
      await askAt(address, this.code, "/off", {});
    } catch (error) {
      // Turned off from another computer meanwhile.
      if (this.cloud?.address === address) throw error;
    }
    await this.forgetCloud(address);
  }

  private async setCloud(address: string) {
    if (this.cloud?.address === address) return;
    this.cloud?.link?.stop();
    this.unlinked();
    this.cloud = { address, id: null, link: null };
    await writeSealed(this.options.cloudFile, { address });
    this.follow();
    this.options.onHosts();
    // The others reached already hear of it too.
    this.hostChanged();
  }

  private async forgetCloud(address: string) {
    if (this.cloud?.address !== address) return;
    this.cloud.link?.stop();
    this.unlinked();
    this.cloud = null;
    await removeSealed(this.options.cloudFile);
    this.options.onHosts();
  }

  // Reaches the cloud, until it is turned off or the code changes.
  private follow() {
    const { cloud, code } = this;
    if (!cloud || !this.timer) return;
    const { address } = cloud;
    cloud.link?.stop();
    const current = () => this.cloud === cloud && this.code === code;
    cloud.link = linkCloud(address, code, {
      answer: (path, body) => this.options.answer(path, body),
      onEvent: (event, from) => {
        if (!current()) return;
        if (!("host" in event)) {
          // One this computer reaches itself says so itself.
          if (!this.peers.has(from) || from === cloud.id)
            this.heard(from, event);
          return;
        }
        const known = from === cloud.id ? this.peers : this.through;
        const peer = known.get(from);
        if (peer) peer.info = event.host;
        else if (from !== cloud.id)
          known.set(from, {
            address,
            at: `/to/${from}`,
            info: event.host,
            stop: new AbortController(),
          });
        this.options.onHosts();
        if (!peer) this.options.onChange({ botId: null }, from);
      },
      onGone: (hostId) => {
        this.through.get(hostId)?.stop.abort();
        if (this.through.delete(hostId)) this.options.onHosts();
      },
      onOff: () => void this.forgetCloud(address),
      onOffline: () => {
        if (!current()) return;
        this.unlinked();
        this.options.onHosts();
      },
      onOnline: (info) => {
        if (!current()) return;
        cloud.id = info.id;
        this.peers.set(info.id, {
          address,
          at: "",
          info,
          stop: new AbortController(),
        });
        this.options.onHosts();
        this.options.onChange({ botId: null }, info.id);
      },
      self: this.options.self,
      statuses: this.options.statuses,
    });
  }

  // The cloud is out of reach, and what is reached through it with it.
  private unlinked() {
    for (const peer of this.through.values()) peer.stop.abort();
    this.through.clear();
    if (!this.cloud?.id) return;
    this.peers.get(this.cloud.id)?.stop.abort();
    this.peers.delete(this.cloud.id);
    this.cloud.id = null;
  }

  pairing(): RuntimeState["pairing"] {
    return {
      code: formatCode(this.code) ?? "",
      unpaired: [...new Set(this.unpaired.values())],
    };
  }

  // Takes another computer's code, or makes a new one. The clients that
  // held the old one are cut off, and those that hold the new one are
  // found again.
  async pair(typed: string | null) {
    const code =
      typed === null ? codeFrom(randomBytes(codeLength)) : normalizeCode(typed);
    if (code.length !== codeLength)
      throw new Error("A pairing code has 20 letters and digits.");
    // The cloud takes the new code too, unless another computer gave it one
    // already; one that can't be told would be out of reach for good.
    if (this.cloud && code !== this.code)
      await askAt(this.cloud.address, this.code, "/code", { code }).catch(
        (error: unknown) => {
          if (error instanceof Unpaired) return;
          throw new Error(
            "Multibots Cloud can't be reached to take the new code. Try again once it is online, or turn it off.",
          );
        },
      );
    await writeSealed(this.options.file, { code });
    this.code = code;
    for (const peer of this.peers.values()) peer.stop.abort();
    this.unlinked();
    this.peers.clear();
    for (const response of this.subscribers) response.end();
    this.subscribers.clear();
    this.unpaired.clear();
    this.options.onHosts();
    this.follow();
    if (this.timer) void this.discover();
  }

  // Settles once the computers online are first found.
  async start() {
    this.timer = setInterval(() => void this.discover(), 30_000);
    this.follow();
    await this.discover();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.cloud?.link?.stop();
    for (const peer of this.peers.values()) peer.stop.abort();
    for (const response of this.subscribers) response.end();
    this.server?.close();
  }

  hosts(): Host[] {
    return this.reached().map(({ info }) => ({
      ...info,
      online: true,
      self: false,
    }));
  }

  // The others online, each as it is asked.
  private reached() {
    return [...new Map([...this.through, ...this.peers]).values()];
  }

  // The other servers online.
  servers() {
    return this.reached()
      .filter(({ info }) => info.server)
      .map(({ info }) => info);
  }

  private async discover() {
    const status = await tailscaleStatus().catch(() => "missing" as const);
    const state =
      status === "missing"
        ? "missing"
        : status.BackendState === "Running"
          ? "running"
          : "stopped";
    if (state !== this.tailscale) {
      this.tailscale = state;
      this.options.onHosts();
    }
    if (status === "missing" || state !== "running") return;
    const own = ipv4(status.Self.TailscaleIPs);
    const mine = Object.values(status.Peer ?? {}).filter(
      (peer) => peer.UserID === status.Self.UserID && !peer.Tags?.length,
    );
    this.allowed = new Set(
      [status.Self, ...mine].flatMap((peer) => peer.TailscaleIPs ?? []),
    );
    if (own) this.listen(own);
    const known = new Set([...this.peers.values()].map((peer) => peer.address));
    const candidates = [status.Self, ...mine.filter((peer) => peer.Online)]
      .map((peer) => ({ ip: ipv4(peer.TailscaleIPs), name: peer.HostName }))
      .filter((peer): peer is { ip: string; name: string } => Boolean(peer.ip))
      .map((peer) => ({ ...peer, address: `${peer.ip}:${defaultPort}` }))
      .filter((peer) => !known.has(peer.address));
    for (const address of this.unpaired.keys())
      if (!candidates.some((peer) => peer.address === address))
        this.unpaired.delete(address);
    await Promise.all([
      ...candidates.map((peer) => this.connect(peer.address, peer.name)),
      ...[...this.peers.values()]
        .filter(({ address }) => !isCloud(address))
        .map(({ address }) => this.reachThrough(address)),
    ]);
  }

  // The computers the one at `address` reaches that Tailscale does not
  // name, such as another client on one computer.
  private async reachThrough(address: string) {
    const own = `${this.listening}:${this.options.port}`;
    const addresses = await askAt<string[]>(address, this.code, "/peers").catch(
      () => [],
    );
    await Promise.all(
      addresses
        .filter((each) => each !== own)
        .map((each) => this.connect(each)),
    );
  }

  private listen(ip: string) {
    if (this.listening === ip) return;
    this.server?.close();
    this.listening = ip;
    this.server = createServer(
      (request, response) => void this.serve(request, response),
    );
    this.server.on("error", (error) => {
      console.error("Multibots could not listen on the tailnet:", error);
      this.listening = null;
    });
    this.server.listen(this.options.port, ip);
  }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    const from = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const address = `${this.listening}:${this.options.port}`;
    if (!this.allowed.has(from) || request.headers.host !== address) {
      response.writeHead(403).end();
      return;
    }
    const json = (status: number, body: unknown) => {
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    };
    try {
      // A call carries at most a message's files, in base64.
      const body =
        request.method === "POST"
          ? await readBody(
              request,
              uploadLimits.count * uploadLimits.bytes * 1.4,
            )
          : "";
      const at = String(request.headers["x-openbots-at"]);
      const given = Buffer.from(
        String(request.headers["x-openbots-signature"] ?? ""),
      );
      const signature = signRequest(this.code, {
        address,
        at,
        body,
        method: request.method ?? "",
        path: request.url ?? "",
      });
      if (
        !(Math.abs(Date.now() - Number(at)) <= skewMs) ||
        given.length !== signature.length ||
        !timingSafeEqual(given, Buffer.from(signature))
      ) {
        response.writeHead(401).end();
        return;
      }
      response.setHeader("x-openbots-proof", proofOf(this.code, signature));
      if (request.method === "GET" && request.url === "/openbots") {
        json(200, this.options.self());
      } else if (
        request.method === "GET" &&
        request.url === "/openbots/events"
      ) {
        response.writeHead(200, {
          "cache-control": "no-store",
          "content-type": "text/event-stream",
        });
        response.write(": open\n\n");
        // What the bots this server writes are doing now.
        for (const [botId, status] of this.options.statuses())
          response.write(`data: ${JSON.stringify({ botId, status })}\n\n`);
        this.subscribers.add(response);
        const beat = setInterval(() => response.write(": beat\n\n"), 25_000);
        request.on("close", () => {
          clearInterval(beat);
          this.subscribers.delete(response);
        });
      } else if (
        request.method === "GET" &&
        request.url === "/openbots/peers"
      ) {
        // The user's other computers this one reaches, for a phone, or
        // another client on this computer, that knows only this one.
        json(200, {
          result: [...this.peers.values()]
            .map((peer) => peer.address)
            .filter((each) => !isCloud(each)),
        });
      } else if (
        request.method === "POST" &&
        request.url === "/openbots/hello"
      ) {
        // The caller found this computer: this one connects back.
        const { port } = JSON.parse(body) as { port: number };
        void this.connect(`${from}:${Number(port)}`);
        json(200, null);
      } else if (
        request.method === "POST" ||
        request.url === "/openbots/manifest"
      ) {
        const result = await this.options.answer(
          (request.url ?? "").replace(/^\/openbots/, ""),
          body ? JSON.parse(body) : undefined,
        );
        json(200, { result: result ?? null });
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      json(500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // `name` is the computer's on the tailnet, shown while its Multibots
  // holds another code.
  private async connect(address: string, name = address) {
    if (
      this.connecting.has(address) ||
      [...this.peers.values()].some((peer) => peer.address === address)
    )
      return;
    this.connecting.add(address);
    const code = this.code;
    const stop = new AbortController();
    try {
      const response = await ask(address, code, "", {
        signal: AbortSignal.timeout(3000),
      });
      if (this.unpaired.delete(address)) this.options.onHosts();
      if (!response.ok) return;
      const info = (await response.json()) as Info;
      if (info.id === this.options.self().id || this.peers.has(info.id)) return;
      // A peer that never answers with its events doesn't hold startup.
      const late = setTimeout(() => stop.abort(), 5000);
      const events = await ask(address, code, "/events", {
        signal: stop.signal,
      }).finally(() => clearTimeout(late));
      if (!events.ok || !events.body || code !== this.code) {
        stop.abort();
        return;
      }
      const peer = { address, at: "", info, stop };
      this.peers.set(info.id, peer);
      this.adopt(info);
      this.options.onHosts();
      // What changed while it was away is read anew.
      this.options.onChange({ botId: null }, info.id);
      void ask(address, code, "/hello", {
        body: JSON.stringify({ port: this.options.port }),
      }).catch(() => {});
      void this.listenTo(info.id, peer, events.body);
      await this.reachThrough(address);
    } catch (error) {
      stop.abort();
      if (error instanceof Unpaired && code === this.code) {
        this.unpaired.set(address, name);
        this.options.onHosts();
      }
      // Otherwise out of reach for now.
    } finally {
      this.connecting.delete(address);
    }
  }

  // A peer's events, until it goes away or the code changes.
  private async listenTo(
    hostId: string,
    peer: Peer,
    body: ReadableStream<Uint8Array>,
  ) {
    // A stream that says nothing, not even its heartbeat, for this long went
    // away without closing, as when its computer slept.
    let silence = setTimeout(() => peer.stop.abort(), silentMs);
    await readEvents(
      body,
      (event) => {
        if ("host" in event) {
          peer.info = event.host;
          this.adopt(event.host);
          this.options.onHosts();
        } else this.heard(hostId, event);
      },
      () => {
        clearTimeout(silence);
        silence = setTimeout(() => peer.stop.abort(), silentMs);
      },
    ).catch(() => {
      // Gone: it closed, slept or left the tailnet.
    });
    clearTimeout(silence);
    peer.stop.abort();
    if (this.peers.get(hostId) !== peer) return;
    this.peers.delete(hostId);
    this.options.onHosts();
  }

  // A bot changed on another computer.
  private heard(from: string, event: Exclude<HostEvent, { host: Info }>) {
    this.options.onChange(
      {
        botId: event.botId,
        ...(event.whiteboard && { whiteboard: true }),
        ...(event.feature && { feature: event.feature }),
      },
      from,
      event.status,
    );
  }

  // The user's cloud, turned on from another computer.
  private adopt({ cloudAddress }: Info) {
    if (cloudAddress && !this.cloud) void this.setCloud(cloudAddress);
  }

  private send(event: HostEvent) {
    this.cloud?.link?.send(event);
    for (const response of this.subscribers)
      response.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  // Tells the peers a bot changed, or only its whiteboard, or which there
  // are; or what this server is doing with a bot it writes.
  changed(
    botId: string | null,
    extra?: { whiteboard?: true; status?: BotStatus; feature?: string },
  ) {
    this.send({ botId, ...extra });
  }

  // Tells the peers this computer changed, such as its ChatGPT sign-in.
  hostChanged() {
    this.send({ host: this.options.self() });
  }

  private peer(hostId: string) {
    const peer = this.peers.get(hostId) ?? this.through.get(hostId);
    if (!peer) throw new Error("That computer is offline.");
    return peer;
  }

  private ask<T>(
    hostId: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ) {
    const { address, at } = this.peer(hostId);
    return askAt<T>(address, this.code, `${at}${path}`, body, signal);
  }

  // A request to a server ends once it has taken this long, or the server
  // went away.
  private deadline(hostId: string, ms: number) {
    return AbortSignal.any([
      this.peer(hostId).stop.signal,
      AbortSignal.timeout(ms),
    ]);
  }

  // A request to a server that ends when the server goes away, saying so.
  private untilGone(hostId: string, path: string, body: unknown) {
    const { stop } = this.peer(hostId);
    return this.ask(hostId, path, body, stop.signal).catch((error: unknown) => {
      throw stop.signal.aborted
        ? new Error("That computer went offline.")
        : error;
    });
  }

  // Asks a server, which hands it to the one writing the bot.
  call(hostId: string, command: Command) {
    return this.untilGone(hostId, "/call", command);
  }

  // Hands a command to the server writing its bot, to be handled there.
  handOn(hostId: string, command: Command) {
    return this.untilGone(hostId, "/here", command);
  }

  manifest(hostId: string) {
    return this.ask<Manifests>(
      hostId,
      "/manifest",
      undefined,
      this.deadline(hostId, 60_000),
    );
  }

  copy(hostId: string, botId: string, path: string) {
    return this.ask<Copy | null>(
      hostId,
      "/copy",
      { botId, path },
      this.deadline(hostId, 300_000),
    );
  }

  async replicate(hostId: string, copy: Copy, signal: AbortSignal) {
    await this.ask(
      hostId,
      "/replicate",
      copy,
      AbortSignal.any([signal, this.deadline(hostId, 300_000)]),
    );
  }
}
