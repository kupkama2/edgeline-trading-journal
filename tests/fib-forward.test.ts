import { describe, expect, it } from "vitest";
import { fibForward } from "../shared/fib-forward";

// A leg from 100 (bar 0) up to 200 (bar 4), then a dip to 160 and back.
const H = 3_600_000;
const bars = [
  [100, 110], [110, 140], [140, 170], [170, 190], [190, 200], [180, 195], [160, 185], [170, 180], [175, 182], [176, 184],
].map(([l, h], i) => ({ t: i * H, l, h }));
const pts = [{ time: 0, price: 100 }, { time: (4 * H) / 1000, price: 200 }];

describe("a fib's levels, forward", () => {
  const out = fibForward(pts, [0.382, 0.618], bars);
  it("a level price came back to after the high is drawn from the high, marked where it was reached", () => {
    // 0.382 = 161.8: reached by the bar that dipped to 160.
    expect(out[0]).toMatchObject({ from: 4 * H, touch: 6 * H });
    expect(out[0].price).toBeCloseTo(161.8);
  });
  it("a level only crossed on the way up is untouched, and starts at the last bars", () => {
    // 0.618 = 138.2: crossed by bar 1, before the high.
    expect(out[1]).toMatchObject({ from: 6 * H, touch: null });
  });
  it("nothing without bars or a second point", () => {
    expect(fibForward(pts, [0.5], [])).toEqual([]);
    expect(fibForward([pts[0]], [0.5], bars)).toEqual([]);
  });
});
