import { describe, expect, it } from "vitest";
import { needsReview, ownLevelsPatch, reviewPatch, reviewReasons, suggestStops, withOwn } from "../shared/call-sheet-trades";
import type { CallDoc, CoachTrade } from "../shared/call-sheet-view";
import type { CandleDoc } from "../shared/call-sheet";

// Made-up coaches and prices: nothing here is anyone real.
const t0 = Date.parse("2026-03-10T12:00:00Z") / 1000;
const trade = (over: Partial<CoachTrade> = {}): CoachTrade => ({ id: "2026-03-10-zz-1", source: "zz-alba", instrument: "BTC", status: "open", side: "long", entry: 100, date: "2026-03-10", openedAt: "2026-03-10T12:00:00Z", ...over });
const calls: CallDoc[] = [
  { date: "2026-03-10", source: "zz-alba", items: [{ instrument: "BTC", levels: [{ price: 96, label: "Range low" }, { price: 90, label: "Weekly open" }, { price: 104, label: "Range high" }] }] } as never,
  { date: "2026-03-10", source: "zz-borek", items: [{ instrument: "BTC", levels: [{ price: 98, label: "someone else's" }] }] } as never,
];
const candles = { BTC: { t: [t0 - 7200, t0 - 3600, t0], o: [99, 99, 100], h: [101, 102, 101], l: [97.5, 98, 99], c: [100, 100, 100], tf: 3600 } as unknown as CandleDoc };

describe("which open trades need a review", () => {
  it("is an open or waiting trade without a sure stop or entry, or flagged by the scan, until it is reviewed", () => {
    expect(reviewReasons(trade())).toEqual(["no stop"]);
    expect(needsReview(trade())).toBe(true);
    expect(needsReview(trade({ stop: 95 }))).toBe(false);
    expect(reviewReasons(trade({ stop: 95, stopImplied: true }))).toEqual(["stop worked out from the coach's words"]);
    expect(reviewReasons(trade({ entry: null, stop: 95 }))).toEqual(["no entry"]);
    expect(needsReview(trade({ stop: 95, review: "Entry 4% from price at the time" }))).toBe(true);
    expect(needsReview(trade({ status: "win" }))).toBe(false);
    const done = withOwn({ ...trade(), ...reviewPatch(trade(), "discard", "2026-03-11T00:00:00Z") });
    expect(needsReview(done)).toBe(false);
  });

  it("keeps the reader's stop when the review is recorded", () => {
    const withStop = withOwn({ ...trade(), ...ownLevelsPatch(trade(), "stop", 96, "x") });
    const after = reviewPatch(withStop, "track", "y").own;
    expect(after).toMatchObject({ stop: 96, decision: "track", reviewedAt: "y" });
  });
});

describe("stops suggested for a trade", () => {
  it("offers the note's stop, the coach's own levels below a long's entry and the day's low, nearest first", () => {
    const ideas = suggestStops(trade({ note: "Long from the range. Stop 95.5 or below the low." }), calls, candles);
    expect(ideas.map((x) => x.price)).toEqual([97.5, 96, 95.5, 90]);
    expect(ideas.find((x) => x.price === 96)?.why).toMatch(/coach's level: Range low/);
    expect(ideas.find((x) => x.price === 95.5)?.why).toMatch(/note/);
    expect(ideas.find((x) => x.price === 97.5)?.why).toMatch(/24 hours/);
    // Never another coach's level, never on the winning side.
    expect(ideas.some((x) => x.price === 98 || x.price === 104)).toBe(false);
  });
  it("mirrors for a short and gives nothing without an entry or a side", () => {
    expect(suggestStops(trade({ side: "short" }), calls, candles).map((x) => x.price)).toEqual([102, 104]);
    expect(suggestStops(trade({ entry: null }), calls, candles)).toEqual([]);
    expect(suggestStops(trade({ side: undefined }), calls, candles)).toEqual([]);
  });
});
