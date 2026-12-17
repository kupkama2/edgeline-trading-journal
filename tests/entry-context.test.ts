import { describe, expect, it } from "vitest";
import {
  buildEntryContext,
  cleanEntryContext,
  contextLine,
  contextPatch,
  distanceTo,
  entryContextLines,
  fibLevels,
  levelsAt,
  levelsFromChart,
  onTolerance,
  parseEntryContext,
  type EntryLevel,
} from "../shared/entry-context";

// Made-up market and prices.
const leg = { from: 100, to: 200, source: "drawn" }; // 1 at 100, 0 at 200: 0.786 at 121.4
const coach = (price: number, priceHigh: number | null = null): EntryLevel => ({ kind: "coach", price, priceHigh, name: "VAL", source: "Coach A" });
const base = { market: "ZZZ", tf: "1h", side: "long" as const, stop: 115, target: 160, levels: [] as EntryLevel[], fibs: [leg], at: "2026-01-02T03:04:05.000Z" };

describe("which level an entry is on", () => {
  it("finds the fib ratio under the entry, within 0.15%", () => {
    const c = buildEntryContext({ ...base, entry: 121.5 });
    expect(c.on?.kind).toBe("fib");
    expect(c.on?.name).toBe("0.786");
    expect(c.on?.leg).toEqual({ from: 100, to: 200 });
    expect(c.tf).toBe("1h");
  });

  it("is on nothing when every level is farther than the tolerance", () => {
    const c = buildEntryContext({ ...base, entry: 125 });
    expect(c.on).toBeNull();
    expect(contextLine(c)).toBeNull();
  });

  it("takes the nearest, and a fib before a coach's level at the same distance", () => {
    const at = levelsAt(121.4, [coach(121.4), ...fibLevels([leg])], onTolerance(121.4));
    expect(at[0].kind).toBe("fib");
    expect(at[1].kind).toBe("coach");
    const nearer = levelsAt(121.45, [coach(121.45), ...fibLevels([leg])], onTolerance(121.45));
    expect(nearer[0].kind).toBe("coach");
  });

  it("counts a zone from its edges: inside is on it", () => {
    expect(distanceTo(50, coach(49, 51))).toBe(0);
    expect(distanceTo(52, coach(49, 51))).toBe(1);
    const c = buildEntryContext({ ...base, fibs: [], levels: [coach(149, 151)], entry: 150, stop: 140 });
    expect(c.on?.kind).toBe("coach");
  });

  it("uses three ticks when the tick is wider than 0.15%", () => {
    expect(onTolerance(10, 0.1)).toBeCloseTo(0.3);
    expect(onTolerance(1000, 0.01)).toBeCloseTo(1.5);
  });

  it("names other levels close by, one per kind, and the stop's own level", () => {
    const c = buildEntryContext({ ...base, entry: 121.4, levels: [coach(121.6), { kind: "daily", price: 115, name: "pdLow" }] });
    expect(c.on?.kind).toBe("fib");
    expect(c.near.map((l) => l.kind)).toEqual(["coach"]);
    expect(c.stopOn?.name).toBe("pdLow");
    expect(contextLine(c)).toBe("0.786 fib · 1h · near coach level 121.6 · SL pdLow");
  });

  it("a pegged order is on the level it follows", () => {
    const c = buildEntryContext({ ...base, fibs: [], entry: 130, pegLevel: { kind: "vwap", price: 130, name: "VWAP" }, peg: "VWAP day", from: "pegged" });
    expect(c.on?.name).toBe("VWAP");
    expect(c.peg).toBe("VWAP day");
  });
});

describe("the chart's levels", () => {
  it("reads coaches', daily and drawn levels, and leaves alerts out", () => {
    const { levels, fibs } = levelsFromChart({
      context: [
        { price: 10, priceHigh: null, title: "A · VAH", src: "c1", about: { label: "VAH" } },
        { price: 11, priceHigh: null, title: "pdPOC", src: "daily" },
        { price: 12, priceHigh: null, title: "Alert", src: "alert" },
      ],
      sourceName: (s) => (s === "c1" ? "Coach A" : s),
      drawings: [
        { kind: "fib-retracement", points: [{ time: 1, price: 9 }, { time: 2, price: 13 }] },
        { kind: "horizontal-line", points: [{ time: 1, price: 14 }] },
      ],
      vwap: { value: 15, from: "week" },
      mas: [{ name: "MA200", value: 16 }],
    });
    expect(levels.map((l) => `${l.kind}:${l.name}`)).toEqual(["coach:VAH", "daily:pdPOC", "level:drawn line", "vwap:week VWAP", "ma:MA200"]);
    expect(levels[0].source).toBe("Coach A");
    expect(fibs).toEqual([{ from: 9, to: 13, source: "drawn" }]);
  });
});

describe("kept with the trade", () => {
  const ctx = buildEntryContext({ ...base, entry: 121.4 });

  it("survives the round trip, and junk is not a context", () => {
    expect(parseEntryContext(JSON.stringify(ctx))).toEqual(ctx);
    expect(parseEntryContext("{")).toBeNull();
    expect(cleanEntryContext({ entry: "x" })).toBeNull();
    expect(cleanEntryContext({ ...ctx, near: [{ kind: "nope", price: 1 }] })?.near).toEqual([]);
  });

  it("is written once, and fills the stop and a default target the trade lacks", () => {
    const t = { direction: "long", entryPrice: 121.4, initialStop: null, initialTarget: 127.4, targetSource: "default", entryContext: null };
    expect(contextPatch(t, ctx)).toEqual({ entryContext: JSON.stringify(ctx), initialStop: 115, initialTarget: 160, targetSource: null });
    const known = { ...t, initialStop: 116, initialTarget: 150, targetSource: null, entryContext: JSON.stringify(ctx) };
    expect(contextPatch(known, { ...ctx, stop: 110 })).toEqual({});
  });

  it("never sets a stop on the wrong side of the entry", () => {
    const t = { direction: "short", entryPrice: 121.4, initialStop: null, initialTarget: null, entryContext: null };
    expect(contextPatch(t, ctx).initialStop).toBeUndefined();
  });

  it("draws the level it was on, named on hover", () => {
    const [l] = entryContextLines(ctx);
    expect(l.price).toBeCloseTo(121.4);
    expect(l.title).toBe("0.786 fib");
    expect(l.about?.label).toBe("0.786 fib · 1h");
    expect(entryContextLines(null)).toEqual([]);
  });
});
