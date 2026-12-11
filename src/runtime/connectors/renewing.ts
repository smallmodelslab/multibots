import type { FeatureHost } from "../features";
import { askTokens, Refused } from "../oauth";
import { changeEntry, changeSecret, readSecret, type Secret } from "./saved";

// The keys the connectors sign in with, renewed by one server at a time.
// Notion and Linear give a new refresh token with every key and take the
// last one no more; Notion ends the whole sign-in when an old one comes
// again. So the server that signed in, or last renewed it, keeps doing so
// (`keeper`), the others asking it; another takes over only while it is
// offline, and only when it left nothing undecided; and whoever renews first
// asks the others whether they have a newer one.

// A key is renewed this long before the app stops taking it.
const early = 60_000;
// How long the others have to say how often they saw it renewed, and what
// another server renewed to arrive here.
const answerMs = 10_000;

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

  constructor(
    private readonly host: FeatureHost,
    private readonly nameOf: (id: string) => string,
  ) {}

  private async signIn(id: string) {
    return (await readSecret(this.host, id))?.signIn;
  }

  // The key to send now, or none when it signs in without one; renewed first
  // when it is due, or is the one the app just refused.
  async key(id: string, refused?: string): Promise<string | undefined> {
    const has = await this.signIn(id);
    if (!has) return undefined;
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

  private async renew(id: string, has: SignIn) {
    const { host } = this;
    const online = host.servers();
    const [first] = online.toSorted(
      (a, b) => Number(a.cloud) - Number(b.cloud) || a.id.localeCompare(b.id),
    );
    const by = online.find((server) => server.id === has.keeper.id) ?? first;
    if (!by || by.id === host.id) return this.here(id, has.turn);
    await atMost(
      host.ask("renew", { id, turn: has.turn }, { hostId: by.id }),
      60_000,
      `${by.name} didn't renew ${this.nameOf(id)}'s sign-in. Try again.`,
    );
  }

  // How often this server saw one renewed.
  async turn(id: string) {
    return (await this.signIn(id))?.turn ?? 0;
  }

  // Renews one on this server, once for all who ask meanwhile.
  here(id: string, turn: number) {
    const going = this.going.get(id);
    if (going) return going;
    const work = this.work(id, turn).finally(() => this.going.delete(id));
    this.going.set(id, work);
    return work;
  }

  private async work(id: string, turn: number) {
    const { host } = this;
    const name = this.nameOf(id);
    const has = await this.signIn(id);
    if (!has) throw new Error(`${name} was disconnected.`);
    if (has.turn > turn) return;
    if (!has.refresh) return this.lost(id, has);
    const others = host.servers().filter((server) => server.id !== host.id);
    if (has.keeper.id !== host.id) {
      if (others.some((server) => server.id === has.keeper.id))
        throw new Error(
          `${has.keeper.name} renews ${name}'s sign-in. Try again.`,
        );
      if (has.renewing && has.renewing.id !== host.id)
        throw new Error(
          `${has.renewing.name} was renewing ${name}'s sign-in when it went offline. Turn it on again, or sign in to ${name} again on the Plugins page.`,
        );
    }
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
        refresh_token: has.refresh,
      });
    } catch (error) {
      // Nothing is known of one that got no answer: only this server may try
      // it again.
      if (!(error instanceof Refused)) throw error;
      await this.change(id, has, (now) => ({ ...now, renewing: undefined }));
      if (error.code === "invalid_grant") return this.lost(id, has);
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
      secret?.signIn?.id === of.id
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
