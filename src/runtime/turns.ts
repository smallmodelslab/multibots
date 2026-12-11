// How long a view of the screen that went away by itself, as when its
// network dropped, keeps the screen the user's, for them to come back to it.
const lingers = 30_000;

const cut =
  "The user took over the screen, so this was stopped partway. They are done now. The screen may have changed: look at it again before you go on.";
const stale =
  "The user took over the screen since you last looked at it, and is done now. This was not run, as the screen may have changed: look at it again first.";

// The turns the user and the bots take on a server's screen. It is the
// bots' until the user takes it in a view of it (`screen.view`), by its
// session, and theirs again once that view is closed. Meanwhile what a bot
// was doing there is stopped and what any asks to do waits; and code a bot
// wrote for the screen as it was before is not run on what the user left.
export class Turns {
  // The views the user has it in, each with the timer that ends it once its
  // view went away.
  private readonly views = new Map<string, NodeJS.Timeout | null>();
  // How many times the user gave it back.
  private ended = 0;
  private readonly waiting = new Set<() => void>();
  private readonly running = new Set<AbortController>();

  take(view: string) {
    // One the user came back from.
    for (const [each, going] of this.views) if (going) this.give(each);
    this.views.set(view, null);
    for (const each of this.running) each.abort();
  }

  give(view: string) {
    const going = this.views.get(view);
    if (going === undefined) return;
    if (going) clearTimeout(going);
    this.views.delete(view);
    if (this.views.size) return;
    this.ended += 1;
    for (const done of [...this.waiting]) done();
  }

  // A view went away without being closed.
  lose(view: string) {
    if (this.views.get(view) !== null) return;
    this.views.set(
      view,
      setTimeout(() => this.give(view), lingers),
    );
  }

  close() {
    for (const view of [...this.views.keys()]) this.give(view);
  }

  // Settles once the screen is the bots', `onWait` told while it isn't.
  private async free(
    signal?: AbortSignal,
    onWait?: (waiting: boolean) => void,
  ) {
    if (!this.views.size) return;
    onWait?.(true);
    while (this.views.size) {
      signal?.throwIfAborted();
      await new Promise<void>((done) => {
        const go = () => {
          this.waiting.delete(go);
          signal?.removeEventListener("abort", go);
          done();
        };
        this.waiting.add(go);
        signal?.addEventListener("abort", go, { once: true });
      });
    }
    signal?.throwIfAborted();
    onWait?.(false);
  }

  // What a bot's run does there with one of its tools, the computer's or
  // Chrome's: `act` when the screen is the bots', stopped once the user takes
  // it. `said` tells the bot what came of that instead, and whether it had
  // begun. What only looks (`looks`) is run on whatever the user left.
  forRun(onWait?: (waiting: boolean) => void) {
    // How many turns of the user's the bot knows of; null before it looked.
    let known: number | null = null;
    return async <T>(
      act: (signal: AbortSignal) => Promise<T>,
      said: (text: string, begun: boolean) => T,
      { looks = false, signal }: { looks?: boolean; signal?: AbortSignal } = {},
    ): Promise<T> => {
      // Read before it waits: each of those waiting together is of before.
      const before = known;
      await this.free(signal, onWait);
      known = this.ended;
      if (!looks && before !== null && before !== known)
        return said(stale, false);
      const taken = new AbortController();
      this.running.add(taken);
      try {
        return await act(
          signal ? AbortSignal.any([signal, taken.signal]) : taken.signal,
        );
      } catch (error) {
        if (!taken.signal.aborted || signal?.aborted) throw error;
      } finally {
        this.running.delete(taken);
      }
      await this.free(signal, onWait);
      known = this.ended;
      return said(cut, true);
    };
  }
}
