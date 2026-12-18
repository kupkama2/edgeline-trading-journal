import { describe, expect, it } from "vitest";
import {
  PAPER_MAX_LEVERAGE,
  PAPER_START,
  amend,
  cancelOrder,
  closePosition,
  newPaperAccount,
  openR,
  paperEquity,
  placeOrder,
  readPaperAccount,
  stepPaper,
  stepTf,
  tickPaper,
  unreadSince,
  type PaperAccount,
  type PaperBar,
  type PaperResult,
  type PaperTicket,
} from "../shared/paper";

// A made-up market and made-up prices.
const T0 = Date.parse("2026-03-02T10:00:00Z");
const MIN = 60_000;
const at = (min: number) => T0 + min * MIN;
const bar = (min: number, o: number, h: number, l: number, c: number): PaperBar => ({ t: at(min), o, h, l, c });
const bars = (...b: PaperBar[]) => ({ ABC: { barMs: MIN, bars: b } });
const ticket = (x: Partial<PaperTicket> = {}): PaperTicket => ({ symbol: "ABC", side: "long", type: "market", stop: 95, target: 115, size: { risk: 100 }, ...x });
const ok = (r: PaperResult): PaperAccount => {
  if (!r.ok) throw new Error(r.error);
  return r.account;
};
const err = (r: PaperResult): string => (r.ok ? "" : r.error);
const place = (t: Partial<PaperTicket> = {}, mark = 100, a = newPaperAccount(), now = at(0)) => placeOrder(a, ticket(t), { ABC: mark }, now);

describe("paper: placing", () => {
  it("starts with ten thousand and nothing on", () => {
    const a = newPaperAccount();
    expect(a.start).toBe(PAPER_START);
    expect(paperEquity(a)).toBe(10_000);
  });
  it("sizes a market order from the risk and the stop, long and short", () => {
    const long = ok(place()).positions[0];
    expect(long).toMatchObject({ side: "long", entry: 100, qty: 20, stop: 95, stop0: 95, target: 115 });
    const short = ok(place({ side: "short", stop: 104, target: 90 })).positions[0];
    expect(short).toMatchObject({ side: "short", entry: 100, qty: 25 });
  });
  it("sizes from a notional, with or without a stop", () => {
    expect(ok(place({ size: { notional: 500 }, stop: null, target: null })).positions[0]).toMatchObject({ qty: 5, stop: null, stop0: null });
  });
  it("rests a limit away from the market and fills one already through it at the market", () => {
    const resting = ok(place({ type: "limit", price: 98 }));
    expect(resting.positions).toHaveLength(0);
    expect(resting.orders[0]).toMatchObject({ price: 98, stop: 95, size: { risk: 100 } });
    // A buy limit above the market never fills worse than the market.
    const through = ok(place({ type: "limit", price: 102 }));
    expect(through.orders).toHaveLength(0);
    expect(through.positions[0]).toMatchObject({ entry: 100, qty: 20 });
  });
  it("refuses a stop or a target on the wrong side", () => {
    expect(err(place({ stop: 101 }))).toMatch(/Stop/);
    expect(err(place({ side: "short", stop: 95, target: 90 }))).toMatch(/Stop/);
    expect(err(place({ target: 99 }))).toMatch(/Target/);
    // A limit's are held against the limit, not the market.
    expect(err(place({ type: "limit", price: 96, stop: 97 }))).toMatch(/Stop/);
  });
  it("refuses numbers that are not numbers, and no size", () => {
    expect(err(place({ stop: NaN }))).toBeTruthy();
    expect(err(place({ target: Infinity }))).toBeTruthy();
    expect(err(place({ type: "limit", price: NaN }))).toBeTruthy();
    expect(err(place({ type: "limit", price: null }))).toBeTruthy();
    expect(err(place({ size: { risk: 0 } }))).toBeTruthy();
    expect(err(place({ size: { risk: -5 } }))).toBeTruthy();
    expect(err(place({ size: { notional: NaN } }))).toBeTruthy();
    expect(err(place({ size: { risk: 100 }, stop: null }))).toMatch(/stop/);
    expect(err(place({}, NaN))).toMatch(/price/i);
    expect(err(placeOrder(newPaperAccount(), ticket({ symbol: "XYZ" }), { ABC: 100 }, at(0)))).toMatch(/price/i);
  });
  it("caps what is on at a multiple of the account", () => {
    const cap = PAPER_MAX_LEVERAGE * PAPER_START;
    expect(err(place({ size: { notional: cap + 1 }, stop: null, target: null }))).toMatch(/large/);
    // A tight stop makes a small risk a huge position.
    expect(err(place({ stop: 99.99 }))).toMatch(/large/);
    // What is already on, and what rests, counts.
    const a = ok(place({ size: { notional: cap - 1000 }, stop: null, target: null }));
    expect(err(place({ size: { notional: 2000 }, stop: null, target: null }, 100, a))).toMatch(/large/);
    expect(place({ size: { notional: 500 }, stop: null, target: null }, 100, a).ok).toBe(true);
    expect(err(place({ size: { risk: 20_000 }, stop: 50 }))).toMatch(/account/);
  });
});

describe("paper: bars", () => {
  it("fills a resting limit when price trades there, and not from the bar it was placed in", () => {
    const a = ok(place({ type: "limit", price: 98 }, 100, newPaperAccount(), at(0.5)));
    // The bar that opened before the order did, though it traded through the limit.
    const early = stepPaper(a, bars(bar(0, 100, 101, 97, 100)), at(5));
    expect(early.positions).toHaveLength(0);
    const filled = stepPaper(a, bars(bar(0, 100, 101, 97, 100), bar(1, 100, 100.5, 99, 99.5), bar(2, 99.5, 99.6, 97.5, 98.5)), at(5));
    expect(filled.orders).toHaveLength(0);
    expect(filled.positions[0]).toMatchObject({ entry: 98, qty: 100 / 3, openedAt: at(2), checkedTo: at(3) });
  });
  it("fills a limit price has gapped through where the bar opened, sized to the same risk", () => {
    const a = ok(place({ type: "limit", price: 98 }));
    const p = stepPaper(a, bars(bar(1, 97, 97.5, 96.5, 97)), at(5)).positions[0];
    expect(p.entry).toBe(97);
    expect(p.qty * (97 - 95)).toBeCloseTo(100);
  });
  it("drops a limit met with price already beyond its stop", () => {
    const a = ok(place({ type: "limit", price: 98 }));
    const after = stepPaper(a, bars(bar(1, 94, 94.5, 93, 94)), at(5));
    expect(after.orders).toHaveLength(0);
    expect(after.positions).toHaveLength(0);
    expect(after.realised).toBe(0);
  });
  it("never reads the fill bar for an exit", () => {
    const a = ok(place({ type: "limit", price: 98 }));
    // One bar through the limit and the stop: in, and still in.
    const one = stepPaper(a, bars(bar(1, 99, 99.5, 94, 96)), at(5));
    expect(one.positions).toHaveLength(1);
    expect(one.history).toHaveLength(0);
    // The next bar takes the stop.
    const two = stepPaper(one, bars(bar(1, 99, 99.5, 94, 96), bar(2, 96, 96.5, 94.5, 95.5)), at(5));
    expect(two.positions).toHaveLength(0);
    expect(two.history[0]).toMatchObject({ how: "stop", exit: 95, pnl: -100, r: -1 });
  });
  it("takes a stop at its price, or at the open on a gap through it", () => {
    const a = ok(place());
    expect(stepPaper(a, bars(bar(1, 99, 99.5, 94.5, 96)), at(5)).history[0]).toMatchObject({ how: "stop", exit: 95, pnl: -100, r: -1 });
    const gap = stepPaper(a, bars(bar(1, 93, 94, 92, 93.5)), at(5));
    expect(gap.history[0]).toMatchObject({ how: "stop", exit: 93, pnl: -140, r: -1.4 });
    expect(gap.realised).toBe(-140);
    expect(paperEquity(gap)).toBe(9860);
  });
  it("takes a target at its price, and the stop where one bar reaches both", () => {
    const a = ok(place());
    expect(stepPaper(a, bars(bar(1, 101, 116, 100.5, 114)), at(5)).history[0]).toMatchObject({ how: "target", exit: 115, pnl: 300, r: 3 });
    expect(stepPaper(a, bars(bar(1, 101, 116, 94, 114)), at(5)).history[0]).toMatchObject({ how: "stop", exit: 95 });
  });
  it("does the same for a short", () => {
    const a = ok(place({ side: "short", stop: 104, target: 90 }));
    expect(stepPaper(a, bars(bar(1, 100, 103, 89.5, 91)), at(5)).history[0]).toMatchObject({ how: "target", exit: 90, pnl: 250, r: 2.5 });
    expect(stepPaper(a, bars(bar(1, 106, 107, 105, 106)), at(5)).history[0]).toMatchObject({ how: "stop", exit: 106, pnl: -150, r: -1.5 });
  });
  it("leaves a bar still forming, and a bar from before the position, alone", () => {
    const a = ok(place({}, 100, newPaperAccount(), at(1.5)));
    // Bar 1 opened before the fill; bar 2 has not closed at minute 2.5.
    const b = bars(bar(1, 100, 100, 90, 100), bar(2, 100, 100, 90, 92));
    expect(stepPaper(a, b, at(2.5))).toBe(a);
    expect(stepPaper(a, b, at(3)).history[0]).toMatchObject({ how: "stop" });
  });
  it("reads each bar once, whatever the timeframe handed in later", () => {
    const a = ok(place());
    const one = stepPaper(a, bars(bar(1, 100, 101, 99, 100)), at(2));
    expect(one.positions[0].checkedTo).toBe(at(2));
    expect(unreadSince(one, "ABC")).toBe(at(2));
    // Five-minute bars: the one that opened before what was read is skipped, the next is read.
    const five = (min: number, l: number): PaperBar => bar(min, 100, 101, l, 100);
    const later = stepPaper(one, { ABC: { barMs: 5 * MIN, bars: [five(0, 90), five(5, 99)] } }, at(10));
    expect(later.positions).toHaveLength(1);
    expect(later.positions[0].checkedTo).toBe(at(10));
    expect(stepPaper(later, { ABC: { barMs: 5 * MIN, bars: [five(0, 90), five(5, 99), five(10, 94)] } }, at(15)).history[0]).toMatchObject({ how: "stop" });
  });
  it("leaves another market's positions to that market's bars", () => {
    const a = ok(placeOrder(ok(place()), ticket({ symbol: "XYZ" }), { XYZ: 100 }, at(0)));
    const after = stepPaper(a, bars(bar(1, 99, 99.5, 94, 96)), at(5));
    expect(after.positions.map((p) => p.symbol)).toEqual(["XYZ"]);
  });
});

describe("paper: the live price", () => {
  it("fills a resting limit once price is there, and takes a stop or a target", () => {
    const a = ok(place({ type: "limit", price: 98 }));
    expect(tickPaper(a, { ABC: 99 }, at(1))).toBe(a);
    const filled = tickPaper(a, { ABC: 97.9 }, at(1));
    expect(filled.positions[0]).toMatchObject({ entry: 97.9, openedAt: at(1) });
    // Out at the live price when it is through the stop; at the target's own price.
    expect(tickPaper(filled, { ABC: 94.8 }, at(2)).history[0]).toMatchObject({ how: "stop", exit: 94.8 });
    expect(tickPaper(filled, { ABC: 116 }, at(2)).history[0]).toMatchObject({ how: "target", exit: 115 });
    expect(tickPaper(filled, { ABC: NaN }, at(2))).toBe(filled);
    expect(tickPaper(filled, {}, at(2))).toBe(filled);
  });
});

describe("paper: managing", () => {
  it("closes at the market, with the trade's R", () => {
    const a = ok(place());
    expect(openR(a.positions[0], 107.5)).toBeCloseTo(1.5);
    expect(paperEquity(a, { ABC: 107.5 })).toBe(10_150);
    const done = ok(closePosition(a, a.positions[0].id, { ABC: 107.5 }, at(3)));
    expect(done.history[0]).toMatchObject({ how: "market", exit: 107.5, pnl: 150, r: 1.5, closedAt: at(3) });
    expect(paperEquity(done)).toBe(10_150);
    expect(closePosition(done, "p1", { ABC: 100 }, at(4)).ok).toBe(false);
    expect(closePosition(a, "p1", {}, at(4)).ok).toBe(false);
  });
  it("has no R for a trade that never had a stop", () => {
    const a = ok(place({ size: { notional: 1000 }, stop: null, target: null }));
    expect(openR(a.positions[0], 110)).toBeNull();
    expect(ok(closePosition(a, "p1", { ABC: 110 }, at(1))).history[0]).toMatchObject({ pnl: 100, r: null });
  });
  it("moves a stop and a target, against the market for a position", () => {
    const a = ok(place());
    const moved = ok(amend(a, "p1", { stop: 101, target: 120 }, { ABC: 105 }));
    // R stays measured against the stop it began with.
    expect(moved.positions[0]).toMatchObject({ stop: 101, stop0: 95, target: 120 });
    expect(amend(a, "p1", { stop: 106 }, { ABC: 105 }).ok).toBe(false);
    expect(amend(a, "p1", { target: 104 }, { ABC: 105 }).ok).toBe(false);
    expect(amend(a, "p1", { stop: NaN }, { ABC: 105 }).ok).toBe(false);
    expect(ok(amend(a, "p1", { target: null }, { ABC: 105 })).positions[0]).toMatchObject({ stop: 95, target: null });
    expect(amend(a, "nope", { stop: 90 }, { ABC: 105 }).ok).toBe(false);
  });
  it("gives a position its first stop to measure R against", () => {
    const a = ok(place({ size: { notional: 1000 }, stop: null, target: null }));
    expect(ok(amend(a, "p1", { stop: 96 }, { ABC: 100 })).positions[0]).toMatchObject({ stop: 96, stop0: 96 });
  });
  it("moves a resting order's stop against its limit, and cancels it", () => {
    const a = ok(place({ type: "limit", price: 98 }));
    expect(ok(amend(a, "p1", { stop: 96 }, {})).orders[0].stop).toBe(96);
    expect(amend(a, "p1", { stop: 99 }, {}).ok).toBe(false);
    expect(amend(a, "p1", { stop: null }, {}).ok).toBe(false);
    expect(ok(cancelOrder(a, "p1")).orders).toHaveLength(0);
    expect(cancelOrder(a, "p9").ok).toBe(false);
  });
});

describe("paper: kept in a browser", () => {
  it("reads back what it wrote, and starts again from anything else", () => {
    const a = ok(place({ type: "limit", price: 98 }, 100, ok(place())));
    expect(readPaperAccount(JSON.parse(JSON.stringify(a)))).toEqual(a);
    for (const junk of [null, 5, "x", [], { v: 2 }, { v: 1, start: "10000" }]) expect(readPaperAccount(junk)).toEqual(newPaperAccount());
    const bad = readPaperAccount({ ...a, positions: [{ id: "p1" }, ...a.positions], orders: [{ ...a.orders[0], price: null }] });
    expect(bad.positions).toEqual(a.positions);
    expect(bad.orders).toEqual([]);
  });
  it("picks the finest bars that still reach back to what was last read", () => {
    expect(stepTf(at(-30), at(0))).toBe("1m");
    expect(stepTf(at(-24 * 60), at(0))).toBe("5m");
    expect(stepTf(at(-10 * 24 * 60), at(0))).toBe("1h");
    expect(stepTf(0, at(0))).toBe("1d");
  });
});
