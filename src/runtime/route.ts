import {
  can,
  featuresName,
  knowsDrafts,
  knowsRunsOn,
  type Command,
  type Upload,
} from "@wrkrsh/multibots-runtime";
import type { HostInfo } from "../shared/peer";
import type { Bots } from "./bots";
import { elsewhereOf } from "./features";
import type { Computer } from "./computer";
import type { Imessage } from "./imessage";
import type { Copy, Manifests, Replica } from "./replica";

// What a server answers to a command handed to it for a bot it no longer
// writes, or as it stops: the server that handed it asks again.
export const moved = "That bot just moved to another server. Try again.";

// What a window asks that changes no bot.
export const reads = new Set<Command["type"]>([
  "bot.get",
  "file.read",
  "voice.hear",
  "voice.listen",
  "whiteboard.file",
  "whiteboard.get",
  "whiteboard.image",
]);

// A server with little memory takes only so much with a message, a feature's
// `uploads` too, files included.
export const checkSize = (
  server: Pick<HostInfo, "largest" | "name">,
  command: Command,
) => {
  if (!server.largest) return;
  const { uploads = [] } = (
    command.type === "feature" ? (command.input ?? {}) : command
  ) as { uploads?: Upload[] };
  const bytes = uploads.reduce((sum, { data }) => sum + data.length * 0.75, 0);
  if (bytes > server.largest) throw tooMuch(server.name, server.largest);
};
export const tooMuch = (name: string, largest: number) =>
  new Error(
    `${name} takes at most ${largest / (1024 * 1024)} MB of files with a message.`,
  );

const tooOld = (server: HostInfo) =>
  new Error(`Update Multibots on ${server.name} first.`);

// What a window asks, here or elsewhere: a screen is its computer's own, and
// so is sending from its Messages; a bot's command goes to the server writing
// the bot, and anything else to a server, this one when it is one. The user's
// computers go before their Multibots Cloud.
export const router =
  (options: {
    hostId: string;
    // This server's bots while it serves.
    bots: () => Bots | null;
    replica: Replica;
    peers: {
      servers: () => HostInfo[];
      call: (hostId: string, command: Command) => Promise<unknown>;
      handOn: (hostId: string, command: Command) => Promise<unknown>;
    };
    computer: () => Pick<Computer, "stopView" | "view"> | null;
    imessage: () => Pick<Imessage, "send"> | null;
  }) =>
  async (command: Command, handedOn = false): Promise<unknown> => {
    const { hostId, peers, replica } = options;
    // A server of before drafts, of before which server a bot runs on, or of
    // before features or the one asked for, would take what the user decides
    // of either, a feature's command or a bot's message, and do nothing, take
    // a bot's message for the user's, or leave out the user's comments. One
    // without the feature a bot is of would look for it among its own.
    const own = "botId" in command ? elsewhereOf(command.botId ?? "") : null;
    const takes = (server: HostInfo) =>
      own
        ? can(server, own)
        : command.type === "draft.decide"
          ? knowsDrafts(server)
          : command.type === "feature"
            ? can(server, featuresName) && can(server, command.feature)
            : command.type === "card.decide" ||
                (command.type === "bot.send" && command.from !== undefined)
              ? can(server, featuresName)
              : command.type === "bot.send" && command.comments
                ? command.comments.every(({ feature }) => can(server, feature))
                : true;
    const old =
      command.type === "bot.update" && command.runsOn
        ? peers.servers().find((server) => !knowsRunsOn(server))
        : undefined;
    if (old) throw tooOld(old);

    if (command.type === "screen.view" || command.type === "screen.close") {
      if (command.hostId !== hostId) return peers.call(command.hostId, command);
      const computer = options.computer();
      if (!computer) throw new Error("This computer's screen isn't shown.");
      if (command.type === "screen.view") return computer.view(command.sdp);
      computer.stopView(command.session);
      return null;
    }
    // A draft is sent by the Mac it was written on, once its copy of the
    // conversation says the user sent it.
    if (command.type === "draft.send") {
      const { botId, hostId: mac, messageId } = command;
      if (mac !== hostId) return peers.call(mac, command);
      await replica.settled(botId);
      const bots = options.bots();
      const imessage = options.imessage();
      if (!bots || !imessage) throw new Error("This computer isn't a server.");
      return imessage.send(messageId, bots.approved(botId, messageId));
    }
    // What a feature asks of a server of its choice.
    if (command.type === "feature" && command.hostId) {
      const { hostId: asked } = command;
      if (asked !== hostId) {
        const server = peers.servers().find(({ id }) => id === asked);
        if (!server) throw new Error("That computer isn't online.");
        if (!takes(server)) throw tooOld(server);
        return peers.call(asked, command);
      }
    }
    const here = options.bots();
    if (!here) {
      if (handedOn) throw new Error(moved);
      const online = peers
        .servers()
        .sort((a, b) => Number(a.cloud ?? false) - Number(b.cloud ?? false));
      if (!online.length)
        throw new Error("None of your Multibots servers is online.");
      const server = online.find(takes);
      if (!server) throw tooOld(online[0]!);
      checkSize(server, command);
      return peers.call(server.id, command);
    }
    const botId = "botId" in command ? command.botId : undefined;
    if (botId === undefined) {
      // A feature this server lacks is another's to answer, when one has it.
      const other =
        command.type === "feature" && !here.knows(command.feature) && !handedOn
          ? peers.servers().find(takes)
          : undefined;
      return other ? peers.call(other.id, command) : here.handle(command);
    }
    if (here.elsewhere(botId)) return here.handle(command);
    const read = reads.has(command.type);
    const turnless =
      read ||
      (command.type === "feature" &&
        here.anytime(command.feature, command.name));
    // Once what the bot's last writer sent here is taken in: handled here
    // when this server writes the bot, else to go to the one that does. A
    // command handed here is handled here, or refused when this server no
    // longer writes the bot, except what only reads.
    const act = async (): Promise<{ result: unknown } | { to: string }> => {
      await replica.settled(botId);
      const writer = here.writer(botId);
      if (writer !== hostId && !(handedOn && read)) {
        if (handedOn) throw new Error(moved);
        return { to: writer };
      }
      return { result: await here.handle(command) };
    };
    // What changes the bot waits its turn here, and goes on to another
    // server only once its turn ends, so no two servers wait on each other.
    for (let tries = 1; ; tries += 1) {
      const done = turnless ? await act() : await here.exclusive(botId, act);
      if ("result" in done) return done.result;
      const writer = peers.servers().find(({ id }) => id === done.to);
      if (writer && !takes(writer)) throw tooOld(writer);
      if (writer) checkSize(writer, command);
      try {
        return await peers.handOn(done.to, command);
      } catch (error) {
        if (
          tries === 5 ||
          !(error instanceof Error) ||
          !error.message.includes(moved)
        )
          throw error;
        await new Promise((wait) => setTimeout(wait, 200 * tries));
      }
    }
  };

// What another server asks of this one at a path: a command from a window
// elsewhere, or handed on by another server to be handled here; or its copies
// of the bots.
export const answerer =
  (options: {
    handle: (command: Command, handedOn: boolean) => Promise<unknown>;
    replica: {
      manifest: () => Manifests;
      copy: (
        botId: string,
        path: string,
        largest?: number,
      ) => Promise<Copy | null>;
      apply: (copy: Copy) => Promise<void>;
    };
  }) =>
  async (path: string, body: unknown): Promise<unknown> => {
    const { handle, replica } = options;
    switch (path) {
      case "/call":
      case "/here":
        return handle(body as Command, path === "/here");
      case "/manifest":
        return replica.manifest();
      case "/copy": {
        const { botId, largest, path } = body as {
          botId: string;
          path: string;
          largest?: number;
        };
        return replica.copy(botId, path, largest);
      }
      case "/replicate":
        return replica.apply(body as Copy);
      default:
        throw new Error(`Multibots has no ${path}.`);
    }
  };
