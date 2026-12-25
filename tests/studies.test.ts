import { describe, expect, it } from "vitest";
import { bollinger, ema, macd, rsi, stochastic } from "../shared/indicators";

const last = (v: number[]) => v[v.length - 1];

describe("the common studies", () => {
  it("RSI: Wilder's own worked example", () => {
    // The fourteen-day example his method is usually taught with: 70.46 on the first day it can be read.
    const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0];
    const r = rsi(c);
    expect(r).toHaveLength(c.length);
    expect(Number.isFinite(r[13])).toBe(false);
    expect(r[14]).toBeCloseTo(70.46, 1);
    expect(r[15]).toBeCloseTo(66.25, 1);
  });
  it("RSI: 100 when it only rises, 0 when it only falls", () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(last(rsi(up))).toBeCloseTo(100);
    expect(last(rsi([...up].reverse()))).toBeCloseTo(0);
  });
  it("Bollinger: the average and two deviations either side", () => {
    const v = Array.from({ length: 20 }, (_, i) => (i % 2 ? 12 : 8));
    const b = bollinger(v);
    expect([last(b.mid), last(b.up), last(b.low)]).toEqual([10, 14, 6]);
    expect(Number.isFinite(b.mid[18])).toBe(false);
  });
  it("MACD: the averages' difference, and what is left over its signal", () => {
    const v = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 7) * 5 + i / 10);
    const m = macd(v);
    expect(last(m.macd)).toBeCloseTo(last(ema(v, 12)) - last(ema(v, 26)), 6);
    expect(last(m.hist)).toBeCloseTo(last(m.macd) - last(m.signal), 6);
  });
  it("Stochastic: 100 at the top of the range, 0 at the bottom, no number lost on a flat market", () => {
    const bar = (c: number, h = c, l = c) => ({ t: 0, o: c, h, l, c });
    const up = Array.from({ length: 30 }, (_, i) => bar(100 + i));
    expect(last(stochastic(up).k)).toBeCloseTo(100);
    expect(last(stochastic([...up].reverse()).k)).toBeCloseTo(0);
    const flat = last(stochastic(Array.from({ length: 30 }, () => bar(5))).k);
    expect(flat >= 0 && flat <= 100).toBe(true);
  });
});
