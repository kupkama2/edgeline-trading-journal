import { describe, expect, it } from "vitest";
import { barsDrawn, barsInGroups, barWindow, STEP } from "../shared/bar-window";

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

describe("the bars drawn, by their place in the strip", () => {
  const win = { from: 400, to: 700 };
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);

  it("is the window at its own offset, with the first and the last bar of all", () => {
    expect(barsDrawn(9_745, win, null)).toEqual([0, ...range(400, 700), 9_744]);
    // The unmeasured window starts at the first bar: nothing is drawn twice.
    expect(barsDrawn(9_745, { from: 0, to: 400 }, null)).toEqual([...range(0, 400), 9_744]);
    expect(barsDrawn(9_745, { from: 9_500, to: 9_745 }, null)).toEqual([0, ...range(9_500, 9_745)]);
  });

  it("draws every bar of a short strip once, whichever has focus", () => {
    for (const focus of [null, 0, 17, 39]) expect(barsDrawn(40, { from: 0, to: 40 }, focus)).toEqual(range(0, 40));
    expect(barsDrawn(1, { from: 0, to: 1 }, 0)).toEqual([0]);
    expect(barsDrawn(0, { from: 0, to: 0 }, null)).toEqual([]);
  });

  it("keeps the focused bar and its neighbours when they are scrolled out of the window", () => {
    expect(barsDrawn(9_745, win, 120)).toEqual([0, 119, 120, 121, ...range(400, 700), 9_744]);
    expect(barsDrawn(9_745, win, 5_000)).toEqual([0, ...range(400, 700), 4_999, 5_000, 5_001, 9_744]);
    // At the window's edges and the strip's ends, each bar still once and in order.
    expect(barsDrawn(9_745, win, 399)).toEqual([0, 398, 399, ...range(400, 700), 9_744]);
    expect(barsDrawn(9_745, win, 700)).toEqual([0, ...range(400, 701), 701, 9_744]);
    expect(barsDrawn(9_745, win, 0)).toEqual([0, 1, ...range(400, 700), 9_744]);
    expect(barsDrawn(9_745, win, 9_744)).toEqual([0, ...range(400, 700), 9_743, 9_744]);
  });

  it("is always in order, without repeats, inside the strip, and holds the window and the focused bar", () => {
    const count = 1_003;
    for (let left = 0; left <= count * 10; left += 613) {
      const w = barWindow(count, left, 760, 10);
      for (const focus of [null, 0, 1, 250, w.from - 1, w.from, w.to - 1, w.to, count - 1, count, -1, 2.5]) {
        const drawn = barsDrawn(count, w, focus);
        for (let k = 1; k < drawn.length; k++) expect(drawn[k]).toBeGreaterThan(drawn[k - 1]);
        expect(drawn[0]).toBe(0);
        expect(drawn[drawn.length - 1]).toBe(count - 1);
        expect(drawn.filter((i) => i >= w.from && i < w.to)).toEqual(range(w.from, w.to));
        if (focus != null && Number.isInteger(focus) && focus >= 0 && focus < count) expect(drawn).toContain(focus);
        // The window and at most five more.
        expect(drawn.length).toBeLessThanOrEqual(w.to - w.from + 5);
      }
    }
  });

  it("ignores a focus left over from a longer list, and a window past the end", () => {
    expect(barsDrawn(50, { from: 0, to: 50 }, 80)).toEqual(range(0, 50));
    expect(barsDrawn(50, { from: 20, to: 400 }, null)).toEqual([0, ...range(20, 50)]);
  });
});

describe("the bars drawn, in fixed groups", () => {
  it("is every group of the strip, holding the drawn bars in order, each in its own group", () => {
    for (const [count, focus] of [[9_745, null], [9_745, 5_000], [9_745, 5_024], [1_000, 0], [26, 25], [25, 3], [1, 0]] as const) {
      const w = barWindow(count, 4_000, 1_100, 10);
      const groups = barsInGroups(count, w, focus);
      expect(groups).toHaveLength(Math.ceil(count / STEP));
      expect(groups.flat()).toEqual(barsDrawn(count, w, focus));
      groups.forEach((g, at) => g.forEach((i) => expect(Math.floor(i / STEP)).toBe(at)));
    }
    expect(barsInGroups(0, { from: 0, to: 0 }, null)).toEqual([]);
  });

  it("changes one group at each end when the window moves a step", () => {
    const count = 9_745;
    for (const view of [320, 760, 1_100, 1_357]) {
      let was = barsInGroups(count, barWindow(count, 20_000, view, 10), null);
      for (let left = 20_000 + STEP * 10; left < 24_000; left += STEP * 10) {
        const now = barsInGroups(count, barWindow(count, left, view, 10), null);
        const changed = now.filter((g, at) => g.length !== was[at].length);
        expect(changed.map((g) => g.length).sort((a, b) => a - b)).toEqual([0, STEP]);
        was = now;
      }
    }
  });
});
