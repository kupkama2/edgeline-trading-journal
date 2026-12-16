import { describe, expect, it } from "vitest";
import { pegPrices, pegVoid } from "@shared/terminal-rules";

const base = { long: true, stopOff: null, targetOff: null, stopCoeff: null, targetCoeff: null };

describe("a following order's stop at one price", () => {
  it("stays there while the entry moves, the target keeping its distance", () => {
    expect(pegPrices({ ...base, stopAt: 90, targetOff: 20 }, 100)).toEqual({ entry: 100, stop: 90, target: 120 });
    expect(pegPrices({ ...base, stopAt: 90, targetOff: 20 }, 104)).toEqual({ entry: 104, stop: 90, target: 124 });
  });
  it("is refused once the level is through it", () => {
    expect(pegPrices({ ...base, stopAt: 90 }, 89)).toBeNull();
  });
});

describe("pegVoid", () => {
  it("pulls a long's order when price runs above its invalidation", () => {
    const p = { voidAt: 110, voidAbove: true, expires: null };
    expect(pegVoid(p, 109, 0)).toBeNull();
    expect(pegVoid(p, 110.5, 0)).toMatch(/above/);
  });
  it("pulls it when price runs below one set under the market", () => {
    expect(pegVoid({ voidAt: 80, voidAbove: false, expires: null }, 79, 0)).toMatch(/below/);
  });
  it("pulls it when its time is up, and stands with no price to read", () => {
    expect(pegVoid({ voidAt: null, expires: 1_000 }, 100, 1_000)).toBe("its time is up");
    expect(pegVoid({ voidAt: 110, voidAbove: true, expires: null }, null, 0)).toBeNull();
  });
});
