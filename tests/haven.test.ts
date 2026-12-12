import { describe, expect, it } from "vitest";
import { compression } from "../shared/haven";
import type { Bar } from "../shared/indicators";

const along = (closes: number[], wick = 0.5): Bar[] =>
  closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { t: i * 60_000, o, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, c };
  });
/** A flat, noisy stretch around 100, from a fixed seed. */
const flat = (n: number) => {
  let seed = 3;
  return Array.from({ length: n }, () => 100 + ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2);
};

describe("compression", () => {
  it("says nothing on too few bars", () => {
    expect(compression(along(flat(300)))).toEqual({ times: [], marks: [] });
  });

  it("holds through a flat stretch and exits up when price and the band leave", () => {
    const closes = [...Array.from({ length: 200 }, () => 99), ...Array.from({ length: 200 }, () => 101), ...Array.from({ length: 60 }, () => 100.7), ...Array.from({ length: 80 }, (_, i) => 101 + i * 1.5)];
    const c = compression(along(closes));
    expect(c.times[0]).toBe(319 * 60_000);
    const last = c.marks[c.marks.length - 1];
    expect(last).toMatchObject({ kind: "exit", dir: 1 });
    expect(last.t).toBeGreaterThanOrEqual(460 * 60_000);
    // Nothing is inside the compression after its exit.
    expect(Math.max(...c.times)).toBeLessThan(last.t);
  });

  it("is no compression in a steady trend", () => {
    const c = compression(along(Array.from({ length: 500 }, (_, i) => 100 + i)));
    expect(c.times).toEqual([]);
  });

  it("marks a close outside that comes straight back as a fake break", () => {
    // The averages a little apart, price settled between them, one close over the top, then back inside.
    const closes = [...Array.from({ length: 200 }, () => 99), ...Array.from({ length: 200 }, () => 101), ...Array.from({ length: 60 }, () => 100.7), 101.5, 100.75];
    const c = compression(along(closes));
    expect(c.marks.filter((m) => m.t >= 460 * 60_000)).toEqual([{ t: 461 * 60_000, kind: "fake", dir: 1 }]);
  });
});
