import { describe, expect, it } from "vitest";
import { DrawingShade } from "../client/src/components/chart/shades";

/** The chart library answers 0 for a place between two bars, so a drawing's time there must be worked out from the whole bar. */
describe("a coach's drawing between two candles", () => {
  it("is drawn at its own time, not at the chart's left edge", () => {
    const xs: number[] = [];
    const ctx: any = new Proxy({}, { get: (_t, k) => (k === "moveTo" || k === "lineTo" ? (x: number) => xs.push(x) : k === "measureText" ? () => ({ width: 10 }) : () => {}), set: () => true });
    const shade = new DrawingShade();
    shade.attached({
      series: { priceToCoordinate: (p: number) => p },
      chart: { timeScale: () => ({ logicalToCoordinate: (i: number) => (Number.isInteger(i) ? 100 + i * 10 : 0), options: () => ({ barSpacing: 10 }) }) },
      requestUpdate: () => {},
    });
    shade.set([{ kind: "arrow", color: "#fff", points: [{ time: 1450, price: 5 }, { time: 3225, price: 9 }] }], [0, 900, 1800, 2700, 3600], 900);
    const view: any = shade.paneViews()[0];
    view.renderer().draw({ useBitmapCoordinateSpace: (f: any) => f({ context: ctx, bitmapSize: { width: 800, height: 400 }, verticalPixelRatio: 1, horizontalPixelRatio: 1 }) });
    expect(xs.length).toBeGreaterThan(1);
    expect(xs[0]).toBeCloseTo(100 + (1450 / 900) * 10, 6);
    expect(xs[1]).toBeCloseTo(100 + (3225 / 900) * 10, 6);
  });
});
