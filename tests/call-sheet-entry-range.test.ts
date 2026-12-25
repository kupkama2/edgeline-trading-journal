import { describe, expect, it } from "vitest";
import { boxFrom, entryAway, entryRange, entryText, tradeLead } from "../shared/call-sheet-trades";
import { tradeCrossing } from "../shared/call-sheet-alerts";
import type { CoachTrade } from "../shared/call-sheet-view";

const zec = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "z", source: "c-one", instrument: "ZEC", status: "planned", side: "short", entry: 822.5, entryZone: [815, 830], stop: 846, target: 735, ...x });

describe("a coach's entry range", () => {
  it("is read under both names it is written, low first, and shown whole", () => {
    expect(entryRange(zec())).toEqual({ lo: 815, hi: 830 });
    expect(entryRange(zec({ entryZone: undefined, zone: [830, 815] }))).toEqual({ lo: 815, hi: 830 });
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

  it("opens the waiting box from the edge on each price's side, and a filled one from the fill", () => {
    const pos = { entry: 822.5, range: { lo: 815, hi: 830 }, ahead: true };
    expect([boxFrom(pos, 846), boxFrom(pos, 735), boxFrom(pos, 820)]).toEqual([830, 815, 822.5]);
    expect(boxFrom({ ...pos, ahead: false }, 846)).toBe(822.5);
    expect(boxFrom({ entry: 822.5, ahead: true }, 846)).toBe(822.5);
  });
});
