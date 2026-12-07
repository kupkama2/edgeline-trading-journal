import { describe, expect, it } from "vitest";
import { crossingAlerts, feedAlerts, tradeCrossing } from "@shared/call-sheet-alerts";
import { runningPatch, withOwn } from "@shared/call-sheet-trades";
import type { CallCtx, CoachTrade } from "@shared/call-sheet-view";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const candle = (px: number) => ({ tf: 900, t: [NOW / 1000 - 900], o: [px], h: [px], l: [px], c: [px] });
const ctxOf = (trades: CoachTrade[], px: Record<string, number>, more: Partial<CallCtx> = {}): CallCtx =>
  ({
    calls: [],
    trades,
    candles: Object.fromEntries(Object.entries(px).map(([k, v]) => [k, candle(v)])),
    sources: { "c-one": { name: "One" }, "c-two": { name: "Two" } },
    hidden: new Set<string>(),
    tiers: {},
    untracked: { trades: new Set<string>(), coaches: new Set<string>() },
    now: NOW,
    ...more,
  }) as unknown as CallCtx;
const trade = (over: Partial<CoachTrade>): CoachTrade => ({ id: "t1", source: "c-one", instrument: "AAA", side: "long", status: "open", entry: 100, stop: 95, target: 110, ...over }) as CoachTrade;

describe("what the Call Sheet rings for", () => {
  it("sees a limit reached, a stop hit and a target hit, each way round", () => {
    expect(tradeCrossing(trade({ status: "planned" }), 100.5)).toBeNull();
    expect(tradeCrossing(trade({ status: "planned" }), 99.9)).toBe("fill");
    expect(tradeCrossing(trade({ status: "planned", side: "short" }), 100.1)).toBe("fill");
    expect(tradeCrossing(trade({}), 94)).toBe("stop");
    expect(tradeCrossing(trade({}), 111)).toBe("target");
    expect(tradeCrossing(trade({ side: "short", stop: 105, target: 90 }), 106)).toBe("stop");
    expect(tradeCrossing(trade({}), 101)).toBeNull();
    expect(tradeCrossing(trade({ status: "loss" }), 94)).toBeNull();
  });
  it("names the trade and the price, once per price, and leaves out the hidden and the lower tiers", () => {
    const trades = [trade({}), trade({ id: "t2", source: "c-two", instrument: "BBB" })];
    const all = crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }));
    expect(all.map((a) => a.key)).toEqual(["cross|t1|stop|95", "cross|t2|target|110"]);
    expect(all[0]).toMatchObject({ title: "One · AAA long · stop hit", body: "95", to: "traders/trade:t1" });
    expect(crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }, { tiers: { "c-two": "t1" } as CallCtx["tiers"] })).map((a) => a.key)).toEqual(["cross|t2|target|110"]);
    expect(crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }, { untracked: { trades: new Set(["t1"]), coaches: new Set<string>() } }))).toHaveLength(1);
  });
  it("tells of fresh feed lines only", () => {
    const feed = {
      items: [
        { at: new Date(NOW - 3600_000).toISOString(), kind: "trade_open", source: "c-one", instrument: "AAA", text: "long 100", tradeId: "t1" },
        { at: new Date(NOW - 3 * 86400_000).toISOString(), kind: "call", source: "c-one", instrument: "AAA", text: "old" },
      ],
    };
    const out = feedAlerts(feed, ctxOf([], {}), new Set());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ title: "One · AAA · Trade", body: "long 100", to: "traders/trade:t1" });
  });
});

describe("a closed trade the reader is still in", () => {
  const lost = trade({ status: "loss", r: -1, closedAt: "2026-03-09T10:00:00Z" });
  it("reads as open until a later close", () => {
    const kept = withOwn({ ...lost, ...runningPatch(lost, "2026-03-10T08:00:00Z") });
    expect(kept).toMatchObject({ status: "open", keptOpen: "loss" });
    expect(kept.r).toBeUndefined();
    // The coach reports a result after that: his word stands.
    expect(withOwn({ ...lost, closedAt: "2026-03-10T09:00:00Z", ...runningPatch(lost, "2026-03-10T08:00:00Z") }).status).toBe("loss");
    // Taken back.
    expect(withOwn({ ...kept, status: "loss", ...runningPatch(kept, null) }).status).toBe("loss");
  });
});
