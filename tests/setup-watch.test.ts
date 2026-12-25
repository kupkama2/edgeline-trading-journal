import { describe, expect, it } from "vitest";
import { autoLeg, distR, missedR, newWatchState, stepWatch, tookIt, watchFigure, watchName, watchPrices, type WatchParams } from "../shared/setup-watch";
import { newFibState } from "../shared/terminal-rules";

const M = 60_000;
const T0 = Date.UTC(2026, 11, 7, 10, 0);
const bar = (i: number, h: number, l: number) => ({ t: T0 + i * M, h, l });
const H = 3_600_000;

/** A long on the 0.786 of an upward leg from 100 to 200: the limit at 121.4, stop at the leg's start, target at its high. */
const fibLong = (over: Partial<WatchParams> = {}): WatchParams => ({ long: true, kind: "fib", ratio: 0.786, price: null, stopCoeff: 1, targetCoeff: 0, stopOff: null, targetOff: null, nearR: 0.5, expires: T0 + 48 * H, ...over });
const legUp = () => newFibState({ t: T0 - 60 * M, p: 100 }, { t: T0 - M, p: 200 }, true, T0 - M);

describe("where a watched limit sits", () => {
  it("puts a fib setup on the leg's ratio, its stop and target on the leg's own levels", () => {
    const at = watchPrices(fibLong(), legUp())!;
    expect(at.entry).toBeCloseTo(121.4, 9);
    expect(at.stop).toBe(100);
    expect(at.target).toBe(200);
  });

  it("refuses a leg that runs the wrong way for the side", () => {
    expect(watchPrices(fibLong(), newFibState({ t: T0 - 60 * M, p: 200 }, { t: T0 - M, p: 100 }, true, T0))).toBeNull();
  });

  it("puts a price setup at its price, the stop and target at their distance", () => {
    const p: WatchParams = { ...fibLong(), kind: "level", ratio: null, price: 50, stopOff: 2, targetOff: 6 };
    expect(watchPrices(p, null)).toEqual({ entry: 50, stop: 48, target: 56 });
    expect(watchPrices({ ...p, long: false }, null)).toEqual({ entry: 50, stop: 52, target: 44 });
  });

  it("reads a leg off bars: the lowest low before the highest high for a long", () => {
    const bars = [bar(0, 12, 10), bar(1, 11, 8), bar(2, 15, 9), bar(3, 20, 14), bar(4, 18, 16)];
    expect(autoLeg(bars, true)).toEqual({ a: { t: T0 + M, p: 8 }, b: { t: T0 + 3 * M, p: 20 } });
    expect(autoLeg(bars, false)).toEqual({ a: { t: T0, p: 12 }, b: { t: T0 + M, p: 8 } });
    expect(autoLeg([bar(0, 10, 9)], true)).toBeNull();
  });
});

describe("a pass of a watch", () => {
  it("follows the leg's new high, so the level moves up with it", () => {
    const p = fibLong();
    const s = newWatchState(p, legUp());
    const out = stepWatch(p, s, [bar(0, 210, 205), bar(1, 220, 212)], 215, T0 + 10 * M);
    expect(out.status).toBe("live");
    expect(out.state.leg!.b.p).toBe(220);
    expect(out.state.entry).toBeCloseTo(220 - 120 * 0.786, 9);
    expect(out.state.target).toBe(220);
  });

  it("is touched on the live price, in the minute still forming and on the mid", () => {
    const p = fibLong();
    // The level is 121.4.
    expect(stepWatch(p, newWatchState(p, legUp()), [bar(0, 150, 121)], 130, T0 + 20_000).events[0]).toMatchObject({ kind: "touched", at: T0 });
    expect(stepWatch(p, newWatchState(p, legUp()), [{ t: T0 + 20_000, h: 121, l: 121 }], 121, T0 + 20_000).events[0]).toMatchObject({ kind: "touched", at: T0 + 20_000 });
  });

  it("tells once when price comes within the set distance in R", () => {
    const p = fibLong({ nearR: 0.5 });
    const s = newWatchState(p, legUp());
    // risk is 21.4; 0.5R above 121.4 is 132.1
    const far = stepWatch(p, s, [], 140, T0);
    expect(far.events).toEqual([]);
    const near = stepWatch(p, far.state, [], 130, T0 + M);
    expect(near.events.map((e) => e.kind)).toEqual(["near"]);
    expect(stepWatch(p, near.state, [], 129, T0 + 2 * M).events).toEqual([]);
  });

  it("records the touch and a win when the target comes before the stop", () => {
    const p = fibLong();
    const s = newWatchState(p, legUp());
    const bars = [bar(0, 190, 150), bar(1, 150, 121), bar(2, 170, 125), bar(3, 201, 180)];
    const out = stepWatch(p, s, bars, 199, T0 + 10 * M);
    expect(out.events.map((e) => e.kind)).toEqual(["touched", "won"]);
    expect(out.status).toBe("done");
    expect(out.state.entry).toBeCloseTo(121.4, 9);
    expect(out.state.r).toBeCloseTo(78.6 / 21.4, 9);
    expect(out.state.leg!.following).toBe(false);
  });

  it("scores the stop first as −1R, and a bar holding both as the stop", () => {
    const p = fibLong();
    const lost = stepWatch(p, newWatchState(p, legUp()), [bar(0, 150, 121), bar(1, 130, 99)], 99, T0 + 10 * M);
    expect(lost.state.r).toBe(-1);
    expect(lost.state.result).toBe("lost");
    const both = stepWatch(p, newWatchState(p, legUp()), [bar(0, 150, 121), bar(1, 205, 95)], 150, T0 + 10 * M);
    expect(both.state.r).toBe(-1);
  });

  it("keeps a touched setup live until stop or target, then resolves it on a later pass", () => {
    const p = fibLong();
    const first = stepWatch(p, newWatchState(p, legUp()), [bar(0, 150, 121), bar(1, 140, 125)], 130, T0 + 10 * M);
    expect(first.status).toBe("live");
    expect(first.state.phase).toBe("touched");
    const later = stepWatch(p, first.state, [bar(1, 140, 125), bar(5, 202, 190)], 201, T0 + 20 * M);
    expect(later.events.map((e) => e.kind)).toEqual(["won"]);
  });

  it("touches a price setup when a bar reaches it", () => {
    const p: WatchParams = { ...fibLong(), kind: "level", ratio: null, price: 50, stopOff: 2, targetOff: 6 };
    const s = newWatchState(p, null);
    expect(stepWatch(p, s, [bar(0, 55, 51)], 52, T0 + 5 * M).state.phase).toBe("waiting");
    const out = stepWatch(p, s, [bar(0, 55, 51), bar(1, 52, 49.5), bar(2, 57, 51)], 56, T0 + 5 * M);
    expect(out.state.r).toBe(3);
  });

  it("expires untouched at its time", () => {
    const p = fibLong({ expires: T0 + H });
    const out = stepWatch(p, newWatchState(p, legUp()), [], 180, T0 + 2 * H);
    expect(out.status).toBe("expired");
  });
});

describe("taken or skipped", () => {
  const w = { coin: "ABC", long: true, entry: 121.4, stop: 100, from: T0, touchedAt: T0 + H };
  it("finds his trade on the setup: same market and side, near the level, in time", () => {
    expect(tookIt([{ symbol: "ABC-USDC", direction: "long", entryPrice: 122, entryTime: new Date(T0 + 30 * M).toISOString(), status: "closed" }], w)).toBe(true);
    expect(tookIt([{ symbol: "ABC-USDC", direction: "short", entryPrice: 122, entryTime: new Date(T0 + 30 * M).toISOString(), status: "closed" }], w)).toBe(false);
    expect(tookIt([{ symbol: "ABC", direction: "long", entryPrice: 160, entryTime: new Date(T0 + 30 * M).toISOString(), status: "closed" }], w)).toBe(false);
    expect(tookIt([{ symbol: "ABC", direction: "long", entryPrice: 122, entryTime: new Date(T0 + 30 * M).toISOString(), status: "cancelled", cancelReason: "never_placed" }], w)).toBe(false);
  });

  it("totals what the skipped ones would have paid", () => {
    const m = missedR([
      { status: "done", state: { r: 3.5, taken: false } },
      { status: "done", state: { r: -1, taken: false } },
      { status: "done", state: { r: 2, taken: true } },
      { status: "expired", state: { r: null, taken: null } },
    ]);
    expect(m).toEqual({ forgone: 3.5, avoided: 1, net: 2.5, count: 2 });
  });
});

describe("words", () => {
  it("names a watch and its one figure", () => {
    expect(watchName(fibLong())).toBe("watch · long 0.786");
    expect(watchName({ long: false, kind: "level", ratio: null, price: 101.5 })).toBe("watch · short 101.5");
    expect(watchFigure("live", { phase: "waiting", entry: 100, stop: 90, r: null }, 105)).toBe("0.5R");
    expect(watchFigure("done", { phase: "touched", entry: 100, stop: 90, r: 3.67 }, 105)).toBe("+3.7R");
    expect(watchFigure("done", { phase: "touched", entry: 100, stop: 90, r: -1 }, 105)).toBe("−1R");
    expect(distR({ entry: 100, stop: 90 }, null)).toBeNull();
  });
});
