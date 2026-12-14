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
  it("gives the first bit its set share of the whole size, the rest spread behind it", () => {
    const r = ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 4, mode: "skewed", risk: 500, first: 1 / 3 });
    const total = r.bits.reduce((a, b) => a + b.size, 0);
    near(r.bits[0].size / total, 1 / 3);
    // Behind it, skewed as before: 2 : 3 : 4.
    near(r.bits[3].size / r.bits[1].size, 2);
    near(r.bits.reduce((a, b) => a + b.risk, 0), 500);
  });
  it("takes up to 25 entries", () => {
    expect(ladder({ long: true, lo: 100, hi: 110, stop: 90, bits: 25, mode: "equal", risk: 100 }).bits).toHaveLength(25);
  });
  it("grows the sizes by the ratio set, last to first", () => {
    const r = ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 5, mode: "equal", ratio: 3, risk: 500 });
    near(r.bits[4].size / r.bits[0].size, 3);
    near(r.bits[2].size / r.bits[0].size, 2);
    const flat = ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 5, mode: "skewed", ratio: 1, risk: 500 });
    near(flat.bits[4].size, flat.bits[0].size);
    // Behind a set first bit, the ratio runs over the rest.
    const f = ladder({ long: false, lo: 40, hi: 42, stop: 43.5, bits: 4, mode: "equal", ratio: 2, first: 0.25, risk: 500 });
    near(f.bits[3].size / f.bits[1].size, 2);
  });
});
