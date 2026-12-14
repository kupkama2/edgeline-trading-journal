import { describe, expect, it } from "vitest";
import { ladder } from "../shared/ladder";

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);

describe("entries spread across a zone", () => {
  it("splits the risk over equal sizes from the near edge to the far one", () => {
    const r = ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 3, mode: "equal", risk: 300 });
    expect(r.problems).toEqual([]);
    expect(r.bits.map((b) => b.entry)).toEqual([40, 41, 42]);
    near(r.bits[0].size, r.bits[2].size);
    near(r.bits.reduce((a, b) => a + b.risk, 0), 300);
    near(r.avg!, 41);
  });
  it("puts more size at the better price when skewed", () => {
    const r = ladder({ long: true, lo: 100, hi: 110, stop: 95, bits: 4, mode: "skewed", risk: 200 });
    expect(r.bits[0].entry).toBe(110);
    expect(r.bits[3].entry).toBe(100);
    near(r.bits[3].size / r.bits[0].size, 4);
    near(r.bits.reduce((a, b) => a + b.risk, 0), 200);
    expect(r.avg!).toBeLessThan(105);
  });
  it("is one order at the near edge for one bit", () => {
    expect(ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 1, mode: "equal", risk: 100 }).bits.map((b) => b.entry)).toEqual([40]);
  });
  it("refuses a stop inside the zone", () => {
    expect(ladder({ long: false, lo: 40, hi: 42, stop: 41, bits: 3, mode: "equal", risk: 100 }).problems[0]).toMatch(/above the whole zone/);
  });
});
