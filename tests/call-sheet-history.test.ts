import { describe, expect, it } from "vitest";
import { coachHistory, earlierLevels, marketsNamed, priceSince } from "../shared/call-sheet-history";
import { CHART_BOX_COLOR, LEVEL_KIND_COLOR, earlierContext, type ContextLevel } from "../shared/terminal-levels";

// A made-up coach and prices.
const calls = [
  { id: "a", date: "2026-03-08", source: "c-one", at: "2026-03-08T10:00:00Z", items: [{ instrument: "ABC", bias: "bullish", lead: "Buying 118 to 120", levels: [{ label: "buy zone", price: 118, priceHigh: 120 }, { label: "target", price: 130.5 }] }] },
  { id: "b", date: "2026-03-01", source: "c-one", at: "2026-03-01T10:00:00Z", items: [{ instrument: "ABC", lead: "too old" }] },
  { id: "c", date: "2026-03-09", source: "c-two", at: "2026-03-09T10:00:00Z", items: [{ instrument: "ABC", lead: "another coach" }] },
];
const trades = [{ id: "t", source: "c-one", instrument: "ABC", status: "open", side: "long", entry: 118.7, postedAt: "2026-03-09T09:00:00Z" }];

describe("a coach's earlier calls", () => {
  it("are his own, on each market, oldest first, within the last days", () => {
    const h = coachHistory(calls, trades, "c-one", "2026-03-10T12:00:00Z")!;
    expect(h.instruments).toEqual(["ABC"]);
    const text = h.text({ ABC: "from 121: low 117 then high 133, now 132" });
    expect(text).toContain("2026-03-08 10:00 call: bullish. Buying 118 to 120. levels: buy zone 118-120; target 130.5");
    expect(text).toContain("trade: long open, entry 118.7");
    expect(text.indexOf("call:")).toBeLessThan(text.indexOf("trade:"));
    expect(text).not.toContain("too old");
    expect(text).not.toContain("another coach");
    expect(text).toContain("price since the first of these: from 121");
  });
  it("leaves out what was posted after", () => {
    expect(coachHistory(calls, trades, "c-one", "2026-03-01T09:00:00Z")).toBeNull();
  });
});

describe("price since a call", () => {
  it("says the low and the high in the order they came", () => {
    const t = Date.parse("2026-03-08T10:00:00Z") / 1000;
    const bars = [{ t, h: 122, l: 120, c: 121 }, { t: t + 3600, h: 121, l: 117, c: 118 }, { t: t + 7200, h: 133, l: 118, c: 132 }];
    expect(priceSince(bars, t)).toBe("from 121: low 117 (03-08 11:00) then high 133 (03-08 12:00), now 132");
    expect(priceSince(bars, t, t + 3600)).toContain("now 118");
    expect(priceSince(bars, t, t + 3599)).toBe("");
    expect(priceSince(bars, t + 7200)).toBe("");
  });
});

describe("the markets a post names", () => {
  it("are found by ticker or by name, as whole words", () => {
    expect(marketsNamed("How about that Abcorp buy zone", ["ABC", "XYZ"], { ABC: ["abcorp"] })).toEqual(["ABC"]);
    expect(marketsNamed("xyz looks heavy, abcd too", ["ABC", "XYZ"])).toEqual(["XYZ"]);
  });
});

// The same made-up coach over a week: a zone and a target on the 8th, restated and added to on the 9th, read from a post on the 10th.
const week = [
  ...calls,
  { id: "d", date: "2026-03-09", source: "c-one", at: "2026-03-09T15:00:00Z", link: "https://example.test/d", items: [{ instrument: "ABC", lead: "Still buying the zone", levels: [{ label: "buy zone", price: 118.02, priceHigh: 120 }, { label: "weekly pivot", price: 125 }, { label: "stretch", price: 140 }, { label: "no price" }] }, { instrument: "XYZ", levels: [{ label: "other market", price: 50 }] }] },
  { id: "e", date: "2026-03-10", source: "c-one", at: "2026-03-10T09:00:00Z", items: [{ instrument: "ABC", lead: "How about that buy zone", levels: [{ label: "target", price: 130.5 }] }] },
  { id: "f", date: "2026-03-10", source: "c-one", at: "2026-03-10T11:00:00Z", items: [{ instrument: "ABC", levels: [{ label: "posted after", price: 111 }] }] },
  { id: "g", date: "2026-03-09", source: "c-two", at: "2026-03-09T16:00:00Z", items: [{ instrument: "ABC", levels: [{ label: "someone else", price: 122 }] }] },
];
const NOW = "2026-03-10T09:00:00Z";

describe("a coach's earlier levels on a market", () => {
  it("are his own on that market, from before the call and within the week, each with its day", () => {
    const got = earlierLevels(week, "c-one", "abc", NOW);
    expect(got.map((e) => [e.level.label, e.level.price, e.date])).toEqual([
      ["buy zone", 118.02, "2026-03-09"],
      ["weekly pivot", 125, "2026-03-09"],
      ["stretch", 140, "2026-03-09"],
      ["target", 130.5, "2026-03-08"],
    ]);
    expect(got[0]).toMatchObject({ at: Date.parse("2026-03-09T15:00:00Z"), atIso: "2026-03-09T15:00:00Z", instrument: "ABC", lead: "Still buying the zone", link: "https://example.test/d" });
    expect(earlierLevels(week, "c-one", "ABC", "not a time")).toEqual([]);
    expect(earlierLevels(week, "c-one", "ABC", NOW, { days: 0.5 })).toEqual([]);
  });
  it("give way to the call's own level at the same price, and the newest of two stays", () => {
    const got = earlierLevels(week, "c-one", "ABC", NOW, { current: [{ price: 130.52 }] });
    // 130.5 is the call's own (within 0.05%); the zone of the 8th (118 to 120) is the 9th's (118.02 to 120) restated.
    expect(got.map((e) => e.level.price)).toEqual([118.02, 125, 140]);
    // A line at a zone's edge is not the zone.
    expect(earlierLevels(week, "c-one", "ABC", NOW, { current: [{ price: 120 }] }).some((e) => e.level.price === 118.02)).toBe(true);
    // A tick wider than 0.05% makes 125 and 125.2 one price.
    expect(earlierLevels(week, "c-one", "ABC", NOW, { current: [{ price: 125.2 }], tick: 0.25 }).some((e) => e.level.price === 125)).toBe(false);
  });
  it("keep the nearest to the price when there are too many", () => {
    const got = earlierLevels(week, "c-one", "ABC", NOW, { last: 126, max: 2 });
    expect(got.map((e) => e.level.price)).toEqual([125, 130.5]);
    // Inside a zone is at no distance.
    expect(earlierLevels(week, "c-one", "ABC", NOW, { last: 119, max: 1 })[0].level.price).toBe(118.02);
  });
  it("are drawn by kind, from when each was given, and marked as earlier", () => {
    const own: ContextLevel[] = [{ price: 130.5, priceHigh: null, title: "target", color: LEVEL_KIND_COLOR.other, fade: 1, dashed: false, dotted: false, zone: false, box: false, src: "c-one" }];
    const drawn = earlierContext(week, "c-one", ["ABC"], NOW, own, 126);
    expect(drawn.map((l) => l.price)).toEqual([125, 118.02, 140]);
    expect(drawn.every((l) => l.earlier && l.src === "c-one")).toBe(true);
    expect(drawn[0]).toMatchObject({ color: LEVEL_KIND_COLOR.big, zone: false, from: Date.parse("2026-03-09T15:00:00Z"), about: { label: "weekly pivot", date: "2026-03-09", lead: "Still buying the zone" } });
    expect(drawn[1]).toMatchObject({ color: LEVEL_KIND_COLOR.box, zone: true, priceHigh: 120 });
    expect(earlierContext(week, "c-one", ["ABC"], NOW, own, 126).some((l) => l.color === CHART_BOX_COLOR)).toBe(false);
    expect(earlierContext(week, "c-two", ["ABC"], NOW, [], 126).map((l) => l.price)).toEqual([122]);
  });
});
