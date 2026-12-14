import { describe, expect, it } from "vitest";
import { levelsFromOrders, mergeOrderHistory, parseHistoricalOrders, tradesFromFills, type HlFill, type HlOrder } from "../shared/hyperliquid";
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
});
