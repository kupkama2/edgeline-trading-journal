import { describe, expect, it } from "vitest";
import { astekzUpdates, followedMarks, howText, managedMarks, moveEvents, positionMoves, sigilUpdates, tickerOf, type MoveUpdate } from "../shared/position-moves";

const u = (date: string, x: Partial<MoveUpdate>): MoveUpdate => ({ date, opened: [], closed: [], resized: [], ...x });
import { barsFromCloses, llamaKeyOf, outcomeOf, recordOf } from "../shared/followed-series";

const pos = (key: string, amount: number, valueUsd: number | null = null) => ({ key, name: key, symbol: key, amount, valueUsd });
const size = (key: string, from: number, to: number) => ({ key, name: key, symbol: key, from, to, valueUsd: null });

describe("what a followed portfolio is doing with each position", () => {
  const updates = [
    u("2026-11-01", { opened: [pos("AAA", 100, 500)] }),
    u("2026-11-03", { resized: [size("AAA", 100, 150), size("BBB", 1000, 800)] }),
    // A quiet update for AAA in between does not end its run.
    u("2026-11-05", { resized: [size("BBB", 800, 400)] }),
    u("2026-11-08", { resized: [size("AAA", 150, 180)], closed: [pos("BBB", 400, 90)] }),
    u("2026-11-09", { closed: [pos("CCC", 7, 30)] }),
  ];
  const by = new Map(positionMoves(updates).map((p) => [p.key, p]));

  it("a position opened and added to is being built, from nothing", () => {
    const a = by.get("AAA")!;
    expect(a).toMatchObject({ state: "building", fresh: true, held: 180, runFrom: 0, runPct: null, firstDate: "2026-11-01", lastDate: "2026-11-08" });
    expect(a.run.map((s) => s.kind)).toEqual(["open", "add", "add"]);
    expect(howText(a)).toBe("Opened, then added 2 times over 7 days: +50.0%, +20.0%");
  });

  it("one cut twice and then closed was left in three steps, all of it gone", () => {
    const b = by.get("BBB")!;
    expect(b).toMatchObject({ state: "closed", held: 0, runFrom: 1000, runPct: 100, valueUsd: 90 });
    expect(howText(b)).toBe("Left in 3 steps over 5 days: −20.0%, −50.0%, closed");
  });

  it("one closed outright says so", () => {
    expect(howText(by.get("CCC")!)).toBe("Closed in one go");
  });

  it("a step the other way starts a new run: trimmed after building is exiting, by the share cut", () => {
    const [p] = positionMoves([u("2026-11-01", { opened: [pos("X", 10)] }), u("2026-11-02", { resized: [size("X", 10, 20)] }), u("2026-11-03", { resized: [size("X", 20, 15)] })]);
    expect(p).toMatchObject({ state: "exiting", fresh: false, runFrom: 20, held: 15 });
    expect(p.runPct).toBeCloseTo(25, 6);
    expect(p.steps).toHaveLength(3);
    expect(howText(p)).toBe("Cut once: −25.0%");
  });

  it("the most recently touched come first", () => {
    expect(positionMoves(updates).map((p) => p.key)).toEqual(["CCC", "BBB", "AAA"]);
  });

  it("the events are the opens and closes, newest first, with ids that do not change between reads", () => {
    const ev = moveEvents("sigil", updates);
    expect(ev.map((e) => e.id)).toEqual(["sigil:2026-11-09:closed:CCC", "sigil:2026-11-08:closed:BBB", "sigil:2026-11-01:opened:AAA"]);
    expect(moveEvents("sigil", updates.slice().reverse()).map((e) => e.id)).toEqual(ev.map((e) => e.id));
  });
});

describe("the two sources", () => {
  it("Sigil: added, removed and resized by amount; a baseline and dust are not moves", () => {
    const change = (date: string, status: "ok" | "baseline", x: object) => ({ date, status, portfolioValueUsd: 0, positionCount: 0, added: [], removed: [], resized: [], dust: [], source: "t", ...x }) as any;
    const ups = sigilUpdates([
      change("2026-11-02", "ok", { added: [{ name: "Silencio", symbol: "SLC", amount: 5, totalUsd: 81 }], dust: [{ name: "Tiny", symbol: "TNY", direction: "in" }], resized: [{ name: "Pearl", symbol: "PEARL", from: 10, to: 12, pct: 20, totalUsd: 40 }] }),
      change("2026-11-01", "baseline", { added: [{ name: "Old", symbol: "OLD", amount: 1, totalUsd: 1 }] }),
    ]);
    expect(ups).toHaveLength(1);
    expect(ups[0].opened).toEqual([{ key: "Silencio|SLC", name: "Silencio", symbol: "SLC", amount: 5, valueUsd: 81 }]);
    expect(moveEvents("sigil", ups).map((e) => e.symbol)).toEqual(["SLC"]);
    expect(positionMoves(ups).map((p) => [p.symbol, p.state])).toEqual([
      ["SLC", "building"],
      ["PEARL", "building"],
    ]);
  });

  it("Astekz: bought and sold by ticker", () => {
    const ups = astekzUpdates([{ date: "2026-11-03", since: "2026-11-02", bought: [{ ticker: "HYPE", name: "Hyperliquid", qty: 10, valueUsd: 330 }], sold: [{ ticker: "BTC", name: "Bitcoin", qty: 0.1, valueUsd: 6000 }], resized: [{ ticker: "PEARL", name: "Pearl", from: 100, to: 60, pct: -40 }], cashDelta: 0 }]);
    expect(moveEvents("astekz", ups).map((e) => `${e.kind} ${e.symbol}`)).toEqual(["closed BTC", "opened HYPE"]);
    expect(positionMoves(ups).find((p) => p.symbol === "PEARL")).toMatchObject({ state: "exiting", runPct: 40 });
  });
});

describe("the average entry and exit, from the days the changes were seen", () => {
  const sized = (key: string, from: number, to: number, valueUsd: number) => ({ key, name: key, symbol: key, from, to, valueUsd });
  it("weights every buy by the amount it added, and every sale by the amount it took off", () => {
    // Opened 100 at 5.00, added 50 at 6.00 (150 worth 900), cut 75 at 8.00 (75 left worth 600), closed 75 at 10.00.
    const [p] = positionMoves([
      u("2026-11-01", { opened: [pos("AAA", 100, 500)] }),
      u("2026-11-03", { resized: [sized("AAA", 100, 150, 900)] }),
      u("2026-11-05", { resized: [sized("AAA", 150, 75, 600)] }),
      u("2026-11-08", { closed: [pos("AAA", 75, 750)] }),
    ]);
    expect(p.steps.map((s) => s.price)).toEqual([5, 6, 8, 10]);
    expect(p.avgEntry).toBeCloseTo((100 * 5 + 50 * 6) / 150, 9);
    expect(p.avgExit).toBeCloseTo((75 * 8 + 75 * 10) / 150, 9);
    expect(p.entryWhole).toBe(true);
  });

  it("says when the position was held before the record starts, so only the adds are in the average", () => {
    const [p] = positionMoves([u("2026-11-03", { resized: [sized("OLD", 100, 150, 900)] })]);
    expect(p).toMatchObject({ avgEntry: 6, entryWhole: false, avgExit: null });
  });

  it("has no average where the source gave no value", () => {
    const [p] = positionMoves([u("2026-11-01", { opened: [pos("NIL", 10)] })]);
    expect(p.avgEntry).toBeNull();
  });
});

describe("what a price history is asked for under", () => {
  it("a contract on a chain the history knows, a CoinGecko id, or the id in the asset's link", () => {
    expect(llamaKeyOf({ slug: "sol", ca: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" })).toBe("solana:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
    expect(llamaKeyOf({ coinId: "pearl" })).toBe("coingecko:pearl");
    expect(llamaKeyOf({ slug: null, ca: null, link: "https://www.coingecko.com/en/coins/aleo" })).toBe("coingecko:aleo");
  });
  it("nothing for a chain it does not cover, a private holding, or anything that is not an id", () => {
    expect(llamaKeyOf({ slug: "robinhood", ca: "0xE0514A254B465C8c804F77230FB1059f84b21E18" })).toBeNull();
    expect(llamaKeyOf({ slug: null, ca: null, link: null })).toBeNull();
    expect(llamaKeyOf({ coinId: "../../etc" })).toBeNull();
    expect(llamaKeyOf({ slug: "eth", ca: "0x123/../x" })).toBeNull();
  });
});

describe("daily bars from daily closes", () => {
  it("opens each day where the day before closed, one bar a day, with no wick it cannot know", () => {
    const D = 86400_000;
    const bars = barsFromCloses([
      { t: 10 * D + 5, price: 100 },
      { t: 11 * D + 9, price: 110 },
      // Two readings on one day: the later one is the close.
      { t: 12 * D + 1, price: 90 },
      { t: 12 * D + 7, price: 95 },
    ]);
    expect(bars).toEqual([
      { t: 10 * D, o: 100, h: 100, l: 100, c: 100 },
      { t: 11 * D, o: 100, h: 110, l: 100, c: 110 },
      { t: 12 * D, o: 110, h: 110, l: 95, c: 95 },
    ]);
  });
});

describe("the followed portfolios on the screener", () => {
  it("matches a market to a holding on the bare ticker", () => {
    expect(tickerOf("BTC")).toBe("BTC");
    expect(tickerOf("xyz:NVDA")).toBe("NVDA");
    expect(tickerOf("kPEPE")).toBe("PEPE");
    expect(tickerOf("vntl:ANTHROPIC")).toBe("ANTHROPIC");
    // A coin that merely starts with a k is left alone.
    expect(tickerOf("kaito")).toBe("KAITO");
  });

  it("marks each position moved since the day asked for with its latest run, and leaves older ones out", () => {
    const marks = followedMarks(
      "sigil",
      [u("2026-10-01", { opened: [pos("OLD", 5, 50)] }), u("2026-11-05", { opened: [pos("GNO", 1, 100)] }), u("2026-11-09", { resized: [{ key: "GNO", name: "GNO", symbol: "GNO", from: 1, to: 2, valueUsd: 210 }] }), u("2026-11-10", { closed: [pos("SOL", 3, 500)] })],
      "2026-11-01",
    );
    expect(marks.map((m) => [m.symbol, m.state, m.fresh])).toEqual([
      ["SOL", "closed", false],
      ["GNO", "building", true],
    ]);
    expect(marks[1]).toMatchObject({ portfolio: "sigil", lastDate: "2026-11-09", how: "Opened, then added once over 4 days: +100%" });
  });
});

describe("everything a portfolio is managing", () => {
  it("is what it holds now, each with what it has been doing, plus what it closed", () => {
    const moved = followedMarks("sigil", [u("2026-11-05", { opened: [pos("GNO", 1, 100)] }), u("2026-11-10", { closed: [pos("SOL", 3, 500)] })], "2026-11-01");
    const marks = managedMarks(
      "sigil",
      [
        { name: "GNO", symbol: "GNO", valueUsd: 90, weight: 0.3 },
        { name: "BTC", symbol: "BTC", valueUsd: 9000, weight: 30 },
      ],
      moved,
      "2026-11-15",
    );
    expect(marks.map((m) => [m.symbol, m.state, m.weight ?? null])).toEqual([
      ["GNO", "building", 0.3],
      ["BTC", "held", 30],
      ["SOL", "closed", null],
    ]);
    expect(marks[1]).toMatchObject({ lastDate: "2026-11-15", how: "Held, no change in the period" });
  });
});

describe("did the moves pay", () => {
  const D = 86400_000;
  const at = (day: string) => new Date(`${day}T12:00:00Z`).getTime();
  // 100 on the 1st, 110 a week on, 90 a month on, 95 at the end.
  const points = [
    { t: at("2026-10-01"), price: 100 },
    { t: at("2026-10-08"), price: 110 },
    { t: at("2026-10-31"), price: 90 },
    { t: at("2026-11-20"), price: 95 },
  ];
  const move = (side: "buy" | "sell", date = "2026-10-01", price = 100) => ({ key: "X", name: "X", symbol: "X", date, side, price });

  it("measures a week on, a month on and to the last price, from the price on the day it was seen", () => {
    const o = outcomeOf(move("buy"), points, at("2026-11-21"));
    expect(o.pct7).toBeCloseTo(10, 9);
    expect(o.pct30).toBeCloseTo(-10, 9);
    expect(o.pctNow).toBeCloseTo(-5, 9);
  });

  it("has no figure for a day that has not come, or that the history has nothing near", () => {
    // Seen on the 20th of November, read the next day: no week, no month, and the last price is the move's own day.
    const fresh = outcomeOf(move("buy", "2026-11-20", 95), points, at("2026-11-21"));
    expect(fresh).toMatchObject({ pct7: null, pct30: null, pctNow: null });
    // A week on from the 8th is the 15th: the nearest price is seven days away, too far to stand in.
    expect(outcomeOf(move("buy", "2026-10-08", 110), points, at("2026-11-21")).pct7).toBeNull();
  });

  it("counts a buy right when the price is higher after and a sale right when it is lower", () => {
    const outcomes = [outcomeOf(move("buy"), points, at("2026-11-21")), outcomeOf(move("sell"), points, at("2026-11-21")), outcomeOf(move("buy", "2026-10-31", 90), points, at("2026-11-21"))];
    const buys = recordOf(outcomes, "buy");
    // After a week: one buy measured, up. To today: -5% and +5.6%, one of two right.
    expect(buys.d7).toMatchObject({ n: 1, right: 1 });
    expect(buys.now).toMatchObject({ n: 2, right: 1 });
    expect(buys.now.median).toBeCloseTo((-5 + (95 / 90 - 1) * 100) / 2, 9);
    const sells = recordOf(outcomes, "sell");
    // The sale at 100: higher a week on (wrong), lower a month on (right).
    expect(sells.d7).toMatchObject({ n: 1, right: 0 });
    expect(sells.d30).toMatchObject({ n: 1, right: 1 });
    expect(recordOf([], "buy").d7).toEqual({ n: 0, right: 0, median: null });
  });
});
