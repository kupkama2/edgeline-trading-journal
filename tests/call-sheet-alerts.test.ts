import { describe, expect, it } from "vitest";
import { crossingAlerts, feedAlerts, tradeCrossing } from "@shared/call-sheet-alerts";
import { runningPatch, withOwn } from "@shared/call-sheet-trades";
import type { CallCtx, CoachTrade } from "@shared/call-sheet-view";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const candle = (px: number) => ({ tf: 900, t: [NOW / 1000 - 900], o: [px], h: [px], l: [px], c: [px] });
const ctxOf = (trades: CoachTrade[], px: Record<string, number>, more: Partial<CallCtx> = {}): CallCtx =>
  ({
    calls: [],
    trades,
    candles: Object.fromEntries(Object.entries(px).map(([k, v]) => [k, candle(v)])),
    sources: { "c-one": { name: "One" }, "c-two": { name: "Two" } },
    hidden: new Set<string>(),
    tiers: {},
    untracked: { trades: new Set<string>(), coaches: new Set<string>() },
    now: NOW,
    ...more,
  }) as unknown as CallCtx;
const trade = (over: Partial<CoachTrade>): CoachTrade => ({ id: "t1", source: "c-one", instrument: "AAA", side: "long", status: "open", entry: 100, stop: 95, target: 110, ...over }) as CoachTrade;

describe("what the Call Sheet rings for", () => {
  it("sees a limit reached, a stop hit and a target hit, each way round", () => {
    expect(tradeCrossing(trade({ status: "planned" }), 100.5)).toBeNull();
    expect(tradeCrossing(trade({ status: "planned" }), 99.9)).toBe("fill");
    expect(tradeCrossing(trade({ status: "planned", entryImplied: true }), 99.9)).toBeNull();
    expect(tradeCrossing(trade({ status: "planned", side: "short" }), 100.1)).toBe("fill");
    expect(tradeCrossing(trade({}), 94)).toBe("stop");
    expect(tradeCrossing(trade({}), 111)).toBe("target");
    expect(tradeCrossing(trade({ side: "short", stop: 105, target: 90 }), 106)).toBe("stop");
    expect(tradeCrossing(trade({}), 101)).toBeNull();
    expect(tradeCrossing(trade({ status: "loss" }), 94)).toBeNull();
  });
  it("names the trade and the price, once per price, and leaves out the hidden and the lower tiers", () => {
    const trades = [trade({}), trade({ id: "t2", source: "c-two", instrument: "BBB" })];
    const all = crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }));
    expect(all.map((a) => a.key)).toEqual(["cross|t1|stop|95", "cross|t2|target|110"]);
    expect(all[0]).toMatchObject({ title: "One · AAA long · stop hit", body: "95", to: "traders/trade:t1" });
    expect(crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }, { tiers: { "c-two": "t1" } as CallCtx["tiers"] })).map((a) => a.key)).toEqual(["cross|t2|target|110"]);
    expect(crossingAlerts(ctxOf(trades, { AAA: 94, BBB: 111 }, { untracked: { trades: new Set(["t1"]), coaches: new Set<string>() } }))).toHaveLength(1);
  });
  it("tells of fresh feed lines only", () => {
    const feed = {
      items: [
        { at: new Date(NOW - 3600_000).toISOString(), kind: "trade_open", source: "c-one", instrument: "AAA", text: "long 100", tradeId: "t1" },
        { at: new Date(NOW - 3 * 86400_000).toISOString(), kind: "call", source: "c-one", instrument: "AAA", text: "old" },
      ],
    };
    const out = feedAlerts(feed, ctxOf([], {}), new Set());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ title: "One · AAA · Trade", body: "long 100", to: "traders/trade:t1" });
  });
});

describe("a closed trade the reader is still in", () => {
  const lost = trade({ status: "loss", r: -1, closedAt: "2026-03-09T10:00:00Z" });
  it("reads as open until a later close", () => {
    const kept = withOwn({ ...lost, ...runningPatch(lost, "2026-03-10T08:00:00Z") });
    expect(kept).toMatchObject({ status: "open", keptOpen: "loss" });
    expect(kept.r).toBeUndefined();
    // The coach reports a result after that: his word stands.
    expect(withOwn({ ...lost, closedAt: "2026-03-10T09:00:00Z", ...runningPatch(lost, "2026-03-10T08:00:00Z") }).status).toBe("loss");
    // Taken back.
    expect(withOwn({ ...kept, status: "loss", ...runningPatch(kept, null) }).status).toBe("loss");
  });
});

describe("levels on a chart", () => {
  it("sorts a level by kind and fades the far ones", async () => {
    const { levelFades, levelSort } = await import("@shared/call-sheet-desk");
    expect(levelSort({ price: 1, priceHigh: 2, label: "Box: pwVAL" })).toBe("box");
    expect(levelSort({ price: 1, label: "pwPOC 7,415" })).toBe("profile");
    expect(levelSort({ price: 1, label: "Yearly POC (daily chart)" })).toBe("big");
    expect(levelSort({ price: 1, label: "Key 7,372" })).toBe("other");
    const fades = levelFades([{ price: 110 }, { price: 101 }, { price: 95, priceHigh: 99 }, { price: 150 }, { price: 130 }, { price: 80 }], 100);
    // Nearest full, farthest faintest, a zone measured from its near edge.
    expect(fades).toEqual([0.68, 1, 0.84, 0.2, 0.36, 0.52]);
    // A handful all stay full.
    expect(levelFades([{ price: 110 }, { price: 150 }], 100)).toEqual([1, 1]);
    expect(levelFades([{ price: 5 }], 100)).toEqual([1]);
  });
});

describe("a feed line reported twice", () => {
  it("is one line, and stays dismissed", async () => {
    const { feedKey, isDismissed, newsItems } = await import("@shared/call-sheet-desk");
    const first = { at: new Date(NOW - 7200_000).toISOString(), kind: "trade_close", source: "c-one", instrument: "AAA", tradeId: "t1", text: "AAA long stopped" };
    const again = { ...first, at: new Date(NOW - 600_000).toISOString(), text: "One: AAA long closed with the stop-out" };
    expect(feedKey(again)).toBe(feedKey(first));
    const call = { at: first.at, kind: "call", source: "c-one", instrument: "AAA", text: "One 7 Dec 06:15 UTC: range low held" };
    const callAgain = { ...call, at: again.at, text: "One 7 Dec 06:15 UTC: AAA held the range low overnight" };
    expect(feedKey(callAgain)).toBe(feedKey(call));
    // A later post the same day is another line.
    expect(feedKey({ ...call, text: "One 7 Dec 09:40 UTC: lost the range low" })).not.toBe(feedKey(call));
    const ctx = ctxOf([], {});
    expect(newsItems({ items: [first, again, call, callAgain] }, ctx, NOW - 86400_000, new Set()).main).toHaveLength(2);
    expect(newsItems({ items: [again] }, ctx, NOW - 86400_000, new Set([feedKey(first)])).main).toHaveLength(0);
    // Dismissed under the key lines had before.
    expect(isDismissed(new Set([[first.at, first.kind, first.source, first.instrument, first.text.slice(0, 40)].join("|")]), first)).toBe(true);
  });
});

describe("a trade's posted mark", () => {
  it("sits at the post, else the open, else its day as a guess", async () => {
    const { postedMark } = await import("@shared/call-sheet-trades");
    const base = { id: "t1", source: "c-one", instrument: "AAA", status: "open", date: "2026-12-04" } as unknown as CoachTrade;
    expect(postedMark({ ...base, postedAt: "2026-12-04T15:38:00Z" } as CoachTrade)).toMatchObject({ time: Date.parse("2026-12-04T15:38:00Z") / 1000, text: "posted" });
    expect(postedMark({ ...base, openedAt: "2026-12-04T16:00:00Z" } as CoachTrade)).toMatchObject({ text: "posted" });
    expect(postedMark(base)).toMatchObject({ time: Date.parse("2026-12-04T12:00:00Z") / 1000, text: "posted?" });
    expect(postedMark({ ...base, date: undefined } as unknown as CoachTrade)).toBeNull();
  });
});

describe("waiting for a fill", () => {
  it("leaves out a limit whose entry was worked out, not posted", async () => {
    const { deskSignals } = await import("@shared/call-sheet-desk");
    const day = new Date(NOW).toISOString().slice(0, 10);
    const given = { id: "w1", source: "c-one", instrument: "AAA", side: "long", status: "planned", entry: 10, stop: 9, date: day } as unknown as CoachTrade;
    const guessed = { ...given, id: "w2", entryImplied: true } as unknown as CoachTrade;
    const noted = { ...given, id: "w3", note: "entry 10 inferred from the chart" } as unknown as CoachTrade;
    const s = deskSignals(ctxOf([given, guessed, noted], { AAA: 11 }));
    expect([...s.cards, ...s.thin].map((t) => t.id)).toEqual(["w1"]);
  });
});

describe("today's log", () => {
  it("keeps dismissed and seen lines, newest first, one line per thing, since the start of the day", async () => {
    const { feedKey, newsItems, todayLog } = await import("@shared/call-sheet-desk");
    const call = { at: new Date(NOW - 3600_000).toISOString(), kind: "call", source: "c-one", instrument: "AAA", text: "One 06:15 UTC: range low held" };
    const again = { ...call, at: new Date(NOW - 600_000).toISOString() };
    const trade = { at: new Date(NOW - 1800_000).toISOString(), kind: "trade_open", source: "c-one", instrument: "BBB", tradeId: "t9", text: "BBB long" };
    const old = { at: new Date(NOW - 2 * 86400_000).toISOString(), kind: "call", source: "c-one", instrument: "CCC", text: "old" };
    const feed = { items: [call, again, trade, old] };
    const ctx = ctxOf([], {});
    const dismissed = new Set([feedKey(call)]);
    // Gone from the New card, still in the log.
    expect(newsItems(feed, ctx, NOW - 86400_000, dismissed).main.map((i) => i.instrument)).toEqual(["BBB"]);
    expect(todayLog(feed, ctx, NOW - 86400_000).map((i) => i.instrument)).toEqual(["AAA", "BBB"]);
  });
});

describe("a price the coach did not give", () => {
  it("is known by its flag or by its note, and a symbol by its market", async () => {
    const { isInferred } = await import("@shared/call-sheet-trades");
    const { marketOf } = await import("@shared/call-sheet-live");
    expect(isInferred(trade({ stopImplied: true }), "stop")).toBe(true);
    expect(isInferred(trade({ note: "Stop number inferred: just above the 50,168.6 level on his chart" }), "stop")).toBe(true);
    expect(isInferred(trade({ note: "entry 45,000 is approximate" }), "entry")).toBe(true);
    expect(isInferred(trade({ note: "Stop 95 and target 110 as posted." }), "stop")).toBe(false);
    expect(isInferred(trade({ note: "Stop number inferred." }), "target")).toBe(false);
    // Not across another level or a comma; through a price with a decimal point.
    expect(isInferred(trade({ note: "Entry 100, stop inferred from the swing low" }), "entry")).toBe(false);
    expect(isInferred(trade({ note: "Stop 95 and target inferred" }), "stop")).toBe(false);
    expect(isInferred(trade({ note: "Stop 1.0835 inferred off the chart" }), "stop")).toBe(true);
    expect(isInferred(trade({ note: "entry approximately 45,000.5" }), "entry")).toBe(true);
    expect(["BTC", "ES", "NVDA", "EURUSD", "XAU", "VVV"].map((k) => marketOf(k))).toEqual(["crypto", "index", "stock", "fx", "commodity", "crypto"]);
  });
});

describe("the price now on a candle", () => {
  it("keeps what earlier ticks showed, opens a bar at the last price, and never skips a bar", async () => {
    const { withLivePrice } = await import("@shared/call-sheet-live");
    const doc = { instrument: "AAA", tf: 900, t: [0, 900], o: [10, 11], h: [12, 13], l: [9, 10], c: [11, 12], updatedAt: 1800, fetchedAt: 1800 };
    const a = withLivePrice(doc, 15, 1000);
    expect(a.h[1]).toBe(15);
    // A dip on the next tick keeps the high already seen.
    const b = withLivePrice(doc, 11.5, 1100, a);
    expect([b.h[1], b.c[1]]).toEqual([15, 11.5]);
    // The next bar opens at the last price seen, not the server's close.
    const c = withLivePrice(doc, 11.8, 1900, b);
    expect([c.t.length, c.o[2], c.h[2], c.l[2]]).toEqual([3, 11.5, 11.8, 11.5]);
    // A document two bars behind is left alone.
    expect(withLivePrice(doc, 20, 2800)).toBe(doc);
  });
});

describe("a limit not yet filled", () => {
  it("has no best or worst until price reaches its entry", async () => {
    const { tradeExcursion } = await import("@shared/call-sheet-trades");
    const t0 = NOW / 1000 - 3 * 900;
    const cd = { instrument: "AAA", tf: 900, t: [t0, t0 + 900, t0 + 1800], o: [95, 96, 98], h: [96, 97, 101], l: [94, 95, 97], c: [96, 97, 100], updatedAt: 0, fetchedAt: 0 };
    const planned = trade({ status: "planned", side: "short", entry: 105, stop: 108, target: 90, openedAt: new Date(t0 * 1000).toISOString() });
    expect(tradeExcursion(planned, { AAA: cd } as never, NOW)).toBeNull();
    // Once a bar trades through the entry, it is measured from there.
    const touched = { ...planned, entry: 100 };
    const ex = tradeExcursion(touched, { AAA: cd } as never, NOW);
    expect(ex).toMatchObject({ adv: 1, fav: 3 });
  });
});

describe("a new trade", () => {
  it("is told once whether it came with a feed line or not, and only while fresh", async () => {
    const { openedAlerts, feedAlerts } = await import("@shared/call-sheet-alerts");
    const fresh = trade({ openedAt: new Date(NOW - 600_000).toISOString() });
    const old = trade({ id: "t9", openedAt: new Date(NOW - 2 * 86400_000).toISOString() });
    const out = openedAlerts(ctxOf([fresh, old], {}));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ title: "One · AAA long · new trade", body: "Entry 100 · stop 95 · target 110", to: "traders/trade:t1" });
    const line = feedAlerts({ items: [{ at: fresh.openedAt as string, kind: "trade_open", source: "c-one", instrument: "AAA", tradeId: "t1", text: "long" }] }, ctxOf([], {}), new Set());
    expect(line[0].key).toBe(out[0].key);
  });
});

describe("a followed position's share of the portfolio", () => {
  it("is known before the moves and after them", async () => {
    const { positionMoves } = await import("@shared/position-moves");
    const [p] = positionMoves([
      { date: "2026-12-01", totalUsd: 100_000, opened: [], closed: [], resized: [{ key: "x", name: "X", symbol: "X", from: 10, to: 20, valueUsd: 200 }] },
      { date: "2026-12-02", totalUsd: 100_000, opened: [], closed: [], resized: [{ key: "x", name: "X", symbol: "X", from: 20, to: 30, valueUsd: 300 }] },
    ]);
    // Tripled in amount, from 0.1% of the portfolio to 0.3%.
    expect(p.weightFrom).toBeCloseTo(0.1, 5);
    expect(p.weightTo).toBeCloseTo(0.3, 5);
  });
});

describe("which side of a level a coach leans to", () => {
  it("reads it from the label and the idea", async () => {
    const { levelLean } = await import("@shared/call-sheet-desk");
    expect(levelLean({ price: 48300, label: "Above = recovery to 49,950" })).toBe("bull-above");
    expect(levelLean({ price: 45800, label: "Anchored VWAP", idea: "lose it and the HTF bearish bias kicks in, new low" })).toBe("bear-below");
    expect(levelLean({ price: 49950, label: "Short area just below 50K" })).toBeNull();
    expect(levelLean({ price: 48750, label: "pdHigh" })).toBeNull();
  });
});
