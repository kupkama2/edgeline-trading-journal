import { describe, expect, it } from "vitest";
import { foldBars, foldWithLive, withLiveBars } from "../client/src/lib/timeframes";

const M = 60_000;
const H = 60 * M;
const D = 24 * H;

/** A small repeatable generator, so a failure can be run again. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function bars(from: number, step: number, n: number, rand: () => number, withFlow = true) {
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = Math.max(1, p + (rand() - 0.5) * 4);
    const v = Math.round(rand() * 1000);
    return { t: from + i * step, o, h: Math.max(o, p) + rand(), l: Math.min(o, p) - rand(), c: p, ...(withFlow ? { v, tb: Math.round(v * rand()) } : {}) };
  });
}

describe("the live bars on the history's end", () => {
  it("replaces the last bar, adds later ones and leaves out older ones", () => {
    const hist = bars(0, M, 5, rng(1));
    const again = { ...hist[4], c: 7 };
    const next = { ...hist[4], t: 5 * M };
    const old = { ...hist[2], c: 999 };
    const out = withLiveBars(hist, [old, again, next]);
    expect(out.length).toBe(6);
    expect(out[4]).toBe(again);
    expect(out[5]).toBe(next);
    expect(out[2]).toBe(hist[2]);
    // The history itself is not touched.
    expect(hist.length).toBe(5);
    expect(hist[4].c).not.toBe(7);
  });
});

describe("a folded timeframe kept current by the stream", () => {
  const cases: { name: string; step: number; ms: number; from: number }[] = [
    { name: "3m from 1m", step: M, ms: 3 * M, from: 1_700_000_040_000 },
    { name: "45m from 15m", step: 15 * M, ms: 45 * M, from: 1_700_000_100_000 - (1_700_000_100_000 % (15 * M)) },
    { name: "2h from 1h", step: H, ms: 2 * H, from: 472_222 * H },
    { name: "1w from 1d (weeks from Monday)", step: D, ms: 7 * D, from: 19_700 * D },
  ];
  for (const c of cases) {
    it(`${c.name}: the same bars as folding everything again`, () => {
      const rand = rng(c.step + c.ms);
      for (let n = 1; n <= 40; n++) {
        const hist = bars(c.from, c.step, n, rand, n % 5 !== 0);
        const folded = foldBars(hist, c.ms);
        const kept = JSON.stringify(folded);
        const end = hist[n - 1].t;
        // The forming bar ticking, the next bars opening (as many as the stream holds), and one from before the end.
        const pool = bars(end - c.step, c.step, 7, rand, n % 5 !== 0);
        for (let take = 0; take <= pool.length; take++) {
          for (let skip = 0; skip + take <= pool.length; skip++) {
            const live = pool.slice(skip, skip + take);
            expect(foldWithLive(hist, folded, live, c.ms)).toEqual(foldBars(withLiveBars(hist, live), c.ms));
          }
        }
        // What was folded once is not changed by the ticks: the next tick builds on it again.
        expect(JSON.stringify(folded)).toBe(kept);
      }
    });
  }

  it("folds everything when there is no history, or the fold handed in is another history's", () => {
    const rand = rng(9);
    const live = bars(10 * H, H, 3, rand);
    expect(foldWithLive([], [], live, 2 * H)).toEqual(foldBars(live, 2 * H));
    const hist = bars(0, H, 9, rand);
    const other = foldBars(bars(100 * H, H, 9, rand), 2 * H);
    expect(foldWithLive(hist, other, live, 2 * H)).toEqual(foldBars(withLiveBars(hist, live), 2 * H));
  });

  it("copes with a gap in the history under the last bar", () => {
    const rand = rng(4);
    const hist = bars(0, M, 12, rand).filter((_, i) => i !== 10);
    const folded = foldBars(hist, 5 * M);
    const live = bars(11 * M, M, 4, rand);
    expect(foldWithLive(hist, folded, live, 5 * M)).toEqual(foldBars(withLiveBars(hist, live), 5 * M));
  });
});
