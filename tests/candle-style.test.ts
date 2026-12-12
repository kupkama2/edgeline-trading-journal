import { describe, expect, it } from "vitest";
import { candleStyleOf, heikinAshi, renko, styleCandles } from "../client/src/lib/candle-style";
import { foldBars, tfMs, baseOf } from "../client/src/lib/timeframes";

const bars = [
  { t: 0, o: 10, h: 12, l: 9, c: 11 },
  { t: 60_000, o: 11, h: 14, l: 10, c: 13 },
];

describe("candle style", () => {
  it("averages Heikin Ashi bars with the one before", () => {
    const ha = heikinAshi(bars);
    expect(ha[0]).toEqual({ t: 0, o: 10.5, h: 12, l: 9, c: 10.5 });
    expect(ha[1].o).toBe(10.5);
    expect(ha[1].c).toBe(12);
    expect(ha[1].h).toBe(14);
    expect(ha[1].l).toBe(10);
  });
  it("builds renko bricks and needs two bricks to turn", () => {
    const closes = [100, 111, 125, 118, 104, 95];
    const ks = closes.map((c, i) => ({ t: i * 60_000, o: c, h: c, l: c, c, v: 1 }));
    const b = renko(ks, 10);
    // 110 to 120 up; 125 makes no new brick; down needs 100 (two below 120): 104 no, 95 yes.
    expect(b.map((k) => [k.o, k.c])).toEqual([
      [100, 110],
      [110, 120],
      [110, 100],
    ]);
    expect(b[0].t).toBe(60_000);
    expect(new Set(b.map((k) => k.t)).size).toBe(b.length);
    expect(candleStyleOf("rainbow")).toBe("normal");
    expect(styleCandles(b, "renko")[2].close).toBe(100);
  });
});

describe("custom timeframes", () => {
  it("builds a timeframe from a base that divides it", () => {
    expect(tfMs("2h")).toBe(7_200_000);
    expect(baseOf("2h")).toBe("1h");
    expect(baseOf("3m")).toBe("1m");
    expect(tfMs("nonsense")).toBeNull();
  });
  it("folds base bars into the longer ones", () => {
    const h = 3_600_000;
    const ks = [0, 1, 2, 3].map((i) => ({ t: i * h, o: i, h: i + 1, l: i - 1, c: i + 0.5, v: 1 }));
    const two = foldBars(ks, 2 * h);
    expect(two).toHaveLength(2);
    expect(two[0]).toMatchObject({ t: 0, o: 0, h: 2, l: -1, c: 1.5, v: 2 });
  });
});

import { orderGroups } from "../client/src/components/coach-picker";
describe("coach picker groups", () => {
  const c = (id: string, group: string, tier: "t1" | "other") => ({ id, name: id, color: "#fff", on: true, here: true, group, tier });
  it("orders groups by first-tier count, Others last, coaches tier first", () => {
    const g = orderGroups([c("a", "grp-b", "other"), c("b", "grp-a", "t1"), c("x", "", "t1"), c("c", "grp-b", "t1"), c("d", "grp-b", "t1")], []);
    expect(g.map((x) => x.name)).toEqual(["grp-b", "grp-a", "Others"]);
    expect(g[0].coaches.map((x) => x.id)).toEqual(["c", "d", "a"]);
  });
  it("keeps the owner's group order", () => {
    const g = orderGroups([c("a", "grp-a", "t1"), c("b", "grp-b", "other")], ["grp-b"]);
    expect(g.map((x) => x.name)).toEqual(["grp-b", "grp-a"]);
  });
});
