import { randomUUID } from "node:crypto";

import type {
  BuiltInModel,
  ModelList,
  OwnModelInput,
  OwnModelKind,
  OwnModelsState,
} from "@wrkrsh/multibots-runtime";
import {
  baseUrlOf,
  listServedModels,
  ownChatModel,
  speechVoices,
  type OwnServer,
} from "./ownServer";
import { readSealed, writeSealed } from "./seal";

type Saved = OwnServer & {
  id: string;
  model: string;
  // The context window the user gave a chat model, in tokens, null for the
  // one its server says; and the one it said last.
  window: number | null;
  contextWindow: number | null;
};
export type SpeechModel = Saved & { kind: "speech" } & Awaited<
    ReturnType<typeof speechVoices>
  >;
export type OwnModel =
  | (Saved & { kind: Exclude<OwnModelKind, "speech"> })
  | SpeechModel;
type BotsEntry = OwnModel | BuiltInModel;
type Entry = OwnModel | "chatgpt";
// In the order they are tried; "chatgpt" and "grok" are the built-in accounts'
// places (Grok runs chat alone).
type Lists = {
  bots: BotsEntry[];
  images: Entry[];
  videos: Entry[];
  voice: Entry[];
};

const isBuiltIn = (entry: BotsEntry): entry is BuiltInModel =>
  typeof entry === "string";

const serverOf = (input: Pick<OwnModelInput, "address" | "key">) => ({
  baseUrl: baseUrlOf(input.address),
  key: input.key.trim() || null,
});

// The context window typed for a chat model, or null for the server's.
const windowOf = (typed: string) => {
  const text = typed.replaceAll(/[\s,_]/g, "");
  if (!text) return null;
  const tokens = Number(text);
  if (!Number.isInteger(tokens) || tokens < 1024)
    throw new Error(
      "The context window is a number of tokens, such as 32768, or left empty for the server's.",
    );
  return tokens;
};

const idOf = (entry: BotsEntry) => (isBuiltIn(entry) ? entry : entry.id);

const listOf = (kind: OwnModelKind): ModelList =>
  kind === "transcription" || kind === "speech" ? "voice" : kind;

// The models this computer's user hosts, in the order they are tried with
// ChatGPT among them: the bots', the voice's, and those that make images and
// videos. They stay on this computer, their keys sealed as the ChatGPT sign-in is; another computer
// connects its own.
export class OwnModels {
  private lists: Lists = {
    bots: ["chatgpt", "grok"],
    images: ["chatgpt"],
    videos: [],
    voice: ["chatgpt"],
  };
  // What stops each connection being checked, by the window's attempt, and
  // the models kept but not yet past their cancellation, which no run
  // takes.
  private readonly connecting = new Map<string, AbortController>();
  private readonly unsettled = new Set<string>();
  // How many context-window lookups began for each model, and the newest
  // whose answer counted, so an older answer coming late is let go.
  private readonly asked = new Map<string, number>();
  private readonly heard = new Map<string, number>();
  private disk = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly onChange: () => void,
  ) {}

  async load() {
    const saved = await readSealed<{ models?: Partial<Lists> }>(this.file);
    const bots = saved?.models?.bots ?? this.lists.bots;
    // One saved before images and videos had lists has neither; one saved
    // before Grok support has no "grok" entry yet.
    this.lists = {
      ...this.lists,
      ...saved?.models,
      bots: bots.includes("grok") ? bots : [...bots, "grok"],
    };
  }

  state(): OwnModelsState {
    const of = <E extends BotsEntry>(entry: E) =>
      isBuiltIn(entry)
        ? entry
        : {
            address: entry.baseUrl,
            id: entry.id,
            kind: entry.kind,
            model: entry.model,
          };
    return {
      bots: this.lists.bots
        .filter(this.settled)
        .map(of) as OwnModelsState["bots"],
      images: this.lists.images
        .filter(this.settled)
        .map(of) as OwnModelsState["images"],
      videos: this.lists.videos
        .filter(this.settled)
        .map(of) as OwnModelsState["videos"],
      voice: this.lists.voice
        .filter(this.settled)
        .map(of) as OwnModelsState["voice"],
    };
  }

  async served(address: string, key: string) {
    return listServedModels(serverOf({ address, key }));
  }

  // Keeps a server once it answers, and a speech server once it speaks,
  // with the model asked for, else its first, at the end of its list,
  // unless the window cancels its attempt first. Settles with the kept
  // model's id, for a window that cancelled too late to remove it.
  async connect(kind: OwnModelKind, input: OwnModelInput, attempt: string) {
    const stop = new AbortController();
    this.connecting.set(attempt, stop);
    try {
      const server = serverOf(input);
      const window = kind === "bots" ? windowOf(input.window) : null;
      const served = await listServedModels(server, stop.signal);
      const id = input.model.trim() || served[0]?.id;
      if (!id)
        throw new Error(`${new URL(server.baseUrl).host} serves no models.`);
      const saved = {
        ...server,
        contextWindow:
          served.find((each) => each.id === id)?.contextWindow ?? null,
        id: randomUUID(),
        model: id,
        window,
      };
      const model: OwnModel =
        kind === "speech"
          ? { ...saved, kind, ...(await speechVoices(server, id, stop.signal)) }
          : { ...saved, kind };
      stop.signal.throwIfAborted();
      const list = listOf(kind);
      this.unsettled.add(model.id);
      let savedModel = false;
      try {
        await this.update((lists) => {
          stop.signal.throwIfAborted();
          return list === "bots"
            ? { ...lists, bots: [...lists.bots, model] }
            : { ...lists, [list]: [...lists[list], model] };
        });
        savedModel = true;
        stop.signal.throwIfAborted();
      } catch (error) {
        // Cancelled while it was saved: let go again.
        if (savedModel) await this.disconnect(model.id).catch(() => {});
        throw error;
      } finally {
        // What runs on it, and what other computers hear, now counts it.
        this.unsettled.delete(model.id);
        this.onChange();
      }
      return model.id;
    } finally {
      this.connecting.delete(attempt);
    }
  }

  cancelConnect(attempt: string) {
    this.connecting.get(attempt)?.abort(new Error("Cancelled."));
  }

  async disconnect(id: string) {
    const keep = <E extends BotsEntry>(entry: E) =>
      isBuiltIn(entry) || entry.id !== id;
    await this.update((lists) => ({
      bots: lists.bots.filter(keep),
      images: lists.images.filter(keep),
      videos: lists.videos.filter(keep),
      voice: lists.voice.filter(keep),
    }));
  }

  // A list in the order given; any it leaves out keep theirs, after it.
  async order(list: ModelList, ids: string[]) {
    const rank = (entry: BotsEntry) => {
      const at = ids.indexOf(idOf(entry));
      return at === -1 ? ids.length : at;
    };
    await this.update((lists) => ({
      ...lists,
      [list]: lists[list].toSorted((a, b) => rank(a) - rank(b)),
    }));
  }

  private update(change: (lists: Lists) => Lists): Promise<void> {
    const run = async () => {
      const next = change(this.lists);
      if (next === this.lists) return;
      await writeSealed(this.file, { models: next });
      this.lists = next;
      this.onChange();
    };
    const next = this.disk.then(run, run);
    this.disk = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  // The bots' models, in the order they try them.
  bots() {
    return this.lists.bots.filter(this.settled);
  }

  private readonly settled = (entry: BotsEntry) =>
    isBuiltIn(entry) || !this.unsettled.has(entry.id);

  // A chat model of the user's for a run: with the context window they
  // gave it, else the one its server says now, saved when it changes for
  // a time the server doesn't answer, a restart between included.
  async chatModel(model: OwnModel, signal?: AbortSignal) {
    // Models saved before a window could be given have none.
    if (model.window) return ownChatModel(model);
    const lookup = (this.asked.get(model.id) ?? 0) + 1;
    this.asked.set(model.id, lookup);
    const answer = (await listServedModels(model, signal).catch(() => [])).find(
      ({ id }) => id === model.model,
    )?.contextWindow;
    const said =
      answer && lookup > (this.heard.get(model.id) ?? 0) ? answer : undefined;
    if (said) this.heard.set(model.id, lookup);
    // As saved now, which another run may have changed since.
    const latest =
      this.lists.bots.find(
        (entry): entry is OwnModel =>
          !isBuiltIn(entry) && entry.id === model.id,
      ) ?? model;
    if (!said || said === latest.contextWindow) return ownChatModel(latest);
    const current = { ...latest, contextWindow: said };
    // Not saved, it still counts for this run.
    await this.update((lists) => {
      if (lookup < (this.heard.get(model.id) ?? 0)) return lists;
      const existing = lists.bots.find(
        (entry): entry is OwnModel =>
          !isBuiltIn(entry) && entry.id === model.id,
      );
      if (!existing || existing.contextWindow === said) return lists;
      const next = { ...existing, contextWindow: said };
      const replace = <E extends BotsEntry>(entry: E) =>
        !isBuiltIn(entry) && entry.id === model.id ? (next as E) : entry;
      return {
        bots: lists.bots.map(replace),
        images: lists.images.map(replace),
        videos: lists.videos.map(replace),
        voice: lists.voice.map(replace),
      };
    }).catch(() => {});
    return ownChatModel(current);
  }

  // The voice's models of each kind, in the user's order, and whether
  // ChatGPT comes before them.
  spoken() {
    const voice = this.lists.voice.filter(this.settled);
    return {
      chatgptFirst: voice[0] === "chatgpt",
      speech: voice.filter(
        (entry): entry is SpeechModel =>
          entry !== "chatgpt" && entry.kind === "speech",
      ),
      transcription: voice.filter(
        (entry): entry is OwnModel =>
          entry !== "chatgpt" && entry.kind === "transcription",
      ),
    };
  }

  // What makes images, or videos, for this server's bots, in the order they
  // are tried: ChatGPT while signed in.
  makers(of: "images" | "videos", signedIn: boolean) {
    return this.lists[of]
      .filter(this.settled)
      .filter((entry) => entry !== "chatgpt" || signedIn);
  }

  // What voice chats run on, in the user's order: ChatGPT's voice while
  // signed in, and the user's models once there is one of each kind.
  voice(signedIn: boolean) {
    const { chatgptFirst, speech, transcription } = this.spoken();
    const own =
      transcription.length && speech.length
        ? [{ kind: "own" as const, speech, transcription }]
        : [];
    const chatgpt = signedIn ? [{ kind: "chatgpt" as const }] : [];
    return chatgptFirst ? [...chatgpt, ...own] : [...own, ...chatgpt];
  }
}

export type OwnVoice = Extract<
  ReturnType<OwnModels["voice"]>[number],
  { kind: "own" }
>;
