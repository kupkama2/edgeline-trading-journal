/**
 * A read's place in the queue for the venue's weight budget (server/hyperliquid.ts), which can change while it waits.
 *
 * Several callers can share one read (server/bar-store.ts). It then waits where the most urgent of them would, and is
 * dropped only when every one of them has gone.
 */
export type Lane = "now" | "chart" | "late" | "beside" | "ahead" | "background";
/** The least urgent first. */
const ORDER: Lane[] = ["background", "ahead", "beside", "late", "chart", "now"];
/** How long a read waits in a lane before it may use the next one's share. Somebody looks at what is read beside a chart; nobody does at the rest. */
const STEP_MS: Partial<Record<Lane, number>> = { beside: 30_000, ahead: 60_000 };

/** Everyone who asked for the read has gone. A status of its own, so it is not logged as the venue failing. */
export class ReadDropped extends Error {
  status = 499;
}

export class Turn {
  private askers: ((() => boolean) | undefined)[];
  private wake = () => {};

  /**
   * `gone`: whether whoever asked has left. A caller that says nothing is always waited for.
   * `yields`: nobody looks at the answer, so whatever its lane it lets a read somebody waits for go first.
   */
  constructor(
    public lane: Lane = "now",
    gone?: () => boolean,
    public yields = false,
  ) {
    this.askers = [gone];
  }

  get dropped(): boolean {
    return this.askers.every((gone) => gone?.() === true);
  }

  /**
   * The lane it may use after waiting this long: one up for each step, or charts opened one after the other could keep
   * a page's history waiting for good. Never past "late": when much is waiting it all grows old together, and a chart
   * opened then would queue behind it. The last of the minute stays with the orders.
   */
  laneAfter(waited: number): Lane {
    const step = STEP_MS[this.lane];
    if (!step) return this.lane;
    return ORDER[Math.min(ORDER.indexOf("late"), ORDER.indexOf(this.lane) + Math.floor(waited / step))];
  }

  /** How long until that lane is the next one up: a wait that went past it would miss the room it may then use. */
  nextStep(waited: number): number {
    const step = STEP_MS[this.lane];
    return !step || this.laneAfter(waited) === "late" ? Infinity : step - (waited % step);
  }

  /** Someone else wants the same read: moved up at once if they are more urgent. */
  join(other: Turn): void {
    this.askers.push(...other.askers);
    this.yields &&= other.yields;
    if (ORDER.indexOf(other.lane) <= ORDER.indexOf(this.lane)) return;
    this.lane = other.lane;
    this.wake();
  }

  /** Waits this long, or until the read is moved up. */
  wait(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      this.wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  }
}
