/**
 * A read's place in the queue for the venue's weight budget (server/hyperliquid.ts), which can change while it waits.
 *
 * Several callers can share one read (server/bar-store.ts). It then waits where the most urgent of them would, and is
 * dropped only when every one of them has gone.
 */
export type Lane = "now" | "chart" | "late" | "beside" | "ahead" | "background";
/** The least urgent first. */
const ORDER: Lane[] = ["background", "ahead", "beside", "late", "chart", "now"];

/** Everyone who asked for the read has gone. A status of its own, so it is not logged as the venue failing. */
export class ReadDropped extends Error {
  status = 499;
}

export class Turn {
  private askers: ((() => boolean) | undefined)[];
  private wake = () => {};

  /** `gone`: whether whoever asked has left. A caller that says nothing is always waited for. */
  constructor(
    public lane: Lane = "now",
    gone?: () => boolean,
  ) {
    this.askers = [gone];
  }

  get dropped(): boolean {
    return this.askers.every((gone) => gone?.() === true);
  }

  /**
   * The lane it may use after waiting this long: one up for each minute, or charts opened one after the other could keep
   * a page's history waiting for good. Never past "late": when much is waiting it all grows old together, and a chart
   * opened then would queue behind it. The last of the minute stays with the orders.
   */
  laneAfter(waited: number): Lane {
    if (this.lane !== "ahead" && this.lane !== "beside") return this.lane;
    return ORDER[Math.min(ORDER.indexOf("late"), ORDER.indexOf(this.lane) + Math.floor(waited / 60_000))];
  }

  /** Someone else wants the same read: moved up at once if they are more urgent. */
  join(other: Turn): void {
    this.askers.push(...other.askers);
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
