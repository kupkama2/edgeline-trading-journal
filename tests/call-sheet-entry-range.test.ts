import { describe, expect, it } from "vitest";
import { boxFrom, entryAway, entryRange, entryText, tradeLead } from "../shared/call-sheet-trades";
import { coachTradeBoxes, drawnByBox } from "../shared/coach-trade-boxes";
import { crossingAlerts, openedAlerts, tradeCrossing } from "../shared/call-sheet-alerts";
import type { CallCtx, CoachTrade } from "../shared/call-sheet-view";

const zec = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "z", source: "c-one", instrument: "ZEC", status: "planned", side: "short", entry: 822.5, entryZone: [815, 830], stop: 846, target: 735, ...x });

describe("a coach's entry range", () => {
  it("is read under both names it is written, low first, and shown whole", () => {
    expect(entryRange(zec())).toEqual({ lo: 815, hi: 830 });
    expect(entryRange(zec({ entryZone: undefined, zone: [830, 815] }))).toEqual({ lo: 815, hi: 830 });
    // An older zone he enters at the edge of is the area he watches, not a range.
    expect(entryRange(zec({ entryZone: undefined, zone: [830, 815], entry: 815 }))).toBeNull();
    expect(entryText(zec())).toMatch(/^815(\.0+)?–830(\.0+)?$/);
    expect(tradeLead(zec()).text).toContain(`at ${entryText(zec())}`);
    // Filled, his fill is the entry.
    expect(entryText(zec({ status: "open", entry: 817 }))).toMatch(/^817(\.0+)?$/);
    expect(tradeLead(zec({ status: "open", entry: 817 })).text).toMatch(/from 817/);
  });

  it("is nothing for one price, a broken range, or an entry the reader set himself", () => {
    for (const z of [undefined, null, [815], [815, 815], [815, "830"], [0, 830], "815-830"]) expect(entryRange(zec({ entryZone: z }))).toBeNull();
    const mine = zec({ entry: 820, own: { entry: 820 } });
    expect(entryRange(mine)).toBeNull();
    expect(entryText(mine)).toMatch(/^820/);
    expect(entryText(zec({ entry: null, entryZone: undefined }))).toBe("");
  });

  it("is as far as its nearer edge, and no distance inside it", () => {
    expect(entryAway(zec(), 817)).toBe(0);
    expect(entryAway(zec(), 733.5)).toBeCloseTo(0.1);
    expect(entryAway(zec(), 913)).toBeCloseTo(0.1);
    expect(entryAway(zec({ entryZone: undefined }), 740.25)).toBeCloseTo(0.1);
    expect(entryAway(zec({ entry: null, entryZone: undefined }), 800)).toBeNull();
  });

  it("is reached at the edge price comes to first", () => {
    expect(tradeCrossing(zec(), 814)).toBeNull();
    expect(tradeCrossing(zec(), 816)).toBe("fill");
    const long = zec({ side: "long", stop: 800, target: 900 });
    expect(tradeCrossing(long, 831)).toBeNull();
    expect(tradeCrossing(long, 829)).toBe("fill");
  });

  it("is named whole in both alerts, and the alert that already rang keeps its key", () => {
    const now = Date.parse("2026-12-25T23:30:00Z");
    const t = zec({ openedAt: "2026-12-25T23:20:00Z", date: "2026-12-25" });
    const candles = { ZEC: { tf: 900, t: [now / 1000], o: [816], h: [816], l: [816], c: [816] } };
    const ctx = { calls: [], trades: [t], candles, sources: {}, hidden: new Set(), tiers: {}, untracked: { trades: new Set(), coaches: new Set() }, now } as unknown as CallCtx;
    expect(crossingAlerts(ctx).map((a) => [a.key, a.body])).toEqual([["cross|z|fill|822.5", entryText(t)]]);
    expect(openedAlerts(ctx)[0].body).toContain(`Entry ${entryText(t)} ·`);
  });

  it("goes with the trade's box on the coach's and the symbol's chart, waiting and running", () => {
    const at = { postedAt: "2026-12-25T23:20:00Z", openedAt: "2026-12-25T23:20:00Z" };
    const b = coachTradeBoxes([zec(at), zec({ ...at, id: "o", status: "open", entry: 817 }), zec({ ...at, id: "p", entryZone: undefined })], Date.parse("2026-12-26T00:00:00Z"));
    expect(b.waiting.map((x) => x.range)).toEqual([{ lo: 815, hi: 830 }, undefined]);
    expect(b.past.map((x) => [x.entry, x.range])).toEqual([[817, { lo: 815, hi: 830 }]]);
    // The box draws the range, so the "limit" zone is not drawn again under it.
    expect(drawnByBox({ price: 815, src: "c-one", about: { label: "short limit" } }, [b.waiting[0]])).toBe(true);
    expect(drawnByBox({ price: 830, src: "c-one", about: { label: "short entry" } }, [b.waiting[0]])).toBe(true);
    expect(drawnByBox({ price: 815, src: "c-one", about: { label: "short limit" } }, [b.waiting[1]])).toBe(false);
    // Another trade's target at the range's edge stays.
    expect(drawnByBox({ price: 815, src: "c-one", about: { label: "long target" } }, [b.waiting[0]])).toBe(false);
    // So does a long at its edge, and a new entry at the edge of a range already filled.
    expect(drawnByBox({ price: 815, src: "c-one", about: { label: "long limit" } }, [b.waiting[0]])).toBe(false);
    expect(drawnByBox({ price: 830, src: "c-one", about: { label: "short entry" } }, [b.past[0]])).toBe(false);
  });

  it("opens the waiting box from the edge on each price's side, and a filled one from the fill", () => {
    const pos = { entry: 822.5, range: { lo: 815, hi: 830 }, ahead: true };
    expect([boxFrom(pos, 846), boxFrom(pos, 735), boxFrom(pos, 820)]).toEqual([830, 815, 822.5]);
    expect(boxFrom({ ...pos, ahead: false }, 846)).toBe(822.5);
    expect(boxFrom({ entry: 822.5, ahead: true }, 846)).toBe(822.5);
  });
});
