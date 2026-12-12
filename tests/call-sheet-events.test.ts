import { describe, expect, it } from "vitest";
import { stopAt, stopPath, tradeEvents, tradeExcursion } from "../shared/call-sheet-trades";
import type { CoachTrade } from "../shared/call-sheet-view";
import type { CandleDoc } from "../shared/call-sheet";

// Made-up coach and prices: nothing here is anyone real.
const at = (iso: string) => Date.parse(iso) / 1000;
const base: CoachTrade = { id: "2026-03-10-zz-1", source: "zz-alba", instrument: "BTC", status: "open", side: "long", entry: 100, stop: 100, stopInitial: 90, target: 130, date: "2026-03-10", openedAt: "2026-03-10T12:00:00Z" };
const moved = { ...base, events: [{ at: "2026-03-10T14:00:00Z", kind: "stop", price: 100, text: "stop to entry" }, { at: "2026-03-10T15:00:00Z", kind: "tp", price: 120, pct: 50 }, { kind: "stop", price: 95 }, { at: "2026-03-10T16:00:00Z", kind: "wat" }] };

describe("the coach's management on a trade", () => {
  it("keeps only dated events of a known kind, oldest first", () => {
    const ev = tradeEvents({ ...moved, events: [...moved.events].reverse() });
    expect(ev.map((e) => e.kind)).toEqual(["stop", "tp"]);
    expect(ev[0].text).toBe("stop to entry");
  });

  it("steps the stop from the first one to each move, at its time", () => {
    const path = stopPath(moved);
    expect(path).toEqual([
      { from: at("2026-03-10T12:00:00Z"), price: 90 },
      { from: at("2026-03-10T14:00:00Z"), price: 100 },
    ]);
    expect(stopAt(path, at("2026-03-10T13:00:00Z"))).toBe(90);
    expect(stopAt(path, at("2026-03-10T14:30:00Z"))).toBe(100);
  });

  it("reads an older trade with only stopMovedAt as one move", () => {
    const path = stopPath({ ...base, stopMovedAt: "2026-03-10T14:00:00Z" });
    expect(path.map((s) => s.price)).toEqual([90, 100]);
  });

  it("takes a moved stop with no time as the stop from the open", () => {
    expect(stopPath(base)).toEqual([{ from: at("2026-03-10T12:00:00Z"), price: 100 }]);
  });

  it("does not count a dip under the new stop from before it was moved as a stop hit", () => {
    const cd = { t: [at("2026-03-10T12:00:00Z"), at("2026-03-10T13:00:00Z"), at("2026-03-10T14:00:00Z"), at("2026-03-10T15:00:00Z")], o: [100, 99, 104, 110], h: [101, 105, 112, 121], l: [99, 95, 103, 108], c: [100, 104, 110, 120], tf: 3600 } as unknown as CandleDoc;
    const ex = tradeExcursion(moved, { BTC: cd }, at("2026-03-10T16:00:00Z") * 1000)!;
    expect(ex.stopHit).toBeNull();
    const dip = { ...cd, l: [99, 95, 99, 108] } as unknown as CandleDoc;
    expect(tradeExcursion(moved, { BTC: dip }, at("2026-03-10T16:00:00Z") * 1000)!.stopHit).toBe(at("2026-03-10T14:00:00Z"));
  });
});
