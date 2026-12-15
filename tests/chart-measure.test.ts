import { describe, expect, it } from "vitest";
import { measureOf, spanText } from "../client/src/components/chart/measure";

describe("chart measure", () => {
  it("gives the change, the percent, the bars and the time", () => {
    const r = measureOf({ l: 10, p: 100 }, { l: 24, p: 101.5 }, 15 * 60_000);
    expect(r.change).toBeCloseTo(1.5);
    expect(r.pct).toBeCloseTo(1.5);
    expect(r.bars).toBe(14);
    expect(spanText(r.ms)).toBe("3h 30m");
  });
  it("reads a fall as negative", () => {
    const r = measureOf({ l: 0, p: 200 }, { l: 3, p: 190 }, 60_000);
    expect(r.pct).toBeCloseTo(-5);
  });
  it("writes spans short", () => {
    expect(spanText(45 * 60_000)).toBe("45m");
    expect(spanText(52 * 3600_000)).toBe("2d 4h");
    expect(spanText(24 * 3600_000)).toBe("1d");
  });
});
