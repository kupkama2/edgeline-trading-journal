import { describe, expect, it } from "vitest";
import { levelsFromOrders, mergeOrderHistory, parseHistoricalOrders, staleStopsOf, tradesFromFills, type HlFill, type HlOrder } from "../shared/hyperliquid";
import { exitReasonOf, extraTargetsOf, formatOrderStory, orderStory, parseOrderStory, stepText, stopMovesOf } from "../shared/order-story";
import { asInsert, closingPatch } from "../server/venue-sync";

/*
 * Made-up wallet history on a made-up market, "TST": a long opened at 100,
 * stop at 95, moved to 98 then to 101, half taken at a resting take-profit
 * of 110, the rest stopped out at 101.
 */
const T0 = 1_800_000_000_000;
const min = 60_000;

const fill = (p: Partial<HlFill> & { px: number; sz: number; side: "B" | "A"; time: number; startPosition: number; tid: number; oid: number }): HlFill => ({
  coin: "TST",
  dir: "",
  closedPnl: 0,
  fee: 0.01,
  maker: null,
  ...p,
});

const fills: HlFill[] = [
  fill({ px: 100, sz: 2, side: "B", time: T0, startPosition: 0, tid: 1, oid: 10 }),
  fill({ px: 110, sz: 1, side: "A", time: T0 + 60 * min, startPosition: 2, tid: 2, oid: 30 }),
  fill({ px: 101, sz: 1, side: "A", time: T0 + 90 * min, startPosition: 1, tid: 3, oid: 23 }),
];

/** The venue's rows, as `historicalOrders` lists them: one per status an order reached. */
const raw = [
  // A stop left over from an earlier position, cancelled before this one opened: not this trade's.
  { order: { coin: "TST", side: "A", oid: 5, timestamp: T0 - 50 * min, isTrigger: true, triggerPx: "90", orderType: "Stop Market", reduceOnly: true, limitPx: "89", origSz: "1" }, status: "canceled", statusTimestamp: T0 - 40 * min },
  { order: { coin: "TST", side: "B", oid: 10, timestamp: T0, isTrigger: false, triggerPx: "0.0", orderType: "Limit", reduceOnly: false, limitPx: "100", origSz: "2" }, status: "filled", statusTimestamp: T0 },
  // The first stop, then two moves: each a new order, the old one cancelled.
  { order: { coin: "TST", side: "A", oid: 21, timestamp: T0 + 1 * min, isTrigger: true, triggerPx: "95", orderType: "Stop Market", reduceOnly: true, limitPx: "94", origSz: "2" }, status: "canceled", statusTimestamp: T0 + 20 * min },
  { order: { coin: "TST", side: "A", oid: 22, timestamp: T0 + 20 * min, isTrigger: true, triggerPx: "98", orderType: "Stop Market", reduceOnly: true, limitPx: "97", origSz: "2" }, status: "canceled", statusTimestamp: T0 + 70 * min },
  // The last stop, listed three times; once fired its row has no trigger price.
  { order: { coin: "TST", side: "A", oid: 23, timestamp: T0 + 70 * min, isTrigger: true, triggerPx: "101", orderType: "Stop Market", reduceOnly: true, limitPx: "100", origSz: "1" }, status: "open", statusTimestamp: T0 + 70 * min },
  { order: { coin: "TST", side: "A", oid: 23, timestamp: T0 + 70 * min, isTrigger: true, triggerPx: "101", orderType: "Stop Market", reduceOnly: true, limitPx: "100", origSz: "1" }, status: "triggered", statusTimestamp: T0 + 90 * min },
  { order: { coin: "TST", side: "A", oid: 23, timestamp: T0 + 90 * min, isTrigger: false, triggerPx: "0.0", orderType: "Stop Market", reduceOnly: true, limitPx: "100", origSz: "1" }, status: "filled", statusTimestamp: T0 + 90 * min },
  // Two resting take-profits: the first fills half, the second is cancelled by the venue when the position is gone.
  { order: { coin: "TST", side: "A", oid: 30, timestamp: T0 + 2 * min, isTrigger: false, triggerPx: "0.0", orderType: "Limit", reduceOnly: true, limitPx: "110", origSz: "1" }, status: "filled", statusTimestamp: T0 + 60 * min },
  { order: { coin: "TST", side: "A", oid: 31, timestamp: T0 + 2 * min, isTrigger: false, triggerPx: "0.0", orderType: "Limit", reduceOnly: true, limitPx: "120", origSz: "1" }, status: "reduceOnlyCanceled", statusTimestamp: T0 + 90 * min },
];

const orders = mergeOrderHistory(parseHistoricalOrders(raw));
const trade = tradesFromFills(fills, "hl").trades[0];

describe("the order history, one record per order", () => {
  it("keeps a fired stop's trigger price and its final status", () => {
    const stop = orders.find((o) => o.oid === 23)!;
    expect(stop.isTrigger).toBe(true);
    expect(stop.triggerPx).toBe(101);
    expect(stop.status).toBe("filled");
    expect(stop.timestamp).toBe(T0 + 70 * min);
    expect(orders.filter((o) => o.oid === 23)).toHaveLength(1);
  });

  it("reads a trigger price of 0 as none", () => {
    expect(parseHistoricalOrders([raw[6]])[0].triggerPx).toBeNull();
  });

  it("still finds the stop and target the trade was placed with", () => {
    expect(levelsFromOrders(trade, orders).initialStop).toBe(95);
  });

  it("does not take a stop cancelled before the entry as the trade's", () => {
    // Placed 50 minutes before the entry and gone 40 minutes before it: an earlier position's.
    expect(levelsFromOrders(trade, orders.filter((o) => o.oid !== 21)).initialStop).toBe(98);
  });

  it("would have lost the stop keeping whichever row came first", () => {
    // The old way: first row per oid. With the filled row first, the stop at 101 has no price.
    const firstWins = new Map<number, HlOrder>();
    const asListed = [...parseHistoricalOrders([raw[6]]), ...parseHistoricalOrders([raw[4]])];
    for (const o of asListed) if (!firstWins.has(o.oid)) firstWins.set(o.oid, o);
    expect(firstWins.get(23)!.triggerPx).toBeNull();
    expect(mergeOrderHistory(asListed)[0].triggerPx).toBe(101);
  });
});

describe("how the trade was managed", () => {
  const story = orderStory(trade, orders);

  it("lists the stop placed and moved, the take-profits, and what filled", () => {
    expect(story.steps.map(stepText)).toEqual(["SL 95", "TP 110", "TP 120", "SL → 98", "TP 110 filled 1", "SL → 101", "SL 101 filled 1"]);
  });

  it("leaves out a stop from an earlier position and the venue's own clean-up", () => {
    expect(story.steps.some((s) => s.px === 90)).toBe(false);
    expect(story.steps.some((s) => s.what === "cancelled")).toBe(false);
  });

  it("names the order that closed it and counts the partials", () => {
    expect(story.closedBy).toEqual({ how: "stop", px: 101, at: T0 + 90 * min });
    expect(story.partials).toBe(1);
  });

  it("gives the journal its stop moves, extra targets and exit reason", () => {
    expect(stopMovesOf(story)).toEqual([
      { at: new Date(T0 + 20 * min).toISOString(), price: 98 },
      { at: new Date(T0 + 70 * min).toISOString(), price: 101 },
    ]);
    expect(extraTargetsOf(story, 100, 110)).toEqual([120]);
    expect(exitReasonOf(story, 100, 95)).toBe("trailed");
  });

  it("calls a stop at the entry breakeven, and at the first stop a stop", () => {
    const at = (px: number) => ({ ...story, steps: [...story.steps, { at: T0 + 80 * min, kind: "stop" as const, what: "moved" as const, px, size: 1 }] });
    expect(exitReasonOf(at(100), 100, 95)).toBe("breakeven");
    expect(exitReasonOf(at(95), 100, 95)).toBe("stop");
  });

  it("tells a market close and a liquidation apart", () => {
    const closeWith = (o: Partial<HlOrder>) =>
      orderStory(trade, [...orders.filter((x) => x.oid !== 23), { coin: "TST", oid: 23, side: "A", isTrigger: false, triggerPx: null, orderType: "Market", reduceOnly: true, isPositionTpsl: false, timestamp: T0 + 90 * min, status: "filled", ...o }]);
    expect(closeWith({}).closedBy?.how).toBe("market");
    expect(closeWith({ tif: "LiquidationMarket" }).closedBy?.how).toBe("liquidation");
    expect(exitReasonOf(closeWith({}), 100, 95)).toBeNull();
  });

  it("lists a take-profit pulled by hand while the trade was on", () => {
    const pulled = orders.map((o) => (o.oid === 31 ? { ...o, status: "canceled", statusTimestamp: T0 + 30 * min } : o));
    expect(orderStory(trade, pulled).steps.map(stepText)).toContain("TP 120 pulled");
  });

  it("is stored and read back, and anything malformed reads as none", () => {
    expect(parseOrderStory(formatOrderStory(story))).toEqual(story);
    expect(parseOrderStory("{nope")).toBeNull();
    expect(parseOrderStory(JSON.stringify({ steps: "x" }))).toBeNull();
    expect(formatOrderStory({ steps: [], closedBy: null, partials: 0 })).toBeNull();
  });
});

describe("the sync writes it", () => {
  const story = orderStory(trade, orders);
  const levels = { ...levelsFromOrders(trade, orders), story };

  it("onto a new trade: the story, the stop moves, the extra targets, the exit reason", () => {
    const row = asInsert(trade, "Hyperliquid", levels) as any;
    expect(row.initialStop).toBe(95);
    expect(JSON.parse(row.stopMoves)).toHaveLength(2);
    expect(row.exitReason).toBe("trailed");
    expect(parseOrderStory(row.orderStory)?.closedBy?.how).toBe("stop");
    expect(row.extraTargets).not.toBeNull();
  });

  it("onto a trade found again: the story always, the rest only where nobody wrote any", () => {
    const existing = { ...(asInsert(trade, "Hyperliquid", { initialStop: 95, initialTarget: null }) as any), id: 1, stopMoves: '[{"at":"2027-01-01T00:00:00.000Z","price":99}]', exitReason: "discretion", fills: [] };
    const patch = closingPatch(existing, trade, levels) as any;
    expect(patch.orderStory).toBeTruthy();
    expect(patch.stopMoves).toBeUndefined();
    expect(patch.exitReason).toBeUndefined();
    // Written once, the same story is not written again.
    expect(closingPatch({ ...existing, ...patch }, trade, levels)).toBeNull();
  });

  it("replaces a default 1R target with the take-profit the orders show, and counts the extras again", () => {
    const fresh = asInsert(trade, "Hyperliquid", levels) as any;
    const existing = { ...fresh, id: 1, fills: [], initialTarget: 105, targetSource: "default", extraTargets: JSON.stringify([110, 120]) };
    const patch = closingPatch(existing, trade, levels) as any;
    expect(patch.initialTarget).toBe(110);
    expect(patch.extraTargets).toBe(fresh.extraTargets);
    expect(JSON.parse(patch.extraTargets)).not.toContain(110);
  });

  it("puts right a stop it once took from an earlier position's order, and only that", () => {
    const withStale = { ...levels, staleStops: staleStopsOf(trade, orders) };
    expect(withStale.staleStops).toEqual([90]);
    const row = { ...(asInsert(trade, "Hyperliquid", levels) as any), id: 1, fills: [], initialStop: 90 };
    expect((closingPatch(row, trade, withStale) as any).initialStop).toBe(95);
    // Claimed from a hand-logged trade, or a price nobody's stale order had: theirs.
    expect((closingPatch({ ...row, claimedAt: "2027-01-01T00:00:00.000Z" }, trade, withStale) ?? ({} as any)).initialStop).toBeUndefined();
    expect((closingPatch({ ...row, initialStop: 93 }, trade, withStale) ?? ({} as any)).initialStop).toBeUndefined();
  });

  it("leaves a target the trader typed alone", () => {
    const existing = { ...(asInsert(trade, "Hyperliquid", levels) as any), id: 1, fills: [], initialTarget: 115, targetSource: null };
    const patch = (closingPatch(existing, trade, levels) ?? {}) as any;
    expect(patch.initialTarget).toBeUndefined();
  });
});

describe("a take-profit placed late", () => {
  /* Made-up: a long on "TST" at 100 with a stop at 95 at once, and a reduce-only limit at 120 rested three hours in. */
  const E0 = 1_950_000_000_000;
  const lateFills: HlFill[] = [
    { coin: "TST", px: 100, sz: 1, side: "B", time: E0, startPosition: 0, dir: "", closedPnl: 0, fee: 0, tid: 900, oid: 900, maker: true },
    { coin: "TST", px: 120, sz: 1, side: "A", time: E0 + 4 * 60 * min, startPosition: 1, dir: "", closedPnl: 0, fee: 0, tid: 901, oid: 902, maker: true },
  ];
  const base = { coin: "TST", isPositionTpsl: false, origSz: 1, triggerPx: null } as const;
  const lateOrders: HlOrder[] = [
    { ...base, oid: 900, side: "B", isTrigger: false, limitPx: 100, orderType: "Limit", reduceOnly: false, timestamp: E0, status: "filled", statusTimestamp: E0 },
    { ...base, oid: 901, side: "A", isTrigger: true, triggerPx: 95, limitPx: 94, orderType: "Stop Market", reduceOnly: true, timestamp: E0 + min, status: "canceled", statusTimestamp: E0 + 4 * 60 * min },
    { ...base, oid: 902, side: "A", isTrigger: false, limitPx: 120, orderType: "Limit", reduceOnly: true, timestamp: E0 + 3 * 60 * min, status: "filled", statusTimestamp: E0 + 4 * 60 * min },
  ];
  const lt = tradesFromFills(lateFills, "hl").trades[0];

  it("is not the plan's target, and is marked in the story", () => {
    expect(levelsFromOrders(lt, lateOrders)).toEqual({ initialStop: 95, initialTarget: null });
    expect(orderStory(lt, lateOrders).steps.map(stepText)).toContain("TP 120 +3h");
  });

  it("is the plan's target when rested soon after the entry", () => {
    const soon = lateOrders.map((o) => (o.oid === 902 ? { ...o, timestamp: E0 + 10 * min } : o));
    expect(levelsFromOrders(lt, soon).initialTarget).toBe(120);
  });
});

describe("the edge cases of a stop and a target", () => {
  const base = { coin: "TST", side: "A" as const, isPositionTpsl: false, reduceOnly: true };

  it("takes a resting reduce-only limit as the target the trade was placed with", () => {
    // The fixture's only take-profits are limits: the first placed, 110, is the plan's.
    expect(levelsFromOrders(trade, orders).initialTarget).toBe(110);
    expect(asInsert(trade, "Hyperliquid", { ...levelsFromOrders(trade, orders), story: orderStory(trade, orders) }).extraTargets).toBe("[120]");
  });

  it("does not take a limit that filled at once for a target: that was a way out", () => {
    const quick: HlOrder = { ...base, oid: 23, isTrigger: false, triggerPx: null, limitPx: 101, orderType: "Limit", timestamp: T0 + 90 * min - 20_000, status: "filled", statusTimestamp: T0 + 90 * min };
    const story = orderStory(trade, [...orders.filter((o) => o.oid !== 23), quick]);
    expect(story.closedBy?.how).toBe("limit");
    expect(exitReasonOf(story, 100, 95)).toBeNull();
    // And a profit-side limit that was never reduce-only is not one either.
    const plain: HlOrder = { ...quick, oid: 99, reduceOnly: false, timestamp: T0 + 5 * min, status: "canceled", statusTimestamp: T0 + 30 * min, limitPx: 130 };
    expect(orderStory(trade, [...orders, plain]).steps.some((s) => s.px === 130)).toBe(false);
  });

  it("keeps a stop modified in place: placed at one price, moved to another under the same order", () => {
    // As the venue lists a modified stop: open at the price it was placed at, cancelled at the price it was moved to.
    const rows = [
      { order: { coin: "TST", side: "A", oid: 70, timestamp: T0 + min, isTrigger: true, triggerPx: "94", orderType: "Stop Market", reduceOnly: true, limitPx: "93", origSz: "2" }, status: "open", statusTimestamp: T0 + min },
      { order: { coin: "TST", side: "A", oid: 70, timestamp: T0 + min, isTrigger: true, triggerPx: "97", orderType: "Stop Market", reduceOnly: true, limitPx: "96", origSz: "2" }, status: "reduceOnlyCanceled", statusTimestamp: T0 + 90 * min },
    ];
    const merged = mergeOrderHistory(parseHistoricalOrders(rows));
    expect(merged).toHaveLength(1);
    expect(merged[0].triggerPx).toBe(94);
    expect(merged[0].moves).toEqual([{ px: 97, by: T0 + 90 * min }]);
    expect(levelsFromOrders(trade, merged).initialStop).toBe(94);
    const story = orderStory(trade, merged);
    expect(story.steps.map(stepText)).toEqual(["SL 94", "SL → 97"]);
    expect(story.steps[1].by).toBe(true);
    // Rounding of the slippage bound alone is not a move.
    const rounding = mergeOrderHistory(parseHistoricalOrders([rows[0], { ...rows[1], order: { ...rows[1].order, triggerPx: "94", limitPx: "92.9" } }]));
    expect(rounding[0].moves).toBeUndefined();
  });

  it("keeps a stop placed late as the 1R, and marks it", () => {
    const late: HlOrder = { ...base, oid: 80, isTrigger: true, triggerPx: 96, limitPx: 95, orderType: "Stop Market", timestamp: T0 + 40 * min, status: "canceled", statusTimestamp: T0 + 89 * min };
    const noEarlyStop = orders.filter((o) => o.oid !== 21 && o.oid !== 22 && o.oid !== 23);
    expect(levelsFromOrders(trade, [...noEarlyStop, late]).initialStop).toBe(96);
    const story = orderStory(trade, [...noEarlyStop, late]);
    expect(stepText(story.steps.find((s) => s.kind === "stop")!)).toBe("SL 96 +40m");
    // Within five minutes of the entry it is the plan, unmarked.
    expect(orderStory(trade, orders).steps[0].late).toBeUndefined();
  });

  it("never takes a stop already past the entry as the risk, but lists it as a move", () => {
    const trailOnly = orders.filter((o) => o.oid !== 21 && o.oid !== 22);
    expect(levelsFromOrders(trade, trailOnly).initialStop).toBeNull();
    expect(orderStory(trade, trailOnly).steps.some((s) => s.kind === "stop" && s.px === 101)).toBe(true);
  });
});

describe("the entry ladder", () => {
  /*
   * A made-up long on "LAD": three buy limits at 100, 98 and 96, placed together. Two fill, the third is pulled
   * after the bounce; a stop at 94; out at 104. Around it, a buy limit from an earlier idea, gone before this
   * ladder was placed, and one for the next trade, placed after this one ended.
   */
  const L0 = 1_900_000_000_000;
  const f = (i: number, side: "B" | "A", px: number, sz: number, start: number, oid: number, time: number): HlFill => ({ coin: "LAD", px, sz, side, time, startPosition: start, dir: "", closedPnl: 0, fee: 0, tid: 500 + i, oid, maker: true });
  const ladFills = [f(0, "B", 100, 1, 0, 1, L0 + 10 * min), f(1, "B", 98, 0.5, 1, 2, L0 + 20 * min), f(2, "B", 98, 0.5, 1.5, 2, L0 + 21 * min), f(3, "A", 104, 2, 2, 9, L0 + 60 * min)];
  const o = (oid: number, px: number, ts: number, status: string, statusTs: number, extra: Partial<HlOrder> = {}): HlOrder => ({ coin: "LAD", oid, side: "B", isTrigger: false, triggerPx: null, limitPx: px, origSz: 1, orderType: "Limit", reduceOnly: false, isPositionTpsl: false, timestamp: ts, status, statusTimestamp: statusTs, ...extra });
  const ladOrders: HlOrder[] = [
    o(50, 90, L0 - 60 * min, "canceled", L0 - 30 * min),
    o(1, 100, L0, "filled", L0 + 10 * min),
    o(2, 98, L0, "filled", L0 + 21 * min),
    o(3, 96, L0, "canceled", L0 + 40 * min),
    { ...o(7, 94, L0 + 11 * min, "canceled", L0 + 60 * min), side: "A", isTrigger: true, triggerPx: 94, orderType: "Stop Market", reduceOnly: true },
    { ...o(9, 104, L0 + 30 * min, "filled", L0 + 60 * min), side: "A", reduceOnly: true, origSz: 2 },
    o(60, 99, L0 + 70 * min, "open", L0 + 70 * min),
  ];
  const lad = tradesFromFills(ladFills, "hl").trades[0];

  it("lists each rung: placed, filled with what it got, or pulled", () => {
    const story = orderStory(lad, ladOrders);
    expect(story.steps.filter((s) => s.kind === "entry").map(stepText)).toEqual(["In 100", "In 98", "In 96", "In 100 filled 1", "In 98 filled 1", "In 96 pulled"]);
    expect(story.ladder).toEqual({ rungs: 3, filled: 2, planned: 3, got: 2 });
  });

  it("leaves out orders from an earlier idea and from the next trade", () => {
    const pxs = orderStory(lad, ladOrders).steps.filter((s) => s.kind === "entry").map((s) => s.px);
    expect(pxs).not.toContain(90);
    expect(pxs).not.toContain(99);
  });

  it("leaves out a buy placed during this trade that filled into the next one", () => {
    // Rested at 99 while this trade was on, filled after it ended: it opened the next trade.
    const next = o(61, 97, L0 + 50 * min, "filled", L0 + 80 * min);
    const story = orderStory(lad, [...ladOrders, next]);
    expect(story.steps.some((s) => s.kind === "entry" && s.px === 97)).toBe(false);
    expect(story.ladder).toEqual({ rungs: 3, filled: 2, planned: 3, got: 2 });
  });

  it("keeps the stop and the target apart from the ladder", () => {
    const story = orderStory(lad, ladOrders);
    expect(story.steps.filter((s) => s.kind !== "entry").map(stepText)).toEqual(["SL 94", "TP 104", "TP 104 filled 2"]);
    expect(levelsFromOrders(lad, ladOrders)).toEqual({ initialStop: 94, initialTarget: 104 });
    // R is measured from the average of what filled: 99, a stop at 94, 5 a unit.
    expect(lad.entryPrice).toBe(99);
  });

  it("tells nothing for a single entry: the chart already shows it", () => {
    const one = tradesFromFills([ladFills[0], { ...ladFills[3], sz: 1, startPosition: 1 }], "hl").trades[0];
    const story = orderStory(one, ladOrders.filter((x) => x.oid !== 2 && x.oid !== 3));
    expect(story.ladder).toBeUndefined();
    expect(story.steps.some((s) => s.kind === "entry")).toBe(false);
  });

  it("gives a market order no placed line, and the price it got rather than its slippage bound", () => {
    const market = o(1, 105, L0 + 10 * min, "filled", L0 + 10 * min, { orderType: "Market", tif: "FrontendMarket" });
    const story = orderStory(lad, [...ladOrders.filter((x) => x.oid !== 1), market]);
    const entries = story.steps.filter((s) => s.kind === "entry").map(stepText);
    expect(entries).toContain("In 100 filled 1");
    expect(entries).not.toContain("In 105");
  });

  it("is stored and read back", () => {
    const story = orderStory(lad, ladOrders);
    expect(parseOrderStory(formatOrderStory(story))).toEqual(story);
  });
});
