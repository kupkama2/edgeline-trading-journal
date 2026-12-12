import { describe, expect, it } from "vitest";
import { ownOnChart, ownR, ownTradeId, type OwnTrade } from "../shared/terminal-own-trades";

const t = (over: Partial<OwnTrade>): OwnTrade => ({ id: 1, symbol: "BTC", direction: "long", status: "open", entryPrice: 100, entryTime: "2026-12-10T10:00:00Z", initialStop: 90, initialTarget: 130, ...over });

describe("own trades on the Terminal chart", () => {
  it("draws a running trade as entry with its R, the stop where it is now, and the target", () => {
    const moved = JSON.stringify([{ at: "2026-12-10T12:00:00Z", price: 95 }]);
    const { levels, marks } = ownOnChart([t({ stopMoves: moved })], ["BTC"], 115);
    expect(levels.map((l) => [l.title, l.price])).toEqual([
      ["long +1.5R", 100],
      ["stop", 95],
      ["target", 130],
    ]);
    expect(levels.every((l) => ownTradeId(l.src) === 1)).toBe(true);
    expect(marks).toHaveLength(1);
  });

  it("draws a waiting order dashed and without an R or an arrow", () => {
    const { levels, marks } = ownOnChart([t({ status: "pending", direction: "short", initialStop: 110, initialTarget: null })], ["BTC"], 105);
    expect(levels.map((l) => [l.title, l.dashed])).toEqual([
      ["short limit", true],
      ["stop", true],
    ]);
    expect(marks).toHaveLength(0);
  });

  it("marks a finished trade where it went in and out, with its R in the colour of the result", () => {
    const lost = t({ id: 2, status: "closed", exitPrice: 90, exitTime: "2026-12-10T15:00:00Z" });
    const { levels, marks } = ownOnChart([lost], ["BTC"], 100);
    expect(levels).toHaveLength(0);
    expect(marks.map((m) => [m.price, m.long, m.text])).toEqual([
      [100, true, ""],
      [90, false, "−1.0R"],
    ]);
    expect(marks[1].color).toBe("#ef4444");
  });

  it("leaves out other markets, cancelled orders and finished trades older than the chart", () => {
    const trades = [t({ symbol: "ETH" }), t({ status: "cancelled" }), t({ status: "closed", exitPrice: 120, exitTime: "2026-11-01T00:00:00Z" })];
    const { levels, marks } = ownOnChart(trades, ["BTC"], 100, Date.parse("2026-12-01T00:00:00Z"));
    expect(levels).toHaveLength(0);
    expect(marks).toHaveLength(0);
  });

  it("has no R without a first stop", () => {
    expect(ownR(t({ initialStop: null }), 120)).toBeNull();
    expect(ownOnChart([t({ initialStop: null })], ["btc"], 120).levels[0].title).toBe("long");
    expect(ownTradeId("atr")).toBeNull();
  });
});
