/**
 * The trial's rules, pure: what counts as an address, how many imports one
 * visitor may start, and the line imports wait in.
 *
 * Hyperliquid limits requests per server IP, not per visitor: every import
 * spends from the same minute as the owner's own tracker and charts. So
 * imports run one or two at a time, a wallet read in the last hour is not
 * read again, and one visitor IP may start only a few a day.
 */

/** A Hyperliquid wallet as pasted: 0x and forty hex characters, spaces around it forgiven. Lower case, or null. */
export function trialAddress(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? s.toLowerCase() : null;
}

/** How many times each key did something in the last `windowMs`. In memory: a restart forgives everyone, which is fine for a spend guard. */
export class WindowCap {
  private hits = new Map<string, number[]>();
  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  private recent(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs && t <= now);
    if (kept.length) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept;
  }

  /** Room for one more? */
  allows(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.max;
  }

  /** Count one. */
  take(key: string, now = Date.now()): void {
    const kept = this.recent(key, now);
    kept.push(now);
    this.hits.set(key, kept);
    if (this.hits.size > 10_000) for (const k of Array.from(this.hits.keys())) this.recent(k, now);
  }

  /** When the oldest counted hit falls out of the window: when to come back. */
  freeAt(key: string, now = Date.now()): number {
    const kept = this.recent(key, now);
    return kept.length < this.max ? now : kept[kept.length - this.max] + this.windowMs;
  }
}

export type JobState = "queued" | "running" | "done" | "failed";
export interface JobView<R> {
  state: JobState;
  /** Imports in line before this one (0 once it runs). */
  ahead: number;
  result?: R;
  error?: string;
}

/**
 * A line with at most `concurrency` jobs running. A key already waiting or
 * running is not queued twice: a second visitor pasting the same wallet, or
 * the same one pressing twice, joins the job already there.
 */
export class ImportQueue<R> {
  private waiting: { key: string; run: () => Promise<R> }[] = [];
  private running = new Set<string>();
  private views = new Map<string, JobView<R>>();
  private finished: string[] = [];

  constructor(
    private concurrency: number,
    private maxWaiting: number,
    /** Finished jobs remembered for their status page; older ones are forgotten. */
    private keepFinished = 500,
  ) {}

  /** Queue it; false when the line is full (try again shortly). */
  add(key: string, run: () => Promise<R>): boolean {
    if (this.running.has(key) || this.waiting.some((w) => w.key === key)) return true;
    if (this.waiting.length >= this.maxWaiting) return false;
    this.waiting.push({ key, run });
    this.views.set(key, { state: "queued", ahead: 0 });
    this.pump();
    return true;
  }

  /** Where a job stands, or null when it was never queued (or long forgotten). */
  view(key: string): JobView<R> | null {
    const v = this.views.get(key);
    if (!v) return null;
    if (v.state !== "queued") return { ...v };
    const i = this.waiting.findIndex((w) => w.key === key);
    return { ...v, ahead: Math.max(0, i) + this.running.size };
  }

  /** Is anything about it still to happen? */
  busy(key: string): boolean {
    return this.running.has(key) || this.waiting.some((w) => w.key === key);
  }

  /** Would a new key be turned away? */
  get full(): boolean {
    return this.waiting.length >= this.maxWaiting;
  }

  get size(): { running: number; waiting: number } {
    return { running: this.running.size, waiting: this.waiting.length };
  }

  private pump(): void {
    while (this.running.size < this.concurrency && this.waiting.length) {
      const job = this.waiting.shift()!;
      this.running.add(job.key);
      this.views.set(job.key, { state: "running", ahead: 0 });
      void Promise.resolve()
        .then(job.run)
        .then(
          (result) => this.views.set(job.key, { state: "done", ahead: 0, result }),
          (err: unknown) => this.views.set(job.key, { state: "failed", ahead: 0, error: String((err as Error)?.message ?? err).slice(0, 200) }),
        )
        .finally(() => {
          this.running.delete(job.key);
          this.finished.push(job.key);
          while (this.finished.length > this.keepFinished) {
            const old = this.finished.shift()!;
            if (!this.busy(old)) this.views.delete(old);
          }
          this.pump();
        });
    }
  }
}

/** A short wallet: "0x1234…abcd". */
export const shortWallet = (w: string): string => `${w.slice(0, 6)}…${w.slice(-4)}`;
