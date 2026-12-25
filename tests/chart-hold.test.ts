/** A chart's line while it is held: the scale must not run away under it, and it is let go at the price it showed. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { insidePane, priceLetGo, putThere, stillWhileHeld } from "../client/src/lib/chart-hold";

type Range = { lo: number; hi: number };
const HEIGHT = 474;

/** A chart of candles from 89,573 to 93,954 whose scale also fits the stop, as the terminal's does. */
const chart = (hold: boolean) => {
  const drag = { held: false, stop: 89_700 };
  const fit = (base: () => Range | null) => {
    const r = base()!;
    return { lo: Math.min(r.lo, drag.stop), hi: r.hi };
  };
  const provider = hold ? stillWhileHeld(fit, () => drag.held) : fit;
  const scale = () => provider(() => ({ lo: 89_573, hi: 93_954 }))!;
  // A fifth of the pane is left free above and below, so a pixel under the lowest candle has a price.
  const perPx = (r: Range) => (r.hi - r.lo) / (HEIGHT * 0.8);
  const priceAt = (y: number) => {
    const r = scale();
    return r.lo - (y - HEIGHT * 0.9) * perPx(r);
  };
  const yOf = (p: number) => {
    const r = scale();
    return HEIGHT * 0.9 + (r.lo - p) / perPx(r);
  };
  return { drag, scale, perPx, priceAt, yOf };
};
const pull = (c: ReturnType<typeof chart>, px: number) => {
  const from = c.yOf(c.drag.stop);
  const each = c.perPx(c.scale());
  c.drag.held = true;
  for (let i = 1; i <= px; i++) c.drag.stop = c.priceAt(from + i);
  return 89_700 - px * each;
};

describe("a stop dragged below the lowest candle", () => {
  it("runs away when the scale follows it", () => {
    const c = chart(false);
    expect(pull(c, 32) - c.drag.stop).toBeGreaterThan(1000);
  });

  it("moves by the pixel while the scale stands still, and the scale takes it in once it is let go", () => {
    const c = chart(true);
    expect(c.drag.stop).toBe(89_700);
    const meant = pull(c, 32);
    expect(c.drag.stop).toBeCloseTo(meant, 6);
    expect(c.scale().lo).toBe(89_573);
    c.drag.held = false;
    expect(c.scale().lo).toBe(c.drag.stop);
  });

  it("picked up before the scale was ever worked out: worked out once, then still", () => {
    let hi = 0;
    const p = stillWhileHeld<number>(() => ++hi || null, () => true);
    expect([p(() => 0), p(() => 0)]).toEqual([1, 1]);
  });

  it("no candles yet is not kept as the scale", () => {
    let info: number | null = null;
    const p = stillWhileHeld<number>(() => info, () => true);
    expect(p(() => null)).toBeNull();
    info = 5;
    expect(p(() => null)).toBe(5);
  });
});

describe("a line let go", () => {
  it("takes the last price it showed; a click takes none", () => {
    expect(priceLetGo({ moved: true, price: 89_309.8 })).toBe(89_309.8);
    expect(priceLetGo({ moved: false })).toBeNull();
    expect(priceLetGo(null)).toBeNull();
  });

  it("stops at the chart's edges, in sight", () => {
    expect([-40, 0, 200, 473, 900].map((y) => insidePane(y, HEIGHT))).toEqual([0, 0, 200, 473, 473]);
    // The chart is not laid out yet: nothing to keep it inside.
    expect(insidePane(200, 0)).toBe(200);
  });
});

describe("a line put far from the candles", () => {
  it("is known by its price, as the venue rounds it, and no other line is", () => {
    expect(putThere(84_618.1, 84_618.14)).toBe(true);
    expect(putThere(84_700, 84_618.14)).toBe(false);
    expect(putThere(84_618.1, null)).toBe(false);
  });
});

describe("the chart itself", () => {
  const src = readFileSync("client/src/components/trade-chart.tsx", "utf8");
  it("holds the candles' scale still while a line is held", () => {
    expect(src).toMatch(/autoscaleInfoProvider: stillWhileHeld<AutoscaleInfo>\(/);
    expect(src).toContain("() => dragRef.current != null)");
  });

  it("never reads the price again on release", () => {
    const up = src.slice(src.indexOf("onPointerUp={(e) =>"), src.indexOf("onPointerCancel={(e) =>"));
    expect(up).toContain("priceLetGo(drag)");
    expect(up).not.toContain("priceAt(");
  });

  it("keeps a held line in the pane, and lets the scale go on release", () => {
    const move = src.slice(src.indexOf("onPointerMove={(e) =>"), src.indexOf("onPointerUp={(e) =>"));
    expect(move).toContain("priceAt(insidePane(");
    for (const end of ["onPointerUp={(e) =>", "onPointerCancel={(e) =>"]) expect(src.slice(src.indexOf(end), src.indexOf(end) + 200)).toContain("dragRef.current = null");
  });

  it("takes in a line where it was let go, and forgets it and any held line with the market", () => {
    expect(src).toContain("putThere(v, letGoRef.current)");
    expect(src).toMatch(/dragRef\.current = null;\s+letGoRef\.current = null;\s+\}, \[seriesKey, tradeId\]\)/);
  });
});
