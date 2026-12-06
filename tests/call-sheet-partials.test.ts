import { describe, expect, it } from "vitest";
import { blendedR, notePartials, partialsPatch, rAt, withOwn } from "../shared/call-sheet-trades";
import type { CoachTrade } from "../shared/call-sheet-view";
import type { CandleDoc } from "../shared/call-sheet";

// Made-up coach and prices: nothing here is anyone real.
const base: CoachTrade = { id: "2026-03-10-zz-1", source: "zz-alba", instrument: "BTC", status: "open", side: "long", entry: 100, stop: 90, date: "2026-03-10", openedAt: "2026-03-10T13:38:00Z" };
const at = (iso: string) => Date.parse(iso) / 1000;
const candles = { BTC: { t: [at("2026-03-10T14:45:00Z")], c: [118], tf: 900 } as unknown as CandleDoc };

describe("partial profits on a coach's trade", () => {
  it("reads a price as R from the first stop", () => {
    expect(rAt(base, 120)).toBe(2);
    expect(rAt({ ...base, side: "short", stop: 110 }, 80)).toBe(2);
    expect(rAt({ ...base, stop: undefined }, 120)).toBeNull();
  });

  it("banks each partial at its share and counts the rest at the price now", () => {
    const t = withOwn({ ...base, ...partialsPatch(base, [{ at: "2026-03-10T14:19:00Z", price: 120, pct: 25 }, { at: "2026-03-10T15:00:00Z", price: 130, pct: 25 }]) });
    const b = blendedR(t, 110)!;
    expect(b.takenPct).toBe(50);
    expect(b.banked).toBeCloseTo(0.25 * 2 + 0.25 * 3);
    expect(b.openPct).toBe(50);
    expect(b.openR).toBeCloseTo(0.5 * 1);
    expect(b.total).toBeCloseTo(1.75);
  });

  it("never takes off more than the whole position, and a fully closed trade is all banked", () => {
    const t = withOwn({ ...base, ...partialsPatch(base, [{ at: "2026-03-10T14:00:00Z", price: 120, pct: 60 }, { at: "2026-03-10T15:00:00Z", price: 110, pct: 60 }]) });
    const b = blendedR(t, null)!;
    expect(b.takenPct).toBe(100);
    expect(b.banked).toBeCloseTo(0.6 * 2 + 0.4 * 1);
    expect(b.total).toBeCloseTo(1.6);
  });
});

describe("profits the note says were taken", () => {
  it("offers each time followed by profit words, with the note's price or the candle then", () => {
    const note = "Alba 13:38 UTC: 'in here.' 13:52: 'moving nicely'. 15:05 UTC: 'first TP1 done' at the session VWAP (~128.5 on the chart); 15:40: 'took profit on another chunk into the push'. 18:20: 'holding the rest'.";
    const ideas = notePartials({ ...base, note }, candles);
    expect(ideas.map((x) => [x.at, x.price, x.label])).toEqual([
      ["2026-03-10T15:05:00.000Z", 128.5, "TP1"],
      ["2026-03-10T15:40:00.000Z", 118, "Profit"],
    ]);
  });
  it("gives nothing without profit words", () => {
    expect(notePartials({ ...base, note: "13:52: 'moving'. 18:20: 'holding'." }, candles)).toEqual([]);
  });
});
