/**
 * One read shared by the requests of an isolate that want it at the same moment, without any of
 * them depending on the request that started it.
 *
 * On Cloudflare Workers a promise belongs to the request that created it. When that request ends
 * early (the visitor closed the tab, the platform cut it off) everything it had in flight stops
 * where it is: the promise never settles, its `finally` never runs, and awaiting it from another
 * request throws "This promise was created by a request that has since ended". A module-level
 * `pending ??= read()` is therefore a trap. One visitor who leaves during a store read of a few
 * milliseconds leaves a dead promise behind, and every later request of that isolate, /health and
 * every claim included, fails on it until Cloudflare recycles the isolate. The kill switch shared
 * its read that way from 2026-10-08 to 2026-12-14, when the testnet Worker was found answering
 * every request of one location with that sentence. Node has no such rule, so no offline suite
 * could show it; test-cancelled-request.ts runs the Worker in the real runtime for that reason.
 *
 * The rule here: a request may wait for another request's read, and never needs it.
 *
 *   - What is kept between requests is the ANSWER, a plain value, for `keepMs` from the moment its
 *     read started.
 *   - A read in flight is joined. Its answer, or its failure, is everybody's, so a burst on a stale
 *     answer still costs one read.
 *   - A read whose request is gone is dropped and replaced: the first request to notice (the
 *     runtime refuses the promise, or `joinMs` passes) reads for itself and the others join that
 *     one. `joinMs` has to be longer than the read's own deadline, so that only a dead read is ever
 *     given up on.
 */

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Longer than any read shared here takes to answer or to give up (the store's deadline is 2 s). */
export const JOIN_MS = 5_000;

/** The outcome of somebody else's read, or null when its request is gone or it took longer than `ms`. */
async function join<T>(outcome: Promise<Outcome<T>>, ms: number): Promise<Outcome<T> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms); // this request's own timer: it fires whatever happened to the other one
  });
  try {
    return await Promise.race([outcome, tooLong]);
  } catch {
    return null; // an outcome never rejects, so this is the runtime saying that its request has ended
  } finally {
    clearTimeout(timer);
  }
}

export class SharedRead<T> {
  private kept: { at: number; value: T } | null = null;
  private running: Promise<Outcome<T>> | null = null;
  /** Bumped by `put` and `forget`: a read that started before them is older than what they say. */
  private generation = 0;

  /** `keepMs` 0 keeps no answer and only shares the read in flight. */
  constructor(
    private readonly keepMs: number,
    private readonly joinMs: number = JOIN_MS,
  ) {}

  /** The kept answer, the answer of the read in flight, or the answer of `read`. Rejects with the read's own error. */
  async get(read: () => Promise<T>, now: number = Date.now()): Promise<T> {
    for (;;) {
      const kept = this.kept;
      // A little negative is the same moment seen by two requests; a clock that jumped back is not.
      if (kept && Math.abs(now - kept.at) < this.keepMs) return kept.value;
      const running = this.running;
      if (!running) return this.start(read, now);
      const outcome = await join(running, this.joinMs);
      if (outcome) {
        if (outcome.ok) return outcome.value;
        throw outcome.error;
      }
      // Nobody is behind that read any more. Whoever notices first replaces it; the rest join the replacement.
      if (this.running === running) return this.start(read, now);
    }
  }

  private async start(read: () => Promise<T>, now: number): Promise<T> {
    const generation = this.generation;
    const running = (async (): Promise<Outcome<T>> => {
      try {
        return { ok: true, value: await read() };
      } catch (error) {
        return { ok: false, error };
      }
    })();
    this.running = running;
    const outcome = await running;
    if (this.running === running) this.running = null;
    if (!outcome.ok) throw outcome.error; // a failure is never kept: the next request tries again
    if (this.generation === generation) this.kept = { at: now, value: outcome.value };
    return outcome.value;
  }

  /** This isolate knows the answer better than any read that is still out (a halt it has just written). */
  put(value: T, at: number = Date.now()): void {
    this.generation++;
    this.kept = { at, value };
  }

  /** The next `get` reads again, and a read that is still out may not bring the old answer back. */
  forget(): void {
    this.generation++;
    this.kept = null;
    this.running = null;
  }
}

/** The same, one per key. Bounded: at `maxKeys` it starts over, so a flood of different keys cannot grow it. */
export class SharedReads<T> {
  private readonly byKey = new Map<string, SharedRead<T>>();

  constructor(
    private readonly keepMs: number,
    private readonly maxKeys: number = 1,
    private readonly joinMs: number = JOIN_MS,
  ) {}

  get(key: string, read: () => Promise<T>, now?: number): Promise<T> {
    let one = this.byKey.get(key);
    if (!one) {
      if (this.byKey.size >= this.maxKeys) this.byKey.clear();
      one = new SharedRead<T>(this.keepMs, this.joinMs);
      this.byKey.set(key, one);
    }
    return one.get(read, now);
  }

  clear(): void {
    this.byKey.clear();
  }
}
