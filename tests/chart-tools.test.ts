/** The drawing tools' own rules: what a drawn trade says, how a chart opens, what is remembered, whose tools the buttons work. */
import { describe, expect, it } from "vitest";
import { plainLabel } from "@/components/chart-drawings";
import { addToolHost, barPosition, firstToolHost } from "@/lib/favorites";
import { drawModeOf } from "@/lib/draw-tools";
import { latestBars } from "@/lib/price-view";

describe("a drawn long or short", () => {
  it("says how far the target and the stop are, and what the trade pays", () => {
    expect(plainLabel({ id: "position-target", distance: 2174.24, percent: 2.401, digits: 2 })).toBe("2,174.24 (2.40%)");
    expect(plainLabel({ id: "position-stop", distance: 0.0125, percent: 1, digits: 4 })).toBe("0.0125 (1.00%)");
    expect(plainLabel({ id: "position-middle", ratio: 2.5 })).toBe("2.5R");
  });
});

describe("the other labels", () => {
  it("a measured move without its count of ticks, a fit in two decimals, the rest untouched", () => {
    expect(plainLabel({ id: "price-range", text: "3690.47 (4.12%) 369047" })).toBe("3690.47 (4.12%)");
    expect(plainLabel({ id: "price-range", text: "\u22123690.47 (\u22124.12%), \u2212369,047" })).toBe("\u22123690.47 (\u22124.12%)");
    expect(plainLabel({ id: "pearson", r: 0.9191662819588077 })).toBe("0.92");
    expect(plainLabel({ id: "bars-range", text: "110 bars" })).toBeUndefined();
  });
});

describe("how a chart opens", () => {
  it("shows the newest bars at a width candles read at, not every bar there is", () => {
    expect(latestBars(1000, 1200)).toEqual({ from: 800, to: 1005 });
  });
  it("never fewer than 60, and all of them when there are not that many", () => {
    expect(latestBars(1000, 100)).toEqual({ from: 940, to: 1005 });
    expect(latestBars(40, 1200)).toEqual({ from: 0, to: 45 });
  });
});

describe("the magnet and keep drawing", () => {
  it("are as they were left, and the weak magnet at first", () => {
    expect(drawModeOf(null)).toEqual({ magnet: "weak", stay: false });
    expect(drawModeOf('{"magnet":"off","stay":true}')).toEqual({ magnet: "off", stay: true });
    expect(drawModeOf("not json")).toEqual({ magnet: "weak", stay: false });
    expect(drawModeOf('{"magnet":"huge","stay":1}')).toEqual({ magnet: "weak", stay: false });
  });
});

describe("the undo buttons and the floating bar", () => {
  it("places favourites below Market Read only when the two would overlap", () => {
    const bar = { width: 285, height: 34 };
    const chart = { width: 744, height: 500 };
    expect(barPosition(chart, bar, null, true).y).toBeGreaterThan(105);
    expect(barPosition(chart, bar, null, false).y).toBe(60);
    expect(barPosition({ ...chart, width: 1000 }, bar, null, true).y).toBe(60);
  });

  it("fits the full bar after a resize and restores the preferred position when there is room", () => {
    const bar = { width: 301, height: 38 };
    const saved = { x: 490, y: 412 };
    expect(barPosition({ width: 320, height: 340 }, bar, saved, true)).toEqual({ x: 19, y: 302 });
    expect(barPosition({ width: 900, height: 520 }, bar, saved, true)).toEqual({ x: 490, y: 412 });
    expect(barPosition({ width: 290, height: 340 }, bar, { x: 30, y: -40 }, false)).toEqual({ x: 0, y: 0 });
  });

  const chart = () => ({ tool: () => null, setTool: () => {}, on: () => () => {} });
  it("work the chart the pointer was last on, and another when that one goes", () => {
    const [a, b] = [chart(), chart()];
    const [ha, hb] = [addToolHost(a), addToolHost(b)];
    expect(firstToolHost()).toBe(a);
    hb.use();
    expect(firstToolHost()).toBe(b);
    ha.off();
    expect(firstToolHost()).toBe(b);
    hb.off();
    expect(firstToolHost()).toBeNull();
    // Gone is gone: a late pointer does not bring it back.
    hb.use();
    expect(firstToolHost()).toBeNull();
  });
});
