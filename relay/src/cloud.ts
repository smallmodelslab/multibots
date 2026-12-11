import { DurableObject } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";

import {
  featuresName,
  looksName,
  protocol,
  type BotStatus,
  type Command,
  type RunsOn,
} from "@wrkrsh/multibots-runtime";
import { Bots } from "../../src/runtime/bots";
import { checkKey, claudeModel } from "../../src/runtime/claude";
import { features } from "../../src/runtime/features/index";
import {
  largestFile,
  Replica,
  type Copy,
  type Manifests,
} from "../../src/runtime/replica";
import { answerer, router } from "../../src/runtime/route";
import { openWith, sealWith } from "../../src/runtime/sealed";
import {
  changeWebhook,
  hookId,
  makeWebhook,
  viewWebhook,
  type SavedWebhook,
} from "../../src/runtime/webhook";
import {
  beat,
  goneStatus,
  proofOf,
  signRequest,
  skewMs,
  urlOf,
  type FromCloud,
  type HostEvent,
  type HostInfo,
  type ToCloud,
} from "../../src/shared/peer";
import { storedDisk } from "./disk";
import type { Env } from "./env";
import worker from "./index";
import { endSandbox, sandboxShell } from "./shell";

// Multibots Cloud: a Multibots server on the internet, one Durable Object for
// each user's. It runs the runtime's own code, keeping a copy of every bot as
// any of the user's servers does (src/runtime/replica.ts), and runs them on
// Claude with the user's Anthropic API key. It is asked as a computer is, at
// its own address, with requests signed with the user's pairing code
// (src/shared/peer.ts); each computer keeps a WebSocket open to it, down which
// it asks them, as it can't reach one otherwise.
//
// Nothing runs while nothing happens: a request, a message from a computer or
// an alarm wakes it, when a routine is due or while it runs a bot, and it
// keeps everything in its storage, so one that is stopped, as for a new
// release, goes on from a run's last step. A shell command runs in a sandbox
// of the user's own (./shell.ts), which starts when one is.

// What it was turned on with, sealed.
type Setup = { code: string; key: string; timeZone: string };
// What it needs to answer for itself: its id and address.
type Place = { id: string; address: string };

// What it says it can do (`Host.can`).
const canDo = [
  featuresName,
  looksName,
  ...features.map((feature) => feature.name),
];
const home = "/home/user/bots";
// An object has 128 MB of memory, and a file crosses it several times over,
// in base64.
const largest = 10 * 1024 * 1024;
// How long a computer may say nothing, its beats every 25 seconds included.
const quietMs = 75_000;

const name = "Multibots Cloud";

type Link = { socket: WebSocket; info: HostInfo };
type Attached = { hostId: string; since: number };

const json = (status: number, body: unknown, proof?: string) =>
  Response.json(body, {
    headers: proof ? { "x-openbots-proof": proof } : {},
    status,
  });
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class Cloud extends DurableObject<Env> {
  private server: ReturnType<Cloud["serve"]> | null = null;
  private readonly links = new Map<string, Link>();
  // What computers were asked, until they answer.
  private readonly asked = new Map<
    number,
    {
      hostId: string;
      settle: (said: Extract<ToCloud, { answer: number }>) => void;
    }
  >();
  private asks = 0;
  private scheduling = false;
  // It is being turned off: no server any more, it takes no copies, so no
  // computer lets its own go for those here.
  private leaving = false;
  // What turns it on or off, or changes what it was turned on with, one at a
  // time.
  private turn: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(beat.ask, beat.answer),
    );
    void ctx.blockConcurrencyWhile(async () => {
      const place = await ctx.storage.get<Place>("place");
      const sealed = await ctx.storage.get<Uint8Array>("setup");
      if (!place || !sealed) return;
      for (const socket of ctx.getWebSockets()) {
        const { hostId } = socket.deserializeAttachment() as Attached;
        const info = await ctx.storage.get<HostInfo>(`host ${hostId}`);
        if (info) this.links.set(hostId, { info, socket });
      }
      await this.open(
        place,
        JSON.parse(openWith(this.sealing(), Buffer.from(sealed))) as Setup,
      );
    });
  }

  private sealing() {
    return Buffer.from(this.env.CLOUD_KEY ?? "", "hex");
  }

  // Serves from what is stored. What a server that stopped without a word had
  // under way, it first takes from the computers as they have it now.
  private async open(place: Place, setup: Setup) {
    const server = this.serve(place, setup);
    this.server = server;
    await server.replica.load();
    await server.bots.load();
    if (!(await this.ctx.storage.get("unsettled"))) return server.begin([]);
    void server.begin([...this.links.keys()]);
  }

  // The runtime of this cloud.
  private serve(place: Place, setup: Setup) {
    const disk = storedDisk(this.ctx.storage, this.sealing());
    const failed = (what: string, error: unknown) =>
      console.error(what, messageOf(error));
    const self = (): HostInfo => ({
      can: canDo,
      cloud: true,
      id: place.id,
      largest,
      model: "Claude Opus 5.5",
      name,
      os: "Cloud",
      protocol,
      running: bots.running(),
      screen: null,
      server: !this.leaving,
      voice: null,
    });
    const peers = {
      call: (hostId: string, command: Command) =>
        this.ask(hostId, "/call", command),
      handOn: (hostId: string, command: Command) =>
        this.ask(hostId, "/here", command),
      servers: () =>
        [...this.links.values()]
          .map(({ info }) => info)
          .filter(({ server }) => server),
    };
    const replica: Replica = new Replica({
      dir: home,
      disk,
      fetch: (hostId, botId, path) =>
        this.ask<Copy | null>(hostId, "/copy", { botId, largest, path }),
      hostId: place.id,
      largest: (hostId) => (hostId === place.id ? largest : largestFile),
      manifest: (hostId) => this.ask<Manifests>(hostId, "/manifest"),
      merge: (path, older, newer) => bots.merge(path, older, newer),
      onApplied: (botId, path) => bots.applied(botId, path),
      onBehind: (_hostId, error) =>
        failed("Could not catch up with a computer.", error),
      send: (hostId, copy, signal) =>
        this.ask(hostId, "/replicate", copy, signal),
      servers: () => peers.servers().map(({ id }) => id),
    });
    const bots: Bots = new Bots({
      analytics: {
        capture: () => {},
        captureError: () => {},
      },
      ask: (command) => route(command),
      browser: {
        send: () => Promise.reject(new Error("There is no Chrome here.")),
        state: () => ({ connected: false, setUp: false }),
      },
      chatgpt: {
        state: () => ({ email: null, pending: null, signedIn: false }),
        voiceCall: () =>
          Promise.reject(new Error("Voice chats run on your computers.")),
      },
      computer: {
        edits: () => false,
        others: () => [],
        reads: () => false,
        regions: () => false,
        repls: () => {
          throw new Error("There is no screen here.");
        },
        screen: () => null,
      },
      dir: home,
      disk,
      hostId: place.id,
      hostName: name,
      imessage: {
        conversations: () =>
          Promise.reject(new Error("There is no Messages here.")),
        reads: () => false,
        recipient: () =>
          Promise.reject(new Error("There is no Messages here.")),
        state: () => "none",
        texts: () => Promise.reject(new Error("There is no Messages here.")),
      },
      largest,
      models: () => [
        {
          model: () =>
            claudeModel(setup.key, this.env.ANTHROPIC_URL, setup.timeZone),
          name: "Claude",
        },
      ],
      multiwork: {
        answer: () => Promise.reject(new Error("There is no Multiwork here.")),
        answers: () => false,
        forBot: async () => ({ about: "", tools: {} }),
        showDrafts: () =>
          Promise.reject(new Error("There is no Multiwork here.")),
      },
      onChange: (botId, extra) => {
        this.tell({ botId, ...extra });
        this.later();
      },
      onError: (_botId, error) => failed("Changing a bot failed.", error),
      onRunning: () => {
        this.tell({ host: self() });
        this.later();
      },
      own: { voice: () => [] },
      plugins: {
        apps: async () => null,
        forBots: async () => ({ about: "", tools: {} }),
        ready: () => false,
        run: () => Promise.reject(new Error("There are no plugins here.")),
        upload: () => Promise.reject(new Error("There are no plugins here.")),
      },
      reach: `Your shell runs in a Linux machine in the cloud that is yours alone and sleeps while you don't use it, where you may install what you need. A file over ${largest / (1024 * 1024)} MB stays there, out of your library. From here you can't reach the user's computers, their screens or their browser: a run on one of them can.`,
      // This very Worker, which it can't reach by its address.
      relay: (path, init) => {
        const request = new Request(new URL(path, urlOf(place.address)), init);
        // What it is limited by, as computers are by theirs.
        request.headers.set("cf-connecting-ip", place.id);
        return worker.fetch(
          request as Parameters<typeof worker.fetch>[0],
          this.env,
        );
      },
      renderBoard: () =>
        Promise.reject(new Error("There's no image of the board here.")),
      replica,
      awaited: () => null,
      servers: () => [
        {
          can: canDo,
          cloud: true,
          id: place.id,
          name,
          pins: true,
          ready: true,
          running: bots.running(),
        },
        ...peers.servers().map((server) => ({
          can: server.can ?? [],
          cloud: false,
          id: server.id,
          name: server.name,
          pins: (server.protocol ?? 0) >= 6,
          ready: server.model !== null,
          running: server.running,
        })),
      ],
      shell: sandboxShell(this.ctx, this.env, disk, largest),
      system: "Linux",
      timeZone: () => setup.timeZone,
      timers: false,
      webhooks: {
        change: changeWebhook,
        delete: (_routineId, { listen }) =>
          this.ctx.waitUntil(this.env.HOOKS.getByName(hookId(listen)).forget()),
        listen: (webhooks) => this.listen(place.id, webhooks),
        make: makeWebhook,
        view: viewWebhook,
      },
    });
    const route = router({
      bots: () => bots,
      computer: () => null,
      hostId: place.id,
      imessage: () => null,
      peers,
      replica,
    });
    return {
      answer: answerer({ handle: route, replica }),
      // Goes on with the bots, once it has what these computers have.
      begin: async (linked: string[]) => {
        await Promise.all(linked.map((hostId) => replica.meet(hostId)));
        bots.start();
        this.later();
      },
      bots,
      place,
      replica,
      self,
      setup,
    };
  }

  private inTurn<T>(work: () => Promise<T>) {
    const done = this.turn.then(work);
    this.turn = done.catch(() => {});
    return done;
  }

  // Turns this cloud on, or gives the one the user has another key.
  turnOn(place: Place, setup: Setup) {
    return this.inTurn(() => this.claim(place, setup));
  }

  private async claim(place: Place, setup: Setup): Promise<{ error?: string }> {
    const before = this.server?.setup;
    if (before && before.code !== setup.code)
      return {
        error:
          "That invite is in use. Copy the pairing code from a computer that uses it, or turn Multibots Cloud off there first.",
      };
    try {
      await checkKey(setup.key, this.env.ANTHROPIC_URL);
    } catch (error) {
      return { error: messageOf(error) };
    }
    if (this.server) {
      Object.assign(this.server.setup, setup);
      await this.save(this.server.setup);
      return {};
    }
    await this.ctx.storage.put("place", place);
    await this.save(setup);
    await this.open(place, setup);
    return {};
  }

  private async save(setup: Setup) {
    await this.ctx.storage.put(
      "setup",
      new Uint8Array(sealWith(this.sealing(), JSON.stringify(setup))),
    );
  }

  // A computer's request, its path from "/openbots" on.
  override async fetch(request: Request) {
    const { server } = this;
    if (!server) return new Response(null, { status: goneStatus });
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/cloud\/[^/]+/, "");
    const body = request.method === "POST" ? await request.text() : "";
    const at = request.headers.get("x-openbots-at") ?? "";
    const given = Buffer.from(
      request.headers.get("x-openbots-signature") ?? "",
    );
    const signature = signRequest(server.setup.code, {
      address: server.place.address,
      at,
      body,
      method: request.method,
      path,
    });
    if (
      !(Math.abs(Date.now() - Number(at)) <= skewMs) ||
      given.length !== signature.length ||
      !timingSafeEqual(given, Buffer.from(signature))
    )
      return new Response(null, { status: 401 });
    const proof = proofOf(server.setup.code, signature);
    this.sweep();
    if (path === "/openbots") return json(200, server.self(), proof);
    if (path === "/openbots/link") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return json(400, null, proof);
      const { 0: client, 1: socket } = new WebSocketPair();
      this.ctx.acceptWebSocket(socket);
      socket.serializeAttachment({
        hostId: "",
        since: Date.now(),
      } satisfies Attached);
      return new Response(null, { status: 101, webSocket: client });
    }
    try {
      const asked = body ? (JSON.parse(body) as unknown) : undefined;
      const result = await this.answer(path.slice("/openbots".length), asked);
      return json(200, { result: result ?? null }, proof);
    } catch (error) {
      return json(500, { error: messageOf(error) }, proof);
    } finally {
      this.later();
    }
  }

  private async answer(path: string, body: unknown) {
    const server = this.server!;
    // For another computer, which the one asking doesn't reach itself.
    const [, hostId, rest] = /^\/to\/([^/]+)(\/.+)$/.exec(path) ?? [];
    if (hostId && rest) return this.ask(hostId, rest, body);
    if (path === "/code" || path === "/key")
      return this.inTurn(async () => {
        const { setup } = this.server ?? {};
        if (!setup) throw new Error("Multibots Cloud was turned off.");
        if (path === "/key") {
          const { key } = body as { key: string };
          await checkKey(key, this.env.ANTHROPIC_URL);
          setup.key = key;
          await this.save(setup);
          return null;
        }
        setup.code = (body as { code: string }).code;
        await this.save(setup);
        // Each computer comes back once it has the new code.
        for (const [hostId, { socket }] of [...this.links]) {
          this.drop(hostId);
          socket.close(1000, "The pairing code changed.");
        }
        return null;
      });
    if (path === "/off") return this.inTurn(() => this.turnOff());
    if (this.leaving && path === "/replicate")
      throw new Error("Multibots Cloud is being turned off.");
    return server.answer(path, body);
  }

  // Forgets everything once one of the user's servers has every bot, none set
  // to run here any more. When that fails, it goes on as it was.
  private async turnOff() {
    if (!this.server) return null;
    const { bots, place, replica, setup } = this.server;
    const servers = () =>
      [...this.links.values()].flatMap(({ info }) =>
        info.server ? [info.id] : [],
      );
    if (!servers().length)
      throw new Error(
        "Turn on server mode on one of your computers first, so it keeps your bots.",
      );
    const runOn = (botId: string, runsOn: RunsOn | null) =>
      this.server!.answer("/call", {
        botId,
        runsOn,
        type: "bot.update",
      } satisfies Command);
    const hand = async () => {
      for (let pass = 0; pass < 3; pass += 1)
        for (const id of servers())
          if ((await replica.hand(id).catch(() => null))?.size === 0) return;
      throw new Error(
        "None of your computers took every bot. Try again in a moment.",
      );
    };
    const pinned: [string, RunsOn][] = [];
    try {
      for (const botId of replica.ids()) {
        const got = (await bots.handle({ botId, type: "bot.get" })) as {
          bot: { runsOn?: RunsOn | null };
        } | null;
        const runsOn = got?.bot.runsOn;
        if (runsOn?.id !== place.id) continue;
        await runOn(botId, null);
        pinned.push([botId, runsOn]);
      }
      await bots.close();
      this.leaving = true;
      this.tell({ host: this.server.self() });
      await hand();
      await endSandbox(this.ctx, this.env).catch((error: unknown) => {
        console.error("A sandbox wasn't deleted.", messageOf(error));
        throw new Error(
          "The cloud's Linux machine couldn't be deleted. Try again in a moment.",
        );
      });
      // One that took them still has them.
      await hand();
    } catch (error) {
      this.leaving = false;
      // What the computers did meanwhile is taken first.
      await this.ctx.storage.put("unsettled", true);
      await this.open(place, setup);
      this.tell({ host: this.server.self() });
      for (const [botId, runsOn] of pinned)
        await runOn(botId, runsOn).catch(() => {});
      throw error;
    }
    this.server = null;
    this.leaving = false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    for (const { socket } of this.links.values())
      socket.close(1000, "Multibots Cloud was turned off.");
    this.links.clear();
    return null;
  }

  // Asks a computer what it would be asked at a path.
  private ask<T>(
    hostId: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const link = this.links.get(hostId);
    if (!link) return Promise.reject(new Error("That computer is offline."));
    const ask = (this.asks += 1);
    return new Promise<T>((done, fail) => {
      const end = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        this.asked.delete(ask);
      };
      const stop = () => {
        end();
        fail(new Error("That computer didn't answer."));
      };
      // Also what keeps this object from sleeping until the answer.
      const timer = setTimeout(stop, 300_000);
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted) return stop();
      this.asked.set(ask, {
        hostId,
        settle: (said) => {
          end();
          if (said.error === undefined) done(said.result as T);
          else fail(new Error(said.error));
        },
      });
      this.say(link.socket, { ask, body, path });
    });
  }

  private say(socket: WebSocket, said: FromCloud) {
    try {
      socket.send(JSON.stringify(said));
    } catch {
      // Closing: its close says so.
    }
  }

  // Tells the computers what happened here, or on another of them.
  private tell(event: HostEvent, from = this.server?.place.id ?? "") {
    for (const [hostId, { socket }] of this.links)
      if (hostId !== from) this.say(socket, { event, from });
  }

  override async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ) {
    const { server } = this;
    if (!server) return socket.close(1000, "Multibots Cloud was turned off.");
    const said = JSON.parse(String(message)) as ToCloud;
    if ("answer" in said) {
      this.asked.get(said.answer)?.settle(said);
      return;
    }
    const { event } = said;
    if ("host" in event) await this.linked(socket, event.host);
    else {
      const { hostId } = socket.deserializeAttachment() as Attached;
      if (this.links.get(hostId)?.socket !== socket) return;
      if (event.status && event.botId)
        server.bots.hear(hostId, event.botId, event.status);
      this.tell(event, hostId);
    }
    this.later();
  }

  // A computer says what it is, first as it links.
  private async linked(socket: WebSocket, info: HostInfo) {
    const { bots, place, replica } = this.server!;
    const attached = socket.deserializeAttachment() as Attached;
    if (attached.hostId && attached.hostId !== info.id) return;
    const before = this.links.get(info.id);
    const fresh = before?.socket !== socket;
    this.links.set(info.id, { info, socket });
    this.ctx.storage.put(`host ${info.id}`, info);
    if (fresh) {
      socket.serializeAttachment({ ...attached, hostId: info.id });
      before?.socket.close(1000, "This computer linked again.");
      for (const [hostId, link] of this.links)
        if (hostId !== info.id)
          this.say(socket, { event: { host: link.info }, from: hostId });
      const statuses: { from: string; botId: string; status: BotStatus }[] = [
        ...bots
          .statuses()
          .map(([botId, status]) => ({ botId, from: place.id, status })),
        ...bots.told(),
      ];
      for (const { from, ...event } of statuses)
        this.say(socket, { event, from });
    }
    this.tell({ host: info }, info.id);
    if (fresh && info.server) await replica.meet(info.id);
    bots.serversChanged();
  }

  // A computer went away.
  private drop(hostId: string) {
    if (!this.links.delete(hostId)) return;
    for (const [id, { hostId: of, settle }] of [...this.asked])
      if (of === hostId)
        settle({ answer: id, error: "That computer went offline." });
    for (const { socket } of this.links.values())
      this.say(socket, { gone: hostId });
    this.server?.bots.serversChanged();
    this.later();
  }

  // Those whose beats stopped without their connection closing, as when one
  // slept, are gone too.
  private sweep() {
    for (const [hostId, { socket }] of [...this.links]) {
      const { since } = socket.deserializeAttachment() as Attached;
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(socket);
      if (Date.now() - Math.max(since, heard?.getTime() ?? 0) < quietMs)
        continue;
      this.drop(hostId);
      socket.close(1000, "This computer went quiet.");
    }
  }

  override webSocketClose(socket: WebSocket) {
    const { hostId } = socket.deserializeAttachment() as Attached;
    if (this.links.get(hostId)?.socket === socket) this.drop(hostId);
  }

  override webSocketError(socket: WebSocket) {
    this.webSocketClose(socket);
  }

  // Listens to these webhooks here, as the computers do over the relay: each
  // is told to call this cloud.
  private listen(id: string, webhooks: Map<string, SavedWebhook>) {
    this.webhooks = webhooks;
    for (const [routineId, saved] of webhooks) {
      const as = JSON.stringify([saved.listen, saved.sender, saved.secret]);
      if (this.listening.get(routineId) === as) continue;
      this.listening.set(routineId, as);
      this.ctx.waitUntil(
        this.env.HOOKS.getByName(hookId(saved.listen))
          .listenFor(
            { id, listen: saved.listen, routineId },
            { secret: saved.secret, sender: saved.sender },
          )
          .then(
            () => this.server?.bots.registered(routineId, saved),
            (error: unknown) => {
              this.listening.delete(routineId);
              this.listenAgainAt ??= Date.now() + 60_000;
              this.later();
              console.error("A webhook wasn't registered.", messageOf(error));
            },
          ),
      );
    }
    for (const routineId of [...this.listening.keys()])
      if (!webhooks.has(routineId)) this.listening.delete(routineId);
  }
  private readonly listening = new Map<string, string>();
  private webhooks = new Map<string, SavedWebhook>();
  // When those that couldn't be registered are tried again.
  private listenAgainAt: number | null = null;

  // A request to a webhook this cloud listens to, settling once it is kept;
  // false once the cloud was turned off.
  async called(
    routineId: string,
    listen: string,
    request: {
      at: number;
      body: string;
      id: number;
      headers: { [name: string]: string } | null;
    },
  ) {
    if (!this.server) return false;
    const { at, body, headers, id } = request;
    await this.server.bots.webhookCalled(
      routineId,
      listen,
      body,
      at,
      id,
      headers,
    );
    this.later();
    return true;
  }

  override async alarm() {
    const { server } = this;
    if (!server) return;
    this.sweep();
    server.bots.tick();
    if (this.listenAgainAt !== null && this.listenAgainAt <= Date.now()) {
      this.listenAgainAt = null;
      this.listen(server.place.id, this.webhooks);
    }
    await this.schedule();
  }

  // Looks, once what is happening now is done, at when to wake next.
  private later() {
    if (this.scheduling) return;
    this.scheduling = true;
    setTimeout(() => {
      this.scheduling = false;
      void this.schedule();
    }, 0);
  }

  private async schedule() {
    const { server } = this;
    if (!server) return;
    const now = Date.now();
    const { storage } = this.ctx;
    const pending = server.replica.pending();
    const unsettled = pending || !server.bots.idle();
    if (unsettled !== Boolean(await storage.get("unsettled")))
      await (unsettled
        ? storage.put("unsettled", true)
        : storage.delete("unsettled"));
    const due = await server.bots.next(now);
    const next = Math.min(
      due ?? Infinity,
      pending ? now + 15_000 : Infinity,
      this.listenAgainAt ?? Infinity,
    );
    const set = await storage.getAlarm();
    if (next === Infinity) {
      if (set !== null) await storage.deleteAlarm();
    } else if (set === null || Math.abs(set - next) > 5_000)
      await storage.setAlarm(next);
  }
}
