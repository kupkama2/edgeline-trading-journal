import { describe, expect, it } from "vitest";
import { coachHistory, marketsNamed, priceSince } from "../shared/call-sheet-history";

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
    expect(priceSince(bars, t + 7200)).toBe("");
  });
});

describe("the markets a post names", () => {
  it("are found by ticker or by name, as whole words", () => {
    expect(marketsNamed("How about that Abcorp buy zone", ["ABC", "XYZ"], { ABC: ["abcorp"] })).toEqual(["ABC"]);
    expect(marketsNamed("xyz looks heavy, abcd too", ["ABC", "XYZ"])).toEqual(["XYZ"]);
  });
});
