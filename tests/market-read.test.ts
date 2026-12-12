import { describe, expect, it } from "vitest";
import { bandSignals, type Bar } from "../shared/indicators";
import { horizons, readArrow, readTimeframe, READ_MIN_BARS, weeklyBars } from "../shared/market-read";

/** Bars along a path of closes, each with a small wick either side. */
const along = (closes: number[], wick = 0.3): Bar[] =>
  closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { t: i * 60_000, o, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, c };
  });
/** A steady climb with a regular wobble, so RSI and the swings have something to read. */
const climb = (n: number, step: number) => Array.from({ length: n }, (_, i) => 100 + i * step + Math.sin(i / 3) * 6 * step);

describe("readTimeframe", () => {
  it("gives nothing on too few bars", () => {
    expect(readTimeframe(along(climb(READ_MIN_BARS - 1, 1)))).toBeNull();
  });

  it("reads a steady climb as a long trend", () => {
    const r = readTimeframe(along(climb(200, 1)))!;
    expect(r.score).toBeGreaterThan(60);
    expect(r.reg).toBe(1);
    expect(r.st).toBe(1);
    expect(r.rsi).toBeGreaterThan(60);
    expect(r.agree).toBeGreaterThanOrEqual(4);
    // What it rests on can be drawn: averages stacked up under price, swings inside the 50-bar range.
    expect(r.track.e13).toBeGreaterThan(r.track.e32);
    expect(r.history).toHaveLength(100);
    expect(r.history[99]).toBe(r.score);
    expect(r.track.swingHigh!).toBeLessThanOrEqual(r.track.rangeHigh);
    expect(r.track.swingLow!).toBeLessThan(r.track.swingHigh!);
  });

  it("mirrors a steady fall", () => {
    const up = readTimeframe(along(climb(200, 1)))!;
    const down = readTimeframe(along(climb(200, 1).map((c) => 500 - c)))!;
    expect(down.score).toBeCloseTo(-up.score, 6);
    expect(down.reg).toBe(1);
    expect(down.st).toBe(-1);
  });

  it("calls a sideways chop a range with a small score", () => {
    // Noise around a flat price, from a fixed seed.
    let seed = 7;
    const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 4;
    const r = readTimeframe(along(Array.from({ length: 300 }, () => 100 + noise())))!;
    expect(r.reg).toBe(-1);
    expect(Math.abs(r.score)).toBeLessThan(60);
    expect(r.rpos).toBeGreaterThanOrEqual(0);
    expect(r.rpos).toBeLessThanOrEqual(1);
  });

  it("stays inside -100 to +100", () => {
    const r = readTimeframe(along(Array.from({ length: 200 }, (_, i) => 100 + i * 5)))!;
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.score).toBeGreaterThanOrEqual(80);
  });
});

describe("horizons", () => {
  const at = (score: number) => ({ ...readTimeframe(along(climb(200, 1)))!, score });
  it("weights the higher timeframe 60%", () => {
    const h = horizons(at(100), at(0), at(50), at(-100))!;
    expect(h.scalp).toBeCloseTo(40);
    expect(h.intraday).toBeCloseTo(30);
    expect(h.swing).toBeCloseTo(-40);
    expect(h.turn).toBe("turning up");
  });
  it("names agreement and waits for all four", () => {
    expect(horizons(at(60), at(60), at(60), at(60))!.turn).toBe("all up");
    expect(horizons(at(-60), at(-60), at(60), at(60))!.turn).toBe("dip in an uptrend");
    expect(horizons(at(60), null, at(60), at(60))).toBeNull();
  });
  it("draws the arrows at the TradingView thresholds", () => {
    expect([60, 20, 0, -20, -60].map(readArrow).join("")).toBe("▲↗→↘▼");
  });
});

describe("bandSignals", () => {
  it("marks the flip and one held pullback, then waits for a new high", () => {
    // Down, then up: one flip. Then a dip to the 13 that closes back over it.
    const closes = [...Array.from({ length: 60 }, (_, i) => 200 - i), ...Array.from({ length: 60 }, (_, i) => 141 + i * 1.5)];
    const dip = closes.length;
    closes.push(closes[dip - 1] - 1, closes[dip - 1] + 1);
    const bars = along(closes);
    bars[dip].l = 0; // a wick through the whole band
    const marks = bandSignals(bars);
    const flips = marks.filter((m) => m.kind === "flip");
    expect(flips).toHaveLength(1);
    expect(flips[0].dir).toBe(1);
    const held = marks.filter((m) => m.kind === "held");
    expect(held).toHaveLength(1);
    expect(held[0].t).toBe(bars[dip].t);
    // A second wick straight after, with no new high in between: no second dot.
    const again = [...bars.slice(0, dip + 1), { ...bars[dip], t: bars[dip].t + 60_000, h: bars[dip].h - 1 }];
    expect(bandSignals(again).filter((m) => m.kind === "held")).toHaveLength(1);
  });

  it("marks a touch that closed on the wrong side, and the hold that follows", () => {
    const closes = Array.from({ length: 120 }, (_, i) => 100 + i);
    const bars = along(closes);
    const n = bars.length;
    // A sharp close under the 13 while the averages are still stacked up, then a close back over it.
    bars.push({ t: n * 60_000, o: 219, h: 219.3, l: 205, c: 206 }, { t: (n + 1) * 60_000, o: 206, h: 222, l: 205.7, c: 221 });
    const marks = bandSignals(bars).filter((m) => m.t >= n * 60_000);
    expect(marks.map((m) => m.kind)).toEqual(["touch", "held"]);
  });
});

describe("weeklyBars", () => {
  it("folds days into Monday weeks", () => {
    const DAY = 86_400_000;
    const mon = Date.UTC(2026, 11, 7); // a Monday
    const days: Bar[] = Array.from({ length: 10 }, (_, i) => ({ t: mon - 2 * DAY + i * DAY, o: 10 + i, h: 20 + i, l: 5 + i, c: 11 + i }));
    const w = weeklyBars(days);
    expect(w.map((k) => k.t)).toEqual([mon - 7 * DAY, mon, mon + 7 * DAY]);
    // The middle week is days 2 to 8: opens at the first, closes at the last, widest high and low.
    expect(w[1]).toEqual({ t: mon, o: 12, h: 28, l: 7, c: 19 });
  });
});

describe("the table's place on the chart", () => {
  it("is pulled back inside the chart and never left bigger than it", async () => {
    const { fitPlace } = await import("../client/src/components/market-read");
    // Dragged far off the bottom left: back against the edges.
    expect(fitPlace({ right: 5000, top: 5000, zoom: 1 }, 400, 200, 900, 500)).toEqual({ right: 500, top: 300, zoom: 1 });
    // Sized past the chart: no wider than the chart.
    expect(fitPlace({ right: 0, top: 0, zoom: 9 }, 700, 200, 900, 500).zoom).toBeCloseTo(900 / 700);
    // A broken saved value: the default, not a table nobody can see.
    const p = fitPlace({ right: NaN, top: NaN, zoom: NaN }, 400, 200, 900, 500);
    expect(Number.isFinite(p.right) && Number.isFinite(p.top) && p.zoom > 0).toBe(true);
  });
});
