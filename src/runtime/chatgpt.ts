import type { AccountState } from "@wrkrsh/multibots-runtime";
import {
  chatgptModel,
  codex,
  headers,
  listModels,
  loginMs,
  pollLogin,
  RefreshRefused,
  refreshTokens,
  startLogin,
  transcribeSpeech,
  verificationUri,
  type ChatgptModel,
  type Tokens,
} from "./codex";
import { readSealed, removeSealed, writeSealed } from "./seal";
import { startVoiceCall } from "./voice";

// The model bots run on where the account offers it; else its best.
const preferred = "gpt-6.3-astra";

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

// This computer's ChatGPT sign-in, which its bots run on. It stays on this
// computer: another computer signs in for itself, since a refresh token
// works once and two holders would sign each other out. What a sign-in,
// refresh or model list brings back counts only if the user has not since
// signed out or in again (`session`), and a code being fetched only if no
// sign-in began or was cancelled since (`attempt`).
export class Chatgpt {
  private tokens: Tokens | null = null;
  private session = 0;
  private attempt = 0;
  private pending: { code: string; url: string } | null = null;
  private active: AbortController | null = null;
  private refreshing: Promise<Tokens> | null = null;
  private models: ChatgptModel[] | null = null;
  private disk = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly onChange: () => void,
  ) {}

  private queue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.disk.then(run, run);
    this.disk = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private async restoreDisk() {
    if (this.tokens) await writeSealed(this.file, this.tokens).catch(() => {});
    else await removeSealed(this.file).catch(() => {});
  }

  async load() {
    this.tokens = await readSealed<Tokens>(this.file);
  }

  state(): AccountState {
    return {
      email: this.tokens?.email ?? null,
      signedIn: Boolean(this.tokens),
      pending: this.pending ? { ...this.pending } : null,
    };
  }

  // Stops a pending sign-in without clearing an existing saved session.
  cancel() {
    const hadPending = Boolean(this.pending);
    this.active?.abort();
    this.active = null;
    this.pending = null;
    this.attempt += 1;
    if (hadPending) this.onChange();
  }

  // Shows a code to enter at OpenAI and waits until it is entered, it
  // expires, or the user cancels or signs out.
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
    this.pending = { code: login.userCode, url: verificationUri };
    this.onChange();
    const until = Date.now() + loginMs;
    try {
      while (!stop.signal.aborted && Date.now() < until) {
        const waitMs = Math.min(
          Math.max(0, login.intervalSeconds) * 1000,
          until - Date.now(),
        );
        await sleep(waitMs, stop.signal);
        if (stop.signal.aborted) return;
        let tokens: Tokens | null;
        try {
          tokens = await pollLogin(login, stop.signal);
        } catch (error) {
          if (attempt !== this.attempt || stop.signal.aborted) return;
          throw error;
        }
        if (stop.signal.aborted) return;
        if (!tokens) continue;
        await this.queue(async () => {
          if (attempt !== this.attempt || stop.signal.aborted) return;
          try {
            await writeSealed(this.file, tokens);
          } catch (error) {
            if (attempt !== this.attempt || stop.signal.aborted) return;
            throw error;
          }
          if (attempt !== this.attempt || stop.signal.aborted) {
            await this.restoreDisk();
            return;
          }
          this.session += 1;
          this.refreshing = null;
          this.models = null;
          this.tokens = tokens;
        });
        return;
      }
      if (!stop.signal.aborted) throw new Error("The ChatGPT code expired.");
    } finally {
      if (attempt === this.attempt) {
        this.pending = null;
        this.active = null;
      }
      this.onChange();
    }
  }

  private async clearSession(session: number) {
    let cleared = false;
    try {
      await this.queue(async () => {
        if (session !== this.session) return;
        await removeSealed(this.file);
        this.session += 1;
        this.tokens = null;
        this.refreshing = null;
        this.models = null;
        cleared = true;
      });
    } finally {
      this.onChange();
    }
    return cleared;
  }

  async signOut() {
    this.cancel();
    await this.clearSession(this.session);
  }

  private async fresh(): Promise<Tokens> {
    const tokens = this.tokens;
    if (!tokens) throw new Error("Sign in to ChatGPT in Settings.");
    if (tokens.expiresAt - Date.now() > 5 * 60_000) return tokens;
    if (this.refreshing) return this.refreshing;
    const session = this.session;
    const signedOut = new Error("Sign in to ChatGPT in Settings.");
    const refresh: Promise<Tokens> = refreshTokens(tokens.refresh)
      .then(async (next) => {
        await this.queue(async () => {
          if (session !== this.session) throw signedOut;
          await writeSealed(this.file, next);
          this.tokens = next;
        });
        return next;
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof RefreshRefused)) throw error;
        if (!(await this.clearSession(session))) throw signedOut;
        throw new Error("ChatGPT signed this computer out. Sign in again.");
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
        throw new Error("Sign in to ChatGPT in Settings.");
    };
    const tokens = await this.fresh();
    signedOut();
    const models = this.models ?? (await listModels(tokens, signal));
    signedOut();
    const chosen = models.find(({ id }) => id === preferred) ?? models[0];
    if (!chosen) throw new Error("This ChatGPT account offers no models.");
    this.models = models;
    return chatgptModel(
      async () => {
        signedOut();
        const current = await this.fresh();
        signedOut();
        return current;
      },
      chosen,
      cacheKey,
    );
  }

  // Asks ChatGPT's backend for what is no reply of a model's, such as an
  // image, as Codex does.
  async request(path: string, init: RequestInit) {
    const tokens = await this.fresh();
    return fetch(`${codex}${path}`, {
      ...init,
      headers: { ...headers(tokens), ...init.headers },
    });
  }

  // A voice chat with one of this computer's bots.
  async voiceCall(options: Parameters<typeof startVoiceCall>[1]) {
    return startVoiceCall(await this.fresh(), options);
  }

  // What the user said, as WAV, in words.
  async transcribe(wav: Buffer) {
    return transcribeSpeech(await this.fresh(), wav);
  }
}
