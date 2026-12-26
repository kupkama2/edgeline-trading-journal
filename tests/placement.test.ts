import { describe, expect, it } from "vitest";
import { STOP_WIDTHS, exitsApart, parseReplay, placement, replayTrade } from "@shared/placement";
import type { Candle } from "@shared/binance";

const T0 = Date.parse("2026-03-10T12:00:00Z");
const BAR = 300;
/** Bars from `from` minutes off the entry, each given as [high, low]; open and close sit mid-bar. */
const bars = (fromMin: number, hl: [number, number][]): Candle[] => hl.map(([h, l], i) => ({ t: T0 + (fromMin + i * 5) * 60_000, o: (h + l) / 2, h, l, c: (h + l) / 2 }));
/** A flat day before the entry, between 95 and 105. */
const day = bars(-24 * 60, Array.from({ length: 288 }, () => [105, 95] as [number, number]));
const long = { direction: "long", entryPrice: 100, initialStop: 98, initialTarget: 106, entryTime: new Date(T0).toISOString() };

describe("a trade played again on the candles", () => {
  it("reads the plan, the reach each way, and the day before", () => {
    // Dips to 99 (half the stop), then runs to the 106 target.
    const f = replayTrade(long, [...day, ...bars(0, [[101, 99], [103, 100], [106.5, 102], [107, 105]])], BAR)!;
    expect(f).toMatchObject({ how: "target", T: 3, held: 3, mae: 0.5, bar: 300, after: null });
    // The entry sat mid-range of the day before, and the stop inside it.
    expect(f.pos).toBeCloseTo(0.5, 5);
    expect(f.swing).toBe(false);
    // A stop half as wide is touched exactly by the dip: it counts as stopped. Wider stops win less per trade.
    expect(f.w).toEqual([-1, 4, 3, 2, 1.5]);
    expect(f.w).toHaveLength(STOP_WIDTHS.length);
    // It never came back to the entry after +1R: a breakeven stop changes nothing.
    expect(f.be).toEqual([3, 3, 3]);
  });
  it("moves the stop to the entry once price has reached the mark", () => {
    // Up 1.5R, back through the entry, then on to the target.
    const back = replayTrade(long, [...day, ...bars(0, [[103.2, 100.5], [102, 99.8], [106.5, 101]])], BAR)!;
    expect(back).toMatchObject({ how: "target", held: 3 });
    expect(back.be).toEqual([0, 0, 3]);
    // Up 1R and then to the stop: the breakeven stop saves the loss.
    const round = replayTrade(long, [...day, ...bars(0, [[102.1, 100.5], [101, 97.5], [99, 97]])], BAR)!;
    expect(round).toMatchObject({ how: "stop", held: -1 });
    expect(round.be).toEqual([0, -1, -1]);
  });
  it("counts a bar that touches both as the stop, and sees the target reached afterwards", () => {
    const f = replayTrade(long, [...day, ...bars(0, [[100.5, 99.5], [106.2, 97.9], [107, 101], [106, 104]])], BAR)!;
    expect(f).toMatchObject({ how: "stop", held: -1 });
    expect(f.after).toBeGreaterThanOrEqual(f.T);
    // A stop twice as wide would have stayed in and reached the target at half the size.
    expect(f.w[STOP_WIDTHS.indexOf(2)]).toBe(1.5);
  });
  it("mirrors a short, and says nothing of the day before when the bars are not there", () => {
    const short = { ...long, direction: "short", initialStop: 102, initialTarget: 96 };
    const f = replayTrade(short, bars(0, [[101, 99], [100, 97], [98, 95.5]]), BAR)!;
    expect(f).toMatchObject({ how: "target", T: 2, pos: null, run24: null, swing: null });
    expect(replayTrade({ ...long, initialStop: null }, day, BAR)).toBeNull();
  });
  it("survives its own JSON and refuses another version's", () => {
    const f = replayTrade(long, [...day, ...bars(0, [[101, 99], [103, 100], [106.5, 102]])], BAR)!;
    expect(parseReplay(JSON.stringify(f))).toEqual(f);
    expect(parseReplay(JSON.stringify({ ...f, v: 0 }))).toBeNull();
    expect(parseReplay('{"v":2,"none":"2026-03-10"}')).toBeNull();
  });
});

describe("placement over the replayed trades", () => {
  it("adds up plan against actual, the stop widths and the stop-outs", () => {
    const win = replayTrade(long, [...day, ...bars(0, [[101, 99], [103, 100], [106.5, 102]])], BAR)!;
    const loss = replayTrade(long, [...day, ...bars(0, [[100.2, 99.5], [100, 97.9], [107, 101]])], BAR)!;
    const p = placement([
      { f: win, actual: 1, short: false },
      { f: loss, actual: -1, short: true },
    ])!;
    expect(p).toMatchObject({ n: 2, fine: 2, held: 2, actual: 0 });
    expect(p.stops).toMatchObject({ n: 1, neverWorked: 1, reachedTarget: 1, savedBy2: 1 });
    // The plan's winner was closed at a third of its target.
    expect(p.managed).toMatchObject({ winnersHeld: 3, winnersActual: 1, cutEarly: 1, losersHeld: -1, losersActual: -1 });
    expect(p.side.map((b) => b.n)).toEqual([1, 1]);
    expect(placement([])).toBeNull();
  });
});

describe("the exits to look at", () => {
  const row = (how: "target" | "stop" | "open", held: number, actual: number) => ({ f: { how, held }, actual });
  it("lists a stop moved or ignored, which cost the most, before one that did a little better", () => {
    const rows = [row("stop", -1, -1.04), row("stop", -1, -0.4), row("stop", -1, -3), row("stop", -1, -2.5), row("target", 2, 1.2), row("open", 0.3, -1)];
    const { list, better, worse } = exitsApart(rows, "stop");
    expect(list.map((r) => r.actual)).toEqual([-3, -2.5, -0.4]);
    expect([better, worse]).toEqual([1, 2]);
  });
  it("lists a target left early though more than half of it was made, and one held past it", () => {
    const { list, better, worse } = exitsApart([row("target", 2, 1.3), row("target", 2, 1.95), row("target", 2, 3)], "target");
    expect(list.map((r) => r.actual)).toEqual([3, 1.3]);
    expect([better, worse]).toEqual([1, 1]);
  });
});
