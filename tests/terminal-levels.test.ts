import { describe, expect, it } from "vitest";
import type { CallCtx } from "../shared/call-sheet-view";
import { CHART_BOX_COLOR, LEVEL_KIND_COLOR, levelInstruments, terminalLevels } from "../shared/terminal-levels";

const ctx: CallCtx = {
  calls: [
    {
      id: "a",
      date: "2026-03-10",
      source: "grp-one",
      items: [
        {
          instrument: "BTC",
          levels: [
            { label: "Box", price: 46000, priceHigh: 46200, chartBox: true },
            { label: "pwPOC (in box)", price: 46100 },
            { label: "Weekly open", price: 47000 },
            { label: "No price", price: null },
          ],
        },
      ],
    },
    { id: "b", date: "2026-03-10", source: "grp-two", items: [{ instrument: "BTC", levels: [{ label: "Range high", price: 46100 }] }, { instrument: "ES", levels: [{ label: "Key", price: 7200 }] }] },
  ],
  trades: [],
  candles: {},
  sources: { "grp-one": { name: "Coach One", short: "ONE" }, "grp-two": { name: "Coach Two", short: "TWO" } },
  hidden: new Set(),
  tiers: {},
  untracked: { trades: new Set(), coaches: new Set() },
  now: Date.parse("2026-03-10T12:00:00Z"),
};
const colorOf = (src: string) => (src === "grp-one" ? "#111111" : "#222222");

describe("the coaches' levels on the terminal's chart", () => {
  it("keeps every priced level as its own line, same price or not, and names whose it is", () => {
    const r = terminalLevels(ctx, "BTC", new Set(), 46500, colorOf);
    expect(r.sources).toEqual(["grp-one", "grp-two"]);
    expect(r.levels.map((l) => l.price)).toEqual([46000, 46100, 47000, 46100]);
    expect(r.levels[1].title).toBe("ONE · pwPOC");
    expect(r.levels[3].title).toBe("TWO · Range high");
    expect(r.levels[3].color).toBe("#222222");
  });
  it("draws a box as shading, named by its two prices when he called it just a box", () => {
    const box = terminalLevels(ctx, "BTC", new Set(), 46500, colorOf).levels[0];
    expect(box).toMatchObject({ title: "ONE · 46,000–46,200", box: true, zone: true, priceHigh: 46200, color: CHART_BOX_COLOR });
  });
  it("colours one coach's levels by kind and drops the name", () => {
    const r = terminalLevels(ctx, "BTC", new Set(["grp-two"]), 46500, colorOf);
    expect(r.sources).toEqual(["grp-one", "grp-two"]);
    expect(r.levels).toHaveLength(3);
    expect(r.levels[1]).toMatchObject({ title: "pwPOC", color: LEVEL_KIND_COLOR.profile });
    expect(r.levels[2]).toMatchObject({ title: "Weekly open", color: LEVEL_KIND_COLOR.big });
  });
  it("has nothing for a symbol no coach spoke about", () => {
    expect(terminalLevels(ctx, "SOL", new Set(), 100, colorOf)).toEqual({ sources: [], levels: [], coaches: [] });
  });
});

describe("which instruments a charted market answers to", () => {
  it("is the coin for a Binance pair and for a Hyperliquid perp", () => {
    expect(levelInstruments("binance", "BTCUSDT")).toEqual(["BTC"]);
    expect(levelInstruments("hyperliquid", "HYPE")).toEqual(["HYPE"]);
  });
  it("is gold for the builder book's gold, the cash index for its index perp, and never the index future", () => {
    expect(levelInstruments("hyperliquid", "xyz:GOLD")).toEqual(["XAU"]);
    expect(levelInstruments("hyperliquid", "xyz:SP500")).toEqual(["SPX", "US500", "SP500"]);
    expect(levelInstruments("hyperliquid", "xyz:SP500")).not.toContain("ES");
    expect(levelInstruments("hyperliquid", "xyz:COIN")).toEqual(["COIN"]);
  });
  it("is the future itself on the Call Sheet's delayed source, at the prices the coaches quote", () => {
    expect(levelInstruments("sheet", "ES")).toEqual(["ES"]);
  });
  it("is nothing for a thousand-coin market, whose prices are not the coin's", () => {
    expect(levelInstruments("hyperliquid", "kPEPE")).toEqual([]);
  });
  it("reads one market's several names together", () => {
    expect(terminalLevels(ctx, ["SOL", "ES"], new Set(), 7000, colorOf).levels.map((l) => l.price)).toEqual([7200]);
  });
});

describe("what a clicked level and its coach carry", () => {
  it("keeps the level's own words and when it was given, and each coach's context on the market", () => {
    const c: CallCtx = {
      ...ctx,
      calls: [{ id: "z", date: "2026-03-10", at: "2026-03-10T08:00:00Z", source: "grp-one", headline: "Range day", link: "https://example.com/p", items: [{ instrument: "BTC", bias: "bullish", lead: "Waiting for a sweep to go long", context: "Range low held.", plan: ["Long the sweep"], levels: [{ label: "Range low", price: 45000, note: "Swept twice", idea: "Long on a reclaim" }] }] }],
    };
    const r = terminalLevels(c, "BTC", new Set(), 46000, colorOf);
    expect(r.levels[0].about).toMatchObject({ label: "Range low", note: "Swept twice", idea: "Long on a reclaim", date: "2026-03-10", instrument: "BTC" });
    expect(r.coaches).toEqual([{ src: "grp-one", instrument: "BTC", bias: "bullish", lead: "Waiting for a sweep to go long", headline: "Range day", context: "Range low held.", plan: ["Long the sweep"], date: "2026-03-10", at: "2026-03-10T08:00:00Z", link: "https://example.com/p", levels: 1 }]);
  });
});

import { sheetTickers } from "../shared/terminal-levels";
describe("the Call Sheet's markets to walk through", () => {
  it("pins BTC, ES and NQ, then lists the rest by their latest post", () => {
    const c: CallCtx = {
      ...ctx,
      calls: [
        { id: "p", date: "2026-03-10", at: "2026-03-10T07:00:00Z", source: "grp-one", items: [{ instrument: "SOL" }, { instrument: "BTC" }] },
        { id: "q", date: "2026-03-10", at: "2026-03-10T09:00:00Z", source: "grp-two", items: [{ instrument: "HYPE" }, { instrument: "XAU", at: "2026-03-10T06:00:00Z" }] },
      ],
    };
    expect(sheetTickers(c).map((t) => t.instrument)).toEqual(["BTC", "ES", "NQ", "HYPE", "SOL", "XAU"]);
    expect(sheetTickers(c)[1]).toEqual({ instrument: "ES", at: null });
  });
});

import { terminalDrawings } from "../shared/terminal-levels";
describe("the coaches' drawings on the terminal's chart", () => {
  it("gathers each switched-on coach's drawings from his call and his running trade on the market", () => {
    const line = { kind: "line", points: [{ t: "2026-03-10T08:00:00Z", p: 46000 }, { t: "2026-03-10T10:00:00Z", p: 46500 }] };
    const c = {
      ...ctx,
      calls: [
        { id: "p", date: "2026-03-10", source: "grp-one", items: [{ instrument: "BTC", drawings: [line, { kind: "spiral" }] }] },
        { id: "q", date: "2026-03-10", source: "grp-two", items: [{ instrument: "BTC", drawings: [line] }] },
      ],
      trades: [
        { id: "t1", source: "grp-one", instrument: "BTC", status: "open", side: "long", entry: 46000, date: "2026-03-10", drawings: [{ ...line, kind: "arrow" }] },
        { id: "t2", source: "grp-one", instrument: "BTC", status: "closed", side: "long", entry: 46000, date: "2026-03-09", drawings: [line] },
      ],
    } as unknown as CallCtx;
    const d = terminalDrawings(c, "BTC", new Set(["grp-two"]));
    expect(d.map((x) => [x.src, x.drawings.map((g) => g.kind)])).toEqual([
      ["grp-one", ["line"]],
      ["grp-one", ["arrow"]],
    ]);
    expect(terminalDrawings(c, "ES", new Set())).toEqual([]);
  });
});

import { planSides } from "../shared/terminal-levels";
describe("the levels a coach trades from", () => {
  it("reads the prices of each long and short line of his plan", () => {
    expect(planSides(["Short at nVAH 7,195 (first resistance)", "Short at nwVAL 7,341-7,347", "Long only at the SFP of the lows 6,982.50-6,973.75", "wait for NY open"]).map((t) => [t.side, t.prices, t.stop, t.targets])).toEqual([
      ["short", [7195], null, []],
      ["short", [7341, 7347], null, []],
      ["long", [6982.5, 6973.75], null, []],
    ]);
  });
  it("reads a whole trade: the entry zone, the stop and the target, not the H4 in the stop's words", () => {
    expect(planSides(["Short 40-42, stop H4 close above 43.50 → 36"]).map((t) => [t.side, t.prices, t.stop, t.targets])).toEqual([["short", [40, 42], 43.5, [36]]]);
    expect(planSides(["Long 2.10, target 2.60, stop 1.95"]).map((t) => [t.prices, t.stop, t.targets])).toEqual([[[2.1], 1.95, [2.6]]]);
  });
  it("does not take a side from short-term, long-term, as long as or sell-side", () => {
    const read = (l: string) => planSides([l]).map((t) => [t.side, t.prices]);
    expect(read("Short-term long at 95,000")).toEqual([["long", [95000]]]);
    expect(read("Take the sell-side liquidity at 94,200, then buy 94,500")).toEqual([["long", [94500]]]);
    expect(read("Bullish as long as 93,000 holds")).toEqual([]);
    expect(read("Long-term support 88,000")).toEqual([]);
  });
  it("reads k as thousands and leaves a fib's ratio out of the prices", () => {
    const read = (l: string) => planSides([l]).map((t) => [t.prices, t.stop, t.targets]);
    expect(read("Long 95.5k, stop 94k, target 98.25k")).toEqual([[[95500], 94000, [98250]]]);
    expect(read("Short 97-98.5k")).toEqual([[[97000, 98500], null, []]]);
    expect(read("Long at the 0.618 (94,300), stop 93,800")).toEqual([[[94300], 93800, []]]);
    expect(read("Long the 0.5 fib at 3,120")).toEqual([[[3120], null, []]]);
    // A coin that trades there keeps its price.
    expect(read("Long 0.618, target 0.70")).toEqual([[[0.618], null, [0.7]]]);
  });
  it("draws a plan's whole trade: the entry zone shaded, the stop and target as lines", () => {
    const ltc: CallCtx = { ...ctx, calls: [{ id: "d", date: "2026-03-10", source: "grp-one", items: [{ instrument: "LTC", plan: ["Short 40-42, stop H4 close above 43.50 → 36"], levels: [] }] }] } as CallCtx;
    const r = terminalLevels(ltc, "LTC", new Set(), 40, colorOf).levels;
    expect(r.map((l) => [l.title, l.price, l.priceHigh, l.zone, l.trade])).toEqual([
      ["▼ entry", 40, 42, true, "short"],
      ["stop", 43.5, null, false, "short"],
      ["target", 36, null, false, "short"],
    ]);
  });
  it("marks the levels his plan names with their side, and only those", () => {
    const es: CallCtx = {
      ...ctx,
      calls: [
        {
          id: "c",
          date: "2026-03-10",
          source: "grp-one",
          items: [
            {
              instrument: "ES",
              plan: ["Short at nVAH 7,195", "Long at the lows 6,982.50-6,973.75"],
              levels: [
                { label: "nVAH", price: 7195 },
                { label: "SFP of the lows", price: 6973.75, priceHigh: 6982.5 },
                { label: "Level 7,220.50", price: 7220.5 },
                { label: "Key", price: 7053.75, tradable: true },
              ],
            },
          ],
        },
      ],
    } as CallCtx;
    const r = terminalLevels(es, "ES", new Set(), 7100, colorOf).levels;
    expect(r.map((l) => [l.title, l.trade ?? null])).toEqual([
      ["▼ nVAH", "short"],
      ["▲ SFP of the lows", "long"],
      ["", null],
      ["Key", null],
    ]);
  });
  it("falls back to his boxes and tradable levels when his plan names no side", () => {
    const r = terminalLevels(ctx, "BTC", new Set(["grp-two"]), 46500, colorOf).levels;
    expect(r.map((l) => l.trade ?? null)).toEqual([true, null, null]);
  });
});
