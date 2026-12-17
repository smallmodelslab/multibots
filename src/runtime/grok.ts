import type { AccountState } from "@wrkrsh/multibots-runtime";

import { RefreshRefused } from "./codex";
import { readSealed, removeSealed, writeSealed } from "./seal";
import {
  grokModel,
  listModels,
  pollLogin,
  refreshTokens,
  slowDownStepSeconds,
  startLogin,
  type GrokModel,
  type GrokTokens,
} from "./xai";

const frontierRank = (
  id: string,
  isDefault: boolean,
): [number, number, number, number] | null => {
  const match = /^grok-(\d+)(?:\.(\d+))?(?:-(latest|\d{4}))?$/i.exec(id);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  // grok-4.20 predates the grok-4.5+ frontier numbering.
  if (major < 4 || (major === 4 && (minor < 5 || minor === 20))) return null;
  const suffix = match[3]?.toLowerCase();
  const aliasRank = !suffix ? 2 : suffix === "latest" ? 1 : 0;
  return [major, minor, aliasRank, isDefault ? 1 : 0];
};

const beats = (
  a: [number, number, number, number],
  b: [number, number, number, number],
) => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
};

// Picks the newest frontier Grok release the account lists (ranking unpinned
// IDs and -latest ahead of dated snapshots), else the server's default, else
// grok-build, else the first listed model.
const choose = (models: GrokModel[]) => {
  let best: GrokModel | undefined;
  let bestRank: [number, number, number, number] | null = null;
  for (const model of models) {
    const rank = frontierRank(model.id, model.isDefault);
    if (rank && (!bestRank || beats(rank, bestRank))) {
      best = model;
      bestRank = rank;
    }
  }
  return (
    best ??
    models.find((model) => model.isDefault) ??
    models.find((model) => model.id === "grok-build") ??
    models[0]
  );
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      done();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      done();
    };
    signal.addEventListener("abort", stop, { once: true });
  });

// This computer's Grok sign-in, which its bots can run on. It stays on this
// computer: another computer signs in for itself, since a refresh token may
// rotate on use and two holders would sign each other out.
export class Grok {
  private tokens: GrokTokens | null = null;
  private session = 0;
  private attempt = 0;
  private active: AbortController | null = null;
  private pending: { code: string; url: string } | null = null;
  private refreshing: Promise<GrokTokens> | null = null;
  private models: GrokModel[] | null = null;

  constructor(
    private readonly file: string,
    private readonly onChange: () => void,
  ) {}

  async load() {
    this.tokens = await readSealed<GrokTokens>(this.file);
  }

  state(): AccountState {
    return {
      email: this.tokens?.email ?? null,
      pending: this.pending ? { ...this.pending } : null,
      signedIn: Boolean(this.tokens),
    };
  }

  private async save(tokens: GrokTokens, session: number) {
    await writeSealed(this.file, tokens);
    if (session === this.session) this.tokens = tokens;
  }

  // Shows a code to enter at xAI and waits until it is entered, it expires,
  // or the user cancels or signs out.
  async signIn() {
    this.active?.abort();
    this.pending = null;
    const attempt = (this.attempt += 1);
    const stop = new AbortController();
    this.active = stop;
    let login: Awaited<ReturnType<typeof startLogin>>;
    try {
      login = await startLogin(stop.signal);
    } catch (error) {
      if (attempt !== this.attempt || stop.signal.aborted) return;
      throw error;
    }
    if (attempt !== this.attempt || stop.signal.aborted) return;
    this.pending = { code: login.userCode, url: login.verificationUri };
    this.onChange();
    const until = Date.now() + login.expiresInSeconds * 1_000;
    let intervalSeconds = login.intervalSeconds;
    try {
      while (!stop.signal.aborted && Date.now() < until) {
        const waitMs = Math.min(intervalSeconds * 1_000, until - Date.now());
        await sleep(waitMs, stop.signal);
        if (stop.signal.aborted) return;
        let result: Awaited<ReturnType<typeof pollLogin>>;
        try {
          result = await pollLogin(login, stop.signal);
        } catch (error) {
          if (stop.signal.aborted) return;
          throw error;
        }
        if (stop.signal.aborted) return;
        if (result.status === "pending") continue;
        if (result.status === "slow_down") {
          intervalSeconds += slowDownStepSeconds;
          continue;
        }
        await writeSealed(this.file, result.tokens);
        if (attempt !== this.attempt || stop.signal.aborted) return;
        this.session += 1;
        this.refreshing = null;
        this.models = null;
        this.tokens = result.tokens;
        return;
      }
      if (!stop.signal.aborted) throw new Error("The Grok code expired.");
    } finally {
      if (attempt === this.attempt) {
        this.pending = null;
        this.active = null;
      }
      this.onChange();
    }
  }

  async signOut() {
    this.active?.abort();
    this.active = null;
    this.pending = null;
    this.attempt += 1;
    this.session += 1;
    this.tokens = null;
    this.refreshing = null;
    this.models = null;
    await removeSealed(this.file);
    this.onChange();
  }

  private async fresh(): Promise<GrokTokens> {
    const tokens = this.tokens;
    if (!tokens) throw new Error("Sign in to Grok in Settings.");
    if (tokens.expiresAt - Date.now() > 5 * 60_000) return tokens;
    if (this.refreshing) return this.refreshing;
    const session = this.session;
    const signedOut = new Error("Sign in to Grok in Settings.");
    const refresh: Promise<GrokTokens> = refreshTokens(tokens)
      .then(async (next) => {
        if (session !== this.session) throw signedOut;
        await this.save(next, session);
        if (session !== this.session) throw signedOut;
        return next;
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof RefreshRefused)) throw error;
        if (session !== this.session) throw signedOut;
        await this.signOut();
        throw new Error("Grok signed this computer out. Sign in again.");
      })
      .finally(() => {
        if (this.refreshing === refresh) this.refreshing = null;
      });
    this.refreshing = refresh;
    return refresh;
  }

  // The model bots run on, with one prompt cache per bot.
  async model(cacheKey: string, signal?: AbortSignal) {
    const session = this.session;
    const signedOut = () => {
      if (session !== this.session)
        throw new Error("Sign in to Grok in Settings.");
    };
    const tokens = await this.fresh();
    signedOut();
    const models = this.models ?? (await listModels(tokens, signal));
    signedOut();
    const chosen = choose(models);
    if (!chosen) throw new Error("This Grok account offers no models.");
    this.models = models;
    return grokModel(tokens, chosen, cacheKey);
  }
}
