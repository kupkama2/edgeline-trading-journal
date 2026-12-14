import { describe, expect, it } from "vitest";
import { dayLeans, tradeEvents } from "../shared/chart-events";

describe("the day's lean from the calls", () => {
  const calls = [
    { date: "2026-12-14", source: "one", items: [{ instrument: "ANT", bias: "bullish" }, { instrument: "BTC", bias: "bearish" }] },
    { date: "2026-12-14", source: "two", items: [{ instrument: "ant", bias: "bullish" }] },
    { date: "2026-12-15", source: "one", items: [{ instrument: "ANT", bias: "bearish" }] },
    { date: "2026-12-15", source: "two", items: [{ instrument: "ANT", bias: "bullish" }] },
    { date: "2026-12-16", source: "two", items: [{ instrument: "ANT", bias: "none" }] },
    { date: "2026-12-13", source: "two", items: [{ instrument: "ANT", bias: "two-sided" }] },
  ];
  it("agrees when all call it one way, is two-sided when they differ, and says nothing for no bias", () => {
    expect(dayLeans(calls, ["ANT"]).map((d) => [d.date, d.side])).toEqual([
      ["2026-12-13", "two-sided"],
      ["2026-12-14", "bullish"],
      ["2026-12-15", "two-sided"],
    ]);
  });
  it("leaves out coaches switched off", () => {
    expect(dayLeans(calls, ["ANT"], (s) => s === "two").map((d) => [d.date, d.side])).toEqual([
      ["2026-12-14", "bullish"],
      ["2026-12-15", "bearish"],
    ]);
  });
});

describe("a trade's changes as marks", () => {
  const row = (at: string, request: object, over = {}) => ({ at, action: "trade-changed", ok: true, tradeId: 7, request: JSON.stringify(request), ...over });
  it("names each change in a few characters, for this market only, oldest first", () => {
    const log = [
      row("2026-12-14T15:00:00Z", { coin: "xyz:ANT", kind: "closed 50", to: 1 }),
      row("2026-12-14T14:00:00Z", { coin: "xyz:ANT", kind: "closed 50%", to: 126 }),
      row("2026-12-14T13:00:00Z", { coin: "xyz:ANT", kind: "stop", from: 129.07, to: 128.5 }),
      row("2026-12-14T13:30:00Z", { coin: "xyz:ANT", kind: "target", to: 105 }),
      row("2026-12-14T13:40:00Z", { coin: "BTC", kind: "stop", to: 1 }),
      row("2026-12-14T13:50:00Z", { coin: "xyz:ANT", kind: "stop", to: 1 }, { ok: false }),
    ];
    expect(tradeEvents(log, ["XYZ:ANT"]).map((e) => e.text)).toEqual(["SL 128.5", "TP 105", "−50%"]);
  });
});

describe("where a moment falls among the bars", async () => {
  const { logicalAt } = await import("../client/src/components/chart/day-strip");
  const bars = [{ t: 0 }, { t: 100 }, { t: 200 }];
  it("is a bar's index on its bar, between bars by time, and past the last at the bars' pace", () => {
    expect(logicalAt(bars, 100)).toBe(1);
    expect(logicalAt(bars, 150)).toBe(1.5);
    expect(logicalAt(bars, 450)).toBe(4.5);
    expect(logicalAt(bars, -100)).toBe(-1);
    expect(logicalAt([{ t: 0 }], 5)).toBeNull();
  });
});
