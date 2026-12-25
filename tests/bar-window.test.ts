import { describe, expect, it } from "vitest";
import { barWindow } from "../shared/bar-window";

describe("the bars of a long strip that are drawn", () => {
  it("draws every bar of a short strip", () => {
    expect(barWindow(40, 0, 1100, 27.5)).toEqual({ from: 0, to: 40 });
    expect(barWindow(1, 0, 320, 320)).toEqual({ from: 0, to: 1 });
  });

  it("draws nothing for no bars, and the first bars before the strip is measured", () => {
    expect(barWindow(0, 0, 1000, 10)).toEqual({ from: 0, to: 0 });
    expect(barWindow(10_000, 0, 0, 0)).toEqual({ from: 0, to: 400 });
    expect(barWindow(120, 0, 0, 0)).toEqual({ from: 0, to: 120 });
    expect(barWindow(10_000, NaN, 1000, 10)).toEqual({ from: 0, to: 400 });
  });

  it("covers what is in view with a screen to spare on each side, wherever the strip is scrolled", () => {
    const count = 9_745;
    for (const view of [320, 760, 1100, 2400]) {
      for (let left = 0; left <= count * 10 - view; left += 37) {
        const w = barWindow(count, left, view, 10);
        const first = Math.floor(left / 10);
        const last = Math.min(count, Math.ceil((left + view) / 10));
        const spare = Math.ceil(view / 10);
        expect(w.from).toBeLessThanOrEqual(Math.max(0, first - spare));
        expect(w.to).toBeGreaterThanOrEqual(Math.min(count, last + spare));
        // And no more than a few screens of them: that is the point.
        expect(w.to - w.from).toBeLessThanOrEqual(3 * spare + 3 * 25 + 3);
      }
    }
  });

  it("moves in steps: a few pixels of scrolling keeps the same bars", () => {
    const seen = new Set<string>();
    for (let left = 5_000; left < 6_000; left++) seen.add(JSON.stringify(barWindow(9_745, left, 1100, 10)));
    // A thousand pixels is a hundred bars: four steps of twenty-five, so at most five windows.
    expect(seen.size).toBeLessThanOrEqual(5);
  });

  it("draws the end of the strip when it is scrolled past it", () => {
    const w = barWindow(500, 90_000, 1000, 10);
    expect(w.to).toBe(500);
    expect(w.from).toBeLessThan(500 - 100);
    expect(w.from).toBeGreaterThanOrEqual(0);
  });
});
