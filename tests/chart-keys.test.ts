import { describe, expect, it } from "vitest";
import { barAt, chartKey, nearestOhlc, parseTf, pickTf, snapPoint } from "../client/src/lib/chart-keys";

describe("typed timeframe", () => {
  it("reads TradingView's spellings", () => {
    expect(parseTf("1")).toBe("1m");
    expect(parseTf("5")).toBe("5m");
    expect(parseTf("15")).toBe("15m");
    expect(parseTf("60")).toBe("1h");
    expect(parseTf("1H")).toBe("1h");
    expect(parseTf("240")).toBe("4h");
    expect(parseTf("4h")).toBe("4h");
    expect(parseTf("D")).toBe("1d");
    expect(parseTf("1D")).toBe("1d");
    expect(parseTf("W")).toBe("1w");
    expect(parseTf("24H")).toBe("1d");
    expect(parseTf("7")).toBe("7m");
  });
  it("is none for nonsense", () => {
    expect(parseTf("")).toBeNull();
    expect(parseTf("0")).toBeNull();
    expect(parseTf("1X")).toBeNull();
    expect(parseTf("H1")).toBeNull();
  });
  it("switches only to what the chart offers", () => {
    const offered = ["1m", "15m", "1h", "4h", "1d"];
    expect(pickTf("240", offered)).toEqual({ tf: "4h" });
    expect(pickTf("1D", offered)).toEqual({ tf: "1d" });
    expect(pickTf("7", offered)).toEqual({ missing: "7m" });
    expect(pickTf("5", offered)).toEqual({ missing: "5m" });
    expect(pickTf("1X", offered)).toEqual({ missing: "1X" });
  });
});

describe("chart keys", () => {
  it("builds a buffer from digits and commits on Enter", () => {
    expect(chartKey({ key: "1" }, "")).toEqual({ type: "buffer", buf: "1" });
    expect(chartKey({ key: "5" }, "1")).toEqual({ type: "buffer", buf: "15" });
    expect(chartKey({ key: "d" }, "1")).toEqual({ type: "buffer", buf: "1D" });
    expect(chartKey({ key: "Enter" }, "15")).toEqual({ type: "commit", buf: "15" });
    expect(chartKey({ key: "Escape" }, "15")).toEqual({ type: "cancel" });
    expect(chartKey({ key: "Backspace" }, "15")).toEqual({ type: "buffer", buf: "1" });
    expect(chartKey({ key: "Enter" }, "")).toBeNull();
  });
  it("picks drawing tools with Alt, by key position", () => {
    expect(chartKey({ key: "˙", code: "KeyH", altKey: true }, "")).toEqual({ type: "tool", tool: "horizontal-line" });
    expect(chartKey({ key: "t", code: "KeyT", altKey: true }, "")).toEqual({ type: "tool", tool: "trend-line" });
    expect(chartKey({ key: "f", code: "KeyF", altKey: true }, "")).toEqual({ type: "tool", tool: "fib-retracement" });
    expect(chartKey({ key: "r", code: "KeyR", altKey: true }, "")).toEqual({ type: "tool", tool: "rectangle" });
    expect(chartKey({ key: "z", code: "KeyZ", ctrlKey: true }, "")).toBeNull();
  });
  it("opens the symbol search with a letter, but not with keys already taken", () => {
    expect(chartKey({ key: "e" }, "", { symbolSearch: true })).toEqual({ type: "symbol", ch: "e" });
    expect(chartKey({ key: "D" }, "", { symbolSearch: true })).toEqual({ type: "symbol", ch: "D" });
    expect(chartKey({ key: "f" }, "", { symbolSearch: true })).toBeNull();
    expect(chartKey({ key: "e" }, "", { symbolSearch: true, afterG: true })).toBeNull();
    expect(chartKey({ key: "e" }, "")).toBeNull();
    expect(chartKey({ key: "D" }, "")).toEqual({ type: "buffer", buf: "D" });
  });
  it("lists the keys on ?", () => {
    expect(chartKey({ key: "?" }, "")).toEqual({ type: "help" });
  });
});

describe("magnet", () => {
  const bars = [
    { t: 0, o: 100, h: 110, l: 95, c: 105 },
    { t: 60_000, o: 105, h: 120, l: 104, c: 118 },
  ];
  it("finds the bar under a point", () => {
    expect(barAt(bars, 0.4)).toBe(bars[0]);
    expect(barAt(bars, 0.6)).toBe(bars[1]);
    expect(barAt(bars, -0.6)).toBeNull();
    expect(barAt(bars, 1.6)).toBeNull();
  });
  it("snaps to the nearest open, high, low or close", () => {
    expect(nearestOhlc(bars[0], 108)).toBe(110);
    expect(nearestOhlc(bars[0], 97)).toBe(95);
    expect(nearestOhlc(bars[0], 102)).toBe(100);
    expect(snapPoint(bars, { l: 0.8, p: 117 })).toEqual({ l: 1, p: 118 });
  });
  it("leaves a point beyond the weak magnet's reach, or off the bars", () => {
    expect(snapPoint(bars, { l: 1.2, p: 130 }, 5)).toEqual({ l: 1.2, p: 130 });
    expect(snapPoint(bars, { l: 1.2, p: 121 }, 5)).toEqual({ l: 1, p: 120 });
    expect(snapPoint(bars, { l: 3, p: 121 })).toEqual({ l: 3, p: 121 });
  });
});
