import type { FeatureHost } from "../features";
import { askTokens, Refused } from "../oauth";
import { changeEntry, changeSecret, readSecret, type Secret } from "./saved";

// The keys the connectors sign in with, renewed by one server at a time.
// Notion and Linear give a new refresh token with every key and take the
// last one no more; Notion ends the whole sign-in when an old one comes
// again. So the server that signed in, or last renewed it, keeps doing so
// (`keeper`), the others asking it. One that isn't in sight may only not be
// found yet, as when this computer just woke, so another takes over only
// once it stayed out of sight (`outOfSightMs`), and when it left nothing
// undecided; a keeper that just woke waits as long, as another may have taken
// over while it slept; and whoever renews first asks the others whether they
// have a newer one.

// A key is renewed this long before the app stops taking it.
const early = 60_000;
// How long the others have to say how often they saw it renewed, and what
// another server renewed to arrive here.
const answerMs = 10_000;
// Servers look for each other every half a minute (../peers.ts).
export const patience = { outOfSightMs: 45_000 };
// A computer that didn't get to count for this long slept.
const countMs = 5000;

// What an app says when it takes a sign-in no more.
const over = new Set([
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
]);

type SignIn = NonNullable<Secret["signIn"]>;

const atMost = <T>(work: Promise<T>, ms: number, why: string) => {
  let late: NodeJS.Timeout;
  return Promise.race([
    work,
    new Promise<never>((_, fail) => {
      late = setTimeout(() => fail(new Error(why)), ms);
    }),
  ]).finally(() => clearTimeout(late));
};

export class Renewing {
  // Those under way here, by their connector.
  private readonly going = new Map<string, Promise<void>>();
  // When this computer last woke, or began to count, after which another
  // server it met before may not be found yet.
  private woke = 0;
  private met = false;
  private counted = 0;
  private counting: NodeJS.Timeout | undefined;

  constructor(
    private readonly host: FeatureHost,
    private readonly nameOf: (id: string) => string,
  ) {}

  private async signIn(id: string) {
    return (await readSecret(this.host, id)).signIn;
  }

  // The key to send now, or none when it signs in without one; renewed first
  // when it is due, or is the one the app just refused.
  async key(id: string, refused?: string): Promise<string | undefined> {
    const has = await this.signIn(id);
    if (!has) return undefined;
    if (has.refresh) this.count();
    const due = has.until !== undefined && has.until - Date.now() < early;
    if (has.access !== refused && !due) return has.access;
    await this.renew(id, has);
    return (await this.newer(id, has)).access;
  }

  // What another server renewed, once it is here.
  private async newer(id: string, than: SignIn) {
    for (const until = Date.now() + answerMs; ;) {
      const has = await this.signIn(id);
      if (!has) throw new Error(`${this.nameOf(id)} was disconnected.`);
      if (has.id !== than.id || has.turn > than.turn) return has;
      if (Date.now() > until)
        throw new Error(
          `${this.nameOf(id)}'s new sign-in hasn't reached this computer. Try again.`,
        );
      await new Promise((wait) => setTimeout(wait, 100));
    }
  }

  private count() {
    const { host } = this;
    const now = Date.now();
    const servers = host.servers();
    // Multibots Cloud doesn't sleep.
    if (servers.some(({ cloud, id }) => cloud && id === host.id)) return;
    this.met ||= servers.some(({ id }) => id !== host.id);
    if (!this.counting || (this.met && now - this.counted > countMs * 3))
      this.woke = now;
    this.counted = now;
    this.counting ??= setInterval(() => this.count(), countMs).unref();
  }

  // Has it renewed: by its keeper, or while that isn't in sight, by the same
  // one whoever asks.
  private async renew(id: string, has: SignIn) {
    const { host } = this;
    const online = host.servers();
    const [first] = online.toSorted(
      (a, b) => Number(a.cloud) - Number(b.cloud) || a.id.localeCompare(b.id),
    );
    await this.by(
      id,
      has.turn,
      online.find((server) => server.id === has.keeper.id) ?? first,
    );
  }

  private async by(
    id: string,
    turn: number,
    server: { id: string; name: string } | undefined,
  ): Promise<void> {
    if (!server || server.id === this.host.id) return this.here(id, turn);
    await atMost(
      this.host.ask("renew", { id, turn }, { hostId: server.id }),
      patience.outOfSightMs + 60_000,
      `${server.name} didn't renew ${this.nameOf(id)}'s sign-in. Try again.`,
    );
  }

  // How often this server saw one renewed.
  async turn(id: string) {
    return (await this.signIn(id))?.turn ?? 0;
  }

  // Renews one on this server, once for all who ask meanwhile.
  here(id: string, turn: number): Promise<void> {
    const going = this.going.get(id);
    if (going) return going;
    const work = this.work(id, turn).finally(() => this.going.delete(id));
    this.going.set(id, work);
    return work;
  }

  private async work(id: string, turn: number): Promise<void> {
    const { host } = this;
    const name = this.nameOf(id);
    const began = Date.now();
    const signIn = async () => {
      const has = await this.signIn(id);
      if (!has) throw new Error(`${name} was disconnected.`);
      return has;
    };
    let has = await signIn();
    const of = has.id;
    const mine = has.keeper.id === host.id;
    for (;;) {
      if (has.id !== of || has.turn > turn) return;
      if (!has.refresh) return this.lost(id, has);
      const { keeper } = has;
      const there = host.servers().find((server) => server.id === keeper.id);
      if (there && !mine) return this.by(id, turn, there);
      this.count();
      const since = mine ? this.woke : Math.max(began, this.woke);
      if (Date.now() - since >= patience.outOfSightMs) break;
      await new Promise((wait) => setTimeout(wait, 250));
      has = await signIn();
    }
    if (!mine && has.renewing && has.renewing.id !== host.id)
      throw new Error(
        `${has.renewing.name} was renewing ${name}'s sign-in when it went offline. Turn it on again, or sign in to ${name} again on the Plugins page.`,
      );
    const others = host.servers().filter((server) => server.id !== host.id);
    const turns = await Promise.all(
      others.map((server) =>
        atMost(
          host.ask("turn", { id }, { hostId: server.id }) as Promise<number>,
          answerMs,
          `${server.name} didn't answer. Try again.`,
        ),
      ),
    );
    if (turns.some((seen) => seen > has.turn))
      return void (await this.newer(id, has));

    const me = { id: host.id, name: host.name };
    await this.change(id, has, (now) => ({ ...now, renewing: me }));
    let answer: Awaited<ReturnType<typeof askTokens>>;
    try {
      answer = await askTokens(name, has.grant, {
        grant_type: "refresh_token",
        refresh_token: has.refresh!,
      });
    } catch (error) {
      // Nothing is known of one that got no answer: only this server may try
      // it again.
      if (!(error instanceof Refused)) throw error;
      await this.change(id, has, (now) => ({ ...now, renewing: undefined }));
      if (over.has(error.code)) return this.lost(id, has);
      throw error;
    }
    await this.change(id, has, (now) => ({
      ...now,
      ...keysOf(answer, now.refresh),
      keeper: me,
      renewing: undefined,
      turn: now.turn + 1,
    }));
  }

  // Changes the sign-in, unless the user signed in again or out meanwhile.
  private async change(
    id: string,
    of: SignIn,
    change: (signIn: SignIn) => SignIn,
  ) {
    await changeSecret(this.host, id, (secret) =>
      secret.signIn?.id === of.id
        ? { ...secret, signIn: change(secret.signIn) }
        : secret,
    );
  }

  private async lost(id: string, has: SignIn): Promise<never> {
    if ((await this.signIn(id))?.id === has.id)
      await changeEntry(
        this.host,
        id,
        (entry) => entry && { ...entry, status: "needsReconnecting" },
      );
    throw new Error(
      `${this.nameOf(id)} needs the user to sign in to it again.`,
    );
  }
}

// The keys an app's answer gives, keeping the refresh token of before where
// it gives no new one.
export const keysOf = (
  answer: Awaited<ReturnType<typeof askTokens>>,
  before?: string,
) => ({
  access: answer.access_token,
  refresh:
    typeof answer.refresh_token === "string" ? answer.refresh_token : before,
  until: Number.isFinite(Number(answer.expires_in ?? Number.NaN))
    ? Date.now() + Number(answer.expires_in) * 1000
    : undefined,
});
