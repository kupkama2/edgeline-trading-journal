import { describe, expect, it } from "vitest";
import type { CandleDoc } from "../shared/call-sheet";
import { board, consensus, levelOutcome, scoreLevel, sortInstruments, type CallCtx } from "../shared/call-sheet-view";

/** Quarter-hour bars from closes: each opens at the last close, a point of wick either side. */
function candles(start: number, closes: number[]): CandleDoc {
  const t = closes.map((_, i) => start + i * 900);
  const o = closes.map((c, i) => (i ? closes[i - 1] : c));
  return { instrument: "X", tf: 900, t, o, h: closes.map((c, i) => Math.max(c, o[i]) + 1), l: closes.map((c, i) => Math.min(c, o[i]) - 1), c: closes, updatedAt: t[t.length - 1] + 900, fetchedAt: 0 };
}
const AT = 1_800_000_000;

describe("what price did at a level", () => {
  // ES: a fifth of a percent of 5,000 is ten points.
  it("held: touched from below and came a threshold back before running a threshold through", () => {
    const o = scoreLevel({ price: 5000 }, AT, candles(AT, [4980, 4990, 5000, 4995, 4985, 4980]), "ES")!;
    expect(o).toMatchObject({ status: "held", side: "below" });
    expect(o.bounce).toBeGreaterThanOrEqual(10);
  });
  it("broke: ran a threshold through first", () => {
    expect(scoreLevel({ price: 5000 }, AT, candles(AT, [4980, 4995, 5008, 5015, 5020]), "ES")).toMatchObject({ status: "broke" });
  });
  it("is waiting while the window is open and not reached once a day has passed", () => {
    expect(scoreLevel({ price: 5000 }, AT, candles(AT, [4950, 4955, 4960]), "ES")).toMatchObject({ status: "waiting" });
    const day = Array.from({ length: 100 }, () => 4950);
    expect(scoreLevel({ price: 5000 }, AT, candles(AT, day), "ES")).toMatchObject({ status: "not_reached" });
  });
  it("is being tested when touched with the six hours still running", () => {
    expect(scoreLevel({ price: 5000 }, AT, candles(AT, [4990, 4999, 5001]), "ES")).toMatchObject({ status: "testing" });
  });
  it("scores nothing without a number, without candles, or when told not to", () => {
    expect(scoreLevel({ price: "the highs" }, AT, candles(AT, [1, 2]), "ES")).toBeNull();
    expect(scoreLevel({ price: 5000, score: false }, AT, candles(AT, [1, 2]), "ES")).toBeNull();
    expect(scoreLevel({ price: 5000 }, AT, null, "ES")).toBeNull();
  });
  it("never rewrites a settled stored outcome", () => {
    const kept = { status: "held", overshoot: 1, bounce: 20, reactionComplete: true };
    expect(levelOutcome({ price: 5000, outcome: kept }, "ES", new Date(AT * 1000).toISOString(), { ES: candles(AT, [4980, 4995, 5008, 5015, 5020]) })).toBe(kept);
  });
});

describe("the board for a day", () => {
  const ctx = (over: Partial<CallCtx> = {}): CallCtx => ({
    calls: [
      { id: "a", date: "2026-03-10", source: "one", at: "2026-03-10T08:00:00Z", items: [{ instrument: "ES", bias: "bearish", levels: [{ price: 5000 }] }, { instrument: "BTC", bias: "bullish" }] },
      { id: "b", date: "2026-03-10", source: "two", at: "2026-03-10T09:00:00Z", items: [{ instrument: "ES", bias: "bullish", levels: [] }] },
      { id: "c", date: "2026-03-08", source: "two", at: "2026-03-08T09:00:00Z", items: [{ instrument: "ES", bias: "bullish", levels: [{ price: 4900 }] }, { instrument: "EURUSD", bias: "bearish" }] },
    ],
    trades: [],
    candles: {},
    sources: { one: { name: "Coach One" }, two: { name: "Coach Two" } },
    hidden: new Set(),
    tiers: {},
    untracked: { trades: new Set(), coaches: new Set() },
    now: Date.parse("2026-03-10T12:00:00Z"),
    ...over,
  });
  it("takes each coach's latest word, carrying levels from an older call when the latest gave none", () => {
    const b = board(ctx(), "2026-03-10");
    expect(sortInstruments(Object.keys(b.by))).toEqual(["BTC", "ES"]);
    const two = b.by.ES.find((r) => r.src === "two")!;
    expect(two.levels).toEqual([{ price: 4900 }]);
    expect(two).toMatchObject({ lvStale: true, lvDate: "2026-03-08", stale: false });
    expect(consensus(b.by.ES).txt).toBe("Split · 1 bearish, 1 bullish");
    // Two days old and no trade open on it: left out, and counted.
    expect(b.older).toBe(1);
    expect(Object.keys(board(ctx(), "2026-03-10", true).by)).toContain("EURUSD");
  });
  it("keeps an older call live while the coach has a trade open on it, and leaves a muted coach out", () => {
    const open = board(ctx({ trades: [{ id: "t", source: "two", instrument: "EURUSD", status: "open" }] }), "2026-03-10");
    expect(Object.keys(open.by)).toContain("EURUSD");
    const muted = board(ctx({ tiers: { two: "muted" } }), "2026-03-10");
    expect(muted.by.ES.map((r) => r.src)).toEqual(["one"]);
    expect(consensus(muted.by.ES)).toEqual({ cls: "bearish", txt: "Bearish" });
  });
});
