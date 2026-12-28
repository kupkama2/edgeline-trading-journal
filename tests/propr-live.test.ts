import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROPR_LIMITS, ulidOf } from "../shared/propr";
import type { CoachTrade } from "../shared/call-sheet-view";
import { LIVE_POLL_MS, LIVE_SOON_FOR_MS, LIVE_SOON_MS, cutSeen, cutWaits, emptyLive, fillCost, fillTally, liveBook, liveCurve, livePending, livePollMs, liveSteps, lossHolds, lossOut, movedBy, mineProblem, noRoom, partsAgain, results, scaleWanted, stopRisk, wantedStop, zoneWorked, type LiveTrade, type PxOrder, type PxPosition } from "../shared/propr-live";

// Made-up coach, coin and prices.
const NOW = Date.parse("2026-03-02T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const call = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: iso(NOW - 60_000), ...x });
const live = (x: Partial<LiveTrade> = {}): LiveTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 2, risk: 10.3 }, leverage: 2, at: NOW, posted: NOW, plan: { entry: 100, stop: 95 }, state: "open", stop: 95, filledAt: NOW, took: [], sends: [], n: 0, ...x });
const order = (x: Partial<PxOrder> = {}): PxOrder => ({ orderId: "o1", intentId: "i1", positionId: null, type: "limit", side: "buy", positionSide: "long", status: "open", base: "ABC", quantity: "2", triggerPrice: null, cumulativeQuantity: "0", ...x });
const stopAt = (px: number, x: Partial<PxOrder> = {}) => order({ orderId: `s${px}`, intentId: `s${px}`, type: "stop_market", side: "sell", triggerPrice: String(px), ...x });
const pos = (x: Partial<PxPosition> = {}): PxPosition => ({ positionId: "p1", base: "ABC", positionSide: "long", quantity: "2", entryPrice: "100", markPrice: "102", unrealizedPnl: "4", marginUsed: "100", ...x });
const filled = order({ status: "filled", cumulativeQuantity: "2" });
const steps = (t: LiveTrade, c: CoachTrade | null, entry: PxOrder | null, orders: PxOrder[], p: PxPosition | null, off: string | null = null) => liveSteps(t, c, entry, orders, p, 2, NOW + 60_000, off);

describe("propr live: what a trade needs", () => {
  it("sends a part of a zone again only when it was taken back for room, is gone unfilled, and price is still short of it", () => {
    const t = (x: Partial<LiveTrade> = {}) => live({ ticket: { ...live().ticket, rungs: [{ entry: 99, size: 1 }, { entry: 98, size: 1 }] }, rungs: [{ id: "r1", stop: "x1" }, { id: "r2", stop: "x2" }], room: ["r1", "r2"], ...x });
    const gone = (id: string, x: Partial<PxOrder> = {}) => order({ orderId: id, intentId: id, status: "cancelled", ...x });
    const both = [gone("r1"), gone("r2")];
    const on = call({ status: "open" });
    const again = (x: Partial<LiveTrade> = {}, c: CoachTrade | null = on, orders = both, p: PxPosition | null = pos()) => partsAgain(t(x), c, filled, orders, p, 2, NOW + 60_000);
    expect(again()).toEqual([0, 1]);
    expect(again({ room: ["r2"] })).toEqual([1]);
    expect(again({ room: undefined })).toEqual([]);
    expect(again({}, on, [gone("r1", { cumulativeQuantity: "0.4" }), gone("r2", { status: "open" })])).toEqual([]);
    // Not listed: not known to be gone.
    expect(again({}, on, [gone("r2")])).toEqual([1]);
    // Price is past the nearer one, or not known.
    expect(again({}, on, both, pos({ markPrice: "98.5" }))).toEqual([1]);
    expect(again({}, on, both, pos({ markPrice: "0" }))).toEqual([]);
    expect(again({}, on, both, null)).toEqual([]);
    // Less on than was filled: a fill not shown yet, or some taken off on Propr itself.
    expect(again({}, on, both, pos({ quantity: "1" }))).toEqual([]);
    expect(again({ qty: 3 })).toEqual([]);
    expect(again({}, on, [gone("r1", { status: "filled", cumulativeQuantity: "1" }), gone("r2")])).toEqual([]);
    expect(again({}, on, [gone("r1", { status: "filled", cumulativeQuantity: "1" }), gone("r2")], pos({ quantity: "3" }))).toEqual([1]);
    expect(again({ posted: NOW - 8 * 86_400_000 })).toEqual([]);
    expect(again({}, call({ status: "open", expiresAt: iso(NOW) } as never))).toEqual([]);
    // Older than a week, and good for longer: from when the coach got in.
    const longer = call({ status: "open", expiresAt: iso(NOW + 86_400_000) });
    expect(again({ posted: NOW - 8 * 86_400_000 }, longer)).toEqual([]);
    expect(partsAgain(t({ posted: NOW - 8 * 86_400_000 }), longer, filled, both, pos(), 2, NOW + 60_000, NOW)).toEqual([0, 1]);
    expect(again({}, call({ status: "open", events: [{ at: iso(NOW), kind: "close", price: 105 }] } as never))).toEqual([]);
    for (const x of [{ how: "x" }, { quit: true }, { noMore: true }, { again: 5 }, { state: "resting" }, { cuts: [{ at: "x", pct: 50 }] }, { mine: { stop: 97 } }, { sends: [{ orders: [], sent: 1 }] }] as Partial<LiveTrade>[]) expect(again(x)).toEqual([]);
    for (const c of [null, call({ status: "win" }), call({ status: "open", side: "short", stop: 105, target: 85 }), call({ status: "open", events: [{ at: iso(NOW), kind: "tp", pct: 50, price: 105 }] } as never), call({ status: "open", events: [{ at: iso(NOW), kind: "stop", price: 97 }] } as never)]) expect(again({}, c)).toEqual([]);
  });
  it("leaves a waiting order alone until the coach drops or changes it, or the sender is off", () => {
    const t = live({ state: "resting", filledAt: undefined });
    const o = order();
    expect(steps(t, call(), o, [o], null)).toEqual([]);
    expect(steps(t, call({ status: "closed" }), o, [o], null)).toEqual([{ do: "cancel", orders: ["o1"], why: "the coach is out" }]);
    expect(steps(t, call({ entry: 99 }), o, [o], null)[0]).toMatchObject({ do: "cancel", why: "the coach changed it" });
    expect(steps(t, call(), o, [o], null, "switched off")[0]).toMatchObject({ do: "cancel", why: "switched off" });
  });
  it("takes an order back when the plan's time is over, not when the coach got in after that", () => {
    const t = live({ state: "resting", filledAt: undefined });
    const o = order();
    const c = call({ status: "open", openedAt: iso(NOW + 20_000), expiresAt: iso(NOW) });
    const at = (inAt?: number) => liveSteps(t, c, o, [o], null, 2, NOW + 60_000, null, new Set(), inAt);
    expect(at()).toEqual([{ do: "cancel", orders: ["o1"], why: "not filled in time" }]);
    expect(at(NOW - 1)).toHaveLength(1);
    expect(at(NOW + 30_000)).toEqual([]);
    // A price replay's word, or none on when: not his.
    for (const x of [{ resolvedBy: "price" }, { openedAt: c.postedAt }, { openedAt: undefined }]) expect(liveSteps(t, { ...c, ...x } as CoachTrade, o, [o], null, 2, NOW + 60_000, null, new Set(), NOW + 30_000)).toHaveLength(1);
  });
  it("puts a missing stop back, and one that covers only part", () => {
    expect(steps(live(), call(), filled, [filled], pos())).toEqual([{ do: "stop", price: 95, positionId: "p1", qty: 2, bare: true }]);
    expect(steps(live(), call(), filled, [filled, stopAt(95, { quantity: "1" })], pos())[0]).toMatchObject({ do: "stop", bare: false });
    expect(steps(live(), call(), filled, [filled, stopAt(95)], pos())).toEqual([]);
  });
  it("does not wait to cover what filled after the stop was sent", () => {
    // Half was on when the stop was moved, so the stop is for half; the rest of the order has filled since.
    const half = stopAt(97, { quantity: "1" });
    const t = (x: Partial<LiveTrade> = {}) => live({ stop: 97, mine: { stop: 97 }, stopSent: NOW + 30_000, stopQty: 1, ...x });
    expect(steps(t(), call(), filled, [filled, half], pos())).toEqual([{ do: "stop", price: 97, positionId: "p1", qty: 2, bare: false }]);
    // Sent for all of it and not listed yet, or refused: waited for as ever.
    expect(steps(t({ stopQty: 2 }), call(), filled, [filled, half], pos())).toEqual([]);
    // Every part of it has a stop, if not one stop: no hurry.
    expect(steps(t(), call(), filled, [filled, half, stopAt(95, { quantity: "1" })], pos())).toEqual([]);
    // One cancelled a moment ago covers nothing, listed or not.
    const old = stopAt(95, { quantity: "2" });
    expect(liveSteps(t(), call(), filled, [filled, half, old], pos(), 2, NOW + 60_000, null, new Set([old.orderId]))).toEqual([{ do: "stop", price: 97, positionId: "p1", qty: 2, bare: false }]);
    // A record from before the size was kept.
    expect(steps(t({ stopQty: undefined }), call(), filled, [filled, half], pos())).toEqual([]);
  });
  it("moves the stop nearer with the coach, never farther, and clears the old one only once the new one is on", () => {
    const moved = call({ status: "open", events: [{ at: iso(NOW + 1000), kind: "stop", price: 100 }] as never });
    expect(steps(live(), moved, filled, [filled, stopAt(95)], pos())).toEqual([{ do: "stop", price: 100, positionId: "p1", qty: 2, bare: false }]);
    expect(steps(live({ stop: 100 }), moved, filled, [filled, stopAt(95), stopAt(100)], pos())).toEqual([{ do: "cancel", orders: ["s95"] }]);
    const wider = call({ status: "open", events: [{ at: iso(NOW + 1000), kind: "stop", price: 90 }] as never });
    expect(wantedStop(live(), wider, NOW / 1000 + 60, 2)).toBe(95);
  });
  it("puts the owner's stop and target over the coach's, never a stop farther than the trade was sized to", () => {
    const tp = (px: number) => order({ orderId: `t${px}`, intentId: `t${px}`, type: "take_profit_limit", side: "sell", triggerPrice: String(px) });
    const t = live({ mine: { stop: 98, target: 110 } });
    const moved = call({ status: "open", events: [{ at: iso(NOW + 1000), kind: "stop", price: 100 }] as never });
    expect(steps(t, moved, filled, [filled, stopAt(95), tp(115)], pos())).toEqual([
      { do: "stop", price: 98, positionId: "p1", qty: 2, bare: false },
      { do: "target", price: 110, positionId: "p1", qty: 2 },
    ]);
    expect(steps({ ...t, stop: 98 }, moved, filled, [filled, stopAt(98), tp(115), tp(110)], pos())).toEqual([{ do: "cancel", orders: ["t115"] }]);
    expect(steps({ ...t, stop: 98 }, moved, filled, [filled, stopAt(98), tp(110)], pos())).toEqual([]);
    // Without one of his own the target is left as it was sent.
    expect(steps(live(), call(), filled, [filled, stopAt(95), tp(115)], pos())).toEqual([]);
    expect(mineProblem(live(), { stop: 94 }, 102)).toMatch(/nearer/);
    expect(mineProblem(live(), { stop: 103 }, 102)).toMatch(/past the price/);
    expect(mineProblem(live(), { target: 101 }, 102)).toMatch(/target/);
    expect(mineProblem(live(), { stop: 99, target: 108 }, 102)).toBeNull();
    const short = live({ ticket: { coin: "ABC", side: "short", entry: 100, stop: 105, target: 85, size: 2, risk: 10.3 }, stop: 105 });
    expect(mineProblem(short, { stop: 106 }, 98)).toMatch(/nearer/);
    expect(mineProblem(short, { stop: 101, target: 90 }, 98)).toBeNull();
    // While its order waits, the stop stays behind the entry; once it is on, past the entry is locking in profit.
    const waits = live({ state: "resting" });
    for (const stop of [100, 103]) expect(mineProblem(waits, { stop }, null)).toMatch(/behind the entry/);
    expect(mineProblem(waits, { stop: 99 }, null)).toBeNull();
    expect(mineProblem(live(), { stop: 100.5 }, 102)).toBeNull();
    const shortWaits = { ...short, state: "resting" as const };
    expect(mineProblem(shortWaits, { stop: 99 }, null)).toMatch(/behind the entry/);
    expect(mineProblem(shortWaits, { stop: 101 }, null)).toBeNull();
  });
  it("keeps the stop through one read that misses the position, and a target the price has reached is not a spare stop", () => {
    const tp = (px: number) => order({ orderId: `t${px}`, intentId: `t${px}`, type: "take_profit_limit", side: "sell", triggerPrice: String(px) });
    // One or two passes without the position: nothing is cancelled, the trade is not ended.
    expect(steps(live({ gone: 1 }), call({ status: "open" }), filled, [filled, stopAt(95)], null)).toEqual([]);
    expect(steps(live({ gone: 2 }), call({ status: "open" }), filled, [filled, stopAt(95)], null)).toEqual([]);
    expect(steps(live({ gone: 3 }), call({ status: "open" }), filled, [filled, stopAt(95)], null)).toEqual([{ do: "cancel", orders: ["s95"] }, { do: "ended", how: "stop or target" }]);
    // The price is past the target while its limit waits: it stays, the stop stays.
    expect(steps(live(), call({ status: "open" }), filled, [filled, stopAt(95), tp(115)], pos({ markPrice: "115.5" }))).toEqual([]);
    // The owner's target is sent once, then given time to show.
    const t = live({ mine: { target: 110 } });
    expect(steps(t, call({ status: "open" }), filled, [filled, stopAt(95)], pos())).toEqual([{ do: "target", price: 110, positionId: "p1", qty: 2 }]);
    expect(steps({ ...t, targetSent: NOW + 50_000 }, call({ status: "open" }), filled, [filled, stopAt(95)], pos())).toEqual([]);
  });
  it("keeps a position whose call cannot be read, takes back an order still waiting for one", () => {
    expect(steps(live(), null, filled, [filled, stopAt(95)], pos())).toEqual([]);
    const o = order();
    expect(steps(live({ state: "resting", filledAt: undefined }), null, o, [o], null)).toEqual([{ do: "cancel", orders: ["o1"], why: "the coach is out" }]);
  });
  it("takes the coach's share of what the owner left on", () => {
    const at = iso(NOW + 1000);
    const c = call({ status: "open", events: [{ at, kind: "tp", pct: 50, price: 108 }] as never });
    // The owner took half off before: the coach's half is half of the rest, not all of it.
    const t = live({ qty: 2, cuts: [{ at: "mine", pct: 50 }], took: ["mine"] });
    expect(steps(t, c, filled, [filled, stopAt(95)], pos({ quantity: "1" }))).toEqual([{ do: "reduce", at, positionId: "p1", qty: 0.5 }]);
  });
  it("holds the wider stop while the coach's is a candle close, follows him nearer, and never backs out again", () => {
    const t = { ticket: { side: "short", stop: 846 }, stop: 846, soft: { tf: "4h", price: 846, hard: 865 } } as LiveTrade;
    const c = (stop: number) => ({ id: "z", side: "short", entry: 822.5, stop: 846, stopInitial: 846, stopNow: stop, events: stop === 846 ? [] : [{ at: "2026-12-26T02:00:00Z", kind: "stop", price: stop }] }) as never;
    const at = Date.parse("2026-12-26T03:00:00Z") / 1000;
    expect(wantedStop(t, c(846), at, 2)).toBe(865);
    expect(wantedStop({ ...t, stop: 865 }, c(846), at, 2)).toBe(865);
    expect(wantedStop({ ...t, stop: 865 }, c(830), at, 2)).toBe(830);
    // Brought nearer and his stop then written as 846 again: it stays where it is.
    expect(wantedStop({ ...t, stop: 830 }, c(846), at, 2)).toBe(830);
    expect(wantedStop({ ...t, stop: 865 }, null, at, 2)).toBe(865);
    expect(wantedStop({ ...t, stop: 865, mine: { stop: 840 } }, c(846), at, 2)).toBe(840);
  });
  it("knows its stop however Propr names it, waits for one just sent, and clears the copies", () => {
    // Listed under another type and with no position side: still an order that sells at 95.
    const odd = stopAt(95, { type: "stop", positionSide: "" });
    expect(steps(live(), call(), filled, [filled, odd], pos())).toEqual([]);
    expect(steps(live({ stopSent: NOW + 30_000 }), call(), filled, [filled], pos())).toEqual([]);
    // Waiting for a moved stop to show, the old one is left on the book.
    const moved = call({ status: "open", events: [{ at: iso(NOW + 1000), kind: "stop", price: 100 }] as never });
    expect(steps(live({ stopSent: NOW + 30_000 }), moved, filled, [filled, stopAt(95), stopAt(96)], pos())).toEqual([]);
    const copies = [stopAt(95), stopAt(95, { orderId: "c1" }), stopAt(95, { orderId: "c2" })];
    expect(steps(live(), call(), filled, [filled, ...copies], pos())).toEqual([{ do: "cancel", orders: ["c1", "c2"] }]);
  });
  it("takes part off when the coach does, once, and all of it when he is out or price is past the stop", () => {
    const at = iso(NOW + 1000);
    const tp = call({ status: "open", events: [{ at, kind: "tp", pct: 50 }] as never });
    expect(steps(live(), tp, filled, [filled, stopAt(95)], pos())).toEqual([{ do: "reduce", at, positionId: "p1", qty: 1 }]);
    expect(steps(live({ took: [at] }), tp, filled, [filled, stopAt(95)], pos({ quantity: "1" }))).toEqual([]);
    expect(steps(live(), call({ status: "win" }), filled, [filled, stopAt(95)], pos())[0]).toMatchObject({ do: "close", qty: 2 });
    expect(steps(live(), call(), filled, [filled], pos({ markPrice: "94" }))[0]).toMatchObject({ do: "close", why: "price is past the stop" });
  });
  it("takes half off at the first of two targets, before the coach says so, and brings the stop to where it got in", () => {
    const ticket = { ...live().ticket, part: 110, target: 130 };
    const t = (x: Partial<LiveTrade> = {}) => live({ source: "haven-loma", ticket, ...x });
    const on = [filled, stopAt(95)];
    const at110 = pos({ markPrice: "110" });
    const took = { took: ["first target"], qty: 2, even: 100 };
    const tp = (...e: { pct?: number }[]) => call({ status: "open", events: e.map((x, i) => ({ at: iso(NOW + 1000 * (i + 1)), kind: "tp", ...x })) as never });
    expect(steps(t(), call(), filled, on, pos({ markPrice: "109.9" }))).toEqual([]);
    expect(steps(t(), call(), filled, on, at110)).toEqual([{ do: "reduce", at: "first target", positionId: "p1", qty: 1, even: 100 }]);
    // Once, and the stop then where it got in, never back out.
    expect(steps(t(took), call(), filled, on, pos({ quantity: "1", markPrice: "111" }))).toEqual([{ do: "stop", price: 100, positionId: "p1", qty: 1, bare: false }]);
    expect(wantedStop(t({ ...took, stop: 104 }), call(), NOW / 1000, 2)).toBe(104);
    expect(wantedStop(t({ ...took, mine: { stop: 97 } }), call(), NOW / 1000, 2)).toBe(97);
    // What he then says he took counts what came off already.
    const after = (c: CoachTrade) => steps(t({ ...took, stop: 100 }), c, filled, [filled, stopAt(100)], pos({ quantity: "1", markPrice: "111" }));
    expect(after(tp({ pct: 50 }))).toEqual([]);
    expect(after(tp({}))).toEqual([]);
    expect(after(tp({ pct: 30 }))).toEqual([]);
    expect(after(tp({ pct: 70 }))).toEqual([{ do: "reduce", at: iso(NOW + 1000), positionId: "p1", qty: 0.4 }]);
    expect(after(tp({ pct: 30 }, { pct: 50 }))).toMatchObject([{ do: "reduce", at: iso(NOW + 2000), qty: 0.6 }]);
    // He took some off first, or the owner has his own target: nothing by itself.
    expect(steps(t({ took: [iso(NOW + 1000)], qty: 2 }), tp({ pct: 40 }), filled, on, pos({ quantity: "1.2", markPrice: "110" }))).toEqual([]);
    expect(steps(t({ noTarget: "none" }), call(), filled, on, at110)).toEqual([]);
    expect(steps(t({ mine: { target: 130 } }), call(), filled, on, at110).some((s) => s.do === "reduce")).toBe(false);
    // A short, mirrored.
    const short = live({ ticket: { ...ticket, side: "short", stop: 105, part: 90, target: 70 }, stop: 105, plan: { entry: 100, stop: 105 } });
    const his = call({ side: "short", stop: 105, target: 90 });
    const stop = stopAt(105, { side: "buy" });
    expect(steps(short, his, filled, [filled, stop], pos({ positionSide: "short", markPrice: "90.1" }))).toEqual([]);
    expect(steps(short, his, filled, [filled, stop], pos({ positionSide: "short", markPrice: "90" }))).toMatchObject([{ do: "reduce", qty: 1, even: 100 }]);
    expect(wantedStop({ ...short, even: 100 }, his, NOW / 1000, 2)).toBe(100);
  });
  it("takes back what has not filled of its entry once some came off at the first target, and gives a refused sale up after three", () => {
    const t = (x: Partial<LiveTrade> = {}) => live({ source: "haven-loma", ticket: { ...live().ticket, part: 110, target: 130 }, qty: 0.8, ...x });
    const partly = order({ status: "partially_filled", cumulativeQuantity: "0.8" });
    const p = pos({ quantity: "0.4", markPrice: "111" });
    expect(steps(t({ took: ["first target"], even: 100, stop: 100 }), call(), partly, [partly, stopAt(100)], p)).toEqual([{ do: "cancel", orders: ["o1"] }]);
    expect(steps(t({ firstNo: 2 }), call(), filled, [filled, stopAt(95)], p).map((s) => s.do)).toEqual(["reduce"]);
    expect(steps(t({ firstNo: 3 }), call(), filled, [filled, stopAt(95)], p)).toEqual([]);
  });
  it("reads 'some off' without a share as half, for the coach who takes profit in steps only", () => {
    const c = call({ status: "open", events: [{ at: iso(NOW + 1000), kind: "tp", price: 108 }] as never });
    const at = Date.parse("2026-12-29T00:00:00Z");
    const loma = (x: Partial<LiveTrade> = {}) => live({ source: "haven-loma", at, ...x });
    expect(steps(loma(), c, filled, [filled, stopAt(95)], pos())).toMatchObject([{ do: "reduce", qty: 1 }]);
    // Said twice: half of what is left, never all of it. The first counts as what came off early.
    const twice = call({ status: "open", events: [1000, 2000].map((x) => ({ at: iso(NOW + x), kind: "tp", price: 108 })) as never });
    expect(steps(loma(), twice, filled, [filled, stopAt(95)], pos())).toMatchObject([{ qty: 1 }, { qty: 0.5 }]);
    expect(steps(loma({ took: ["first target"], qty: 2, even: 95 }), twice, filled, [filled, stopAt(95)], pos({ quantity: "1" }))).toMatchObject([{ do: "reduce", at: iso(NOW + 2000), qty: 0.5 }]);
    // One sent with two targets, whenever it was.
    expect(steps(loma({ at: Date.parse("2026-12-28T10:00:00Z"), ticket: { ...live().ticket, part: 110, target: 130 } }), c, filled, [filled, stopAt(95)], pos())).toMatchObject([{ qty: 1 }]);
    // One on before this was built goes whole at its target: the ZEC short of 25 December.
    expect(steps(loma({ at: Date.parse("2026-12-25T23:30:00Z") }), c, filled, [filled, stopAt(95)], pos())).toEqual([]);
    expect(steps(live({ at }), c, filled, [filled, stopAt(95)], pos())).toEqual([]);
  });
  it("counts the day as Propr does, fees and open trades included", () => {
    const fill = (at: string, pnl: string) => ({ tradeId: at, positionId: "p", base: "ABC", realizedPnl: pnl, fee: "1", executedAt: at });
    expect(results([fill("2026-03-01T23:00:00Z", "-50"), fill("2026-03-02T01:00:00Z", "-20")], [pos({ unrealizedPnl: "-5" })], NOW)).toEqual({ day: -26, total: -77 });
    // Everything closes at 110 of 5,000: what is on is not counted beside one more, only what is lost.
    const book = { openRisk: 60, margin: 0, day: -50, sides: new Map() };
    expect(lossHolds(5000, book, 60)).toBe(true);
    expect(lossHolds(5000, book, 61)).toBe(false);
    // The account in all, 275 of 5,000, is held with everything that is on lost too.
    expect(lossHolds(5000, { ...book, lostAll: -200 }, 15)).toBe(true);
    expect(lossHolds(5000, { ...book, lostAll: -200 }, 16)).toBe(false);
    expect([lossOut(5000, -109, -109), lossOut(5000, -110, -110), lossOut(5000, 10, -275)]).toEqual([false, true, true]);
  });
  it("tells what prices have made of the open trades since they were read", () => {
    const p = (coin: string, side: string, mark: number, qty?: number) => ({ id: coin, coin, side, mark, pnl: 0, qty });
    expect(movedBy([p("BTC", "long", 100, 2), p("xyz:SP500", "short", 50, 1)], { BTC: 90, "xyz:SP500": 53 })).toBe(-23);
    // One whose price or size is not known stands as it was read.
    expect(movedBy([p("BTC", "long", 100, 2), p("ZEC", "long", 100, 2), p("ETH", "long", 0, 2), p("SOL", "long", 100)], { BTC: 101, ETH: 5, SOL: 1 })).toBe(2);
  });
  it("counts a trade that is on once: its risk from the entry, not what it stands at now", () => {
    const doc = { ...emptyLive(5000), trades: [live({ positionId: "p1" })] };
    const booked = (usd: number, at = NOW - 60_000, positionId = "x") => ({ tradeId: `b${usd}`, positionId, base: "ZZZ", realizedPnl: String(usd), fee: "0", executedAt: iso(at) });
    const book = (pnl: string, fills: ReturnType<typeof booked>[] = [], d = doc) => liveBook(d, [pos({ unrealizedPnl: pnl })], [], fills, NOW);
    const risk = book("0").openRisk;
    // Two at 5 each to the stop, and the fee of the way out: the way in is paid.
    expect(risk).toBeCloseTo(10.15, 5);
    // Down 6 of it already: the same is what it may lose, and nothing is lost beside it.
    expect(book("-6")).toMatchObject({ openRisk: risk, lost: 0, lostAll: 0 });
    // Up 50 on it does not hide 40 booked today, nor 50 the day before.
    expect(book("50", [booked(-40), booked(-50, NOW - 86_400_000)])).toMatchObject({ openRisk: risk, lost: -40, lostAll: -90 });
    // Price through its stop: what it stands at, when that is more.
    expect(book("-14")).toMatchObject({ openRisk: 14, lost: 0 });
    // A position nobody follows stays in the result.
    expect(liveBook(doc, [pos(), pos({ positionId: "p9", base: "BTC", unrealizedPnl: "-7" })], [], [], NOW).lost).toBe(-7);
    // Out of the list with its loss booked it is not counted again; with nothing booked, a list read badly, it still is.
    const off = (fills: ReturnType<typeof booked>[]) => liveBook(doc, [], [], fills, NOW);
    expect(off([booked(-10, NOW, "p1")])).toMatchObject({ openRisk: 0, filled: 0, lost: -10 });
    expect(off([]).openRisk).toBeCloseTo(10.15, 5);
    // A zone the same way, what still rests of it on top.
    const zone = { ...doc, trades: [live({ positionId: "p1", rest: 4, ticket: { ...live().ticket, rungs: [{ entry: 99, size: 1 }] } })] };
    expect(book("-6", [], zone).openRisk).toBeCloseTo(14.15, 5);
    expect(book("-6", [], zone)).toMatchObject({ lost: 0 });
    expect(book("-14", [], zone)).toMatchObject({ openRisk: 18, filled: 14, lost: 0 });
    // Stopped: only what still rests of it.
    expect(liveBook(zone, [], [], [booked(-10, NOW, "p1")], NOW)).toMatchObject({ openRisk: 4, filled: 0, lost: -10 });
    // One order filled in part: half is on, and what is left of it rests on.
    const part = { ...doc, trades: [live({ positionId: "p1", rest: 5.15 })] };
    expect(liveBook(part, [pos({ quantity: "1", unrealizedPnl: "0" })], [], [], NOW)).toMatchObject({ openRisk: 5.075 + 5.15, filled: 5.075 });
    // And is what has no room, when the account has none.
    expect(Array.from(noRoom(5000, { openRisk: 0, filled: 121, margin: 0, day: 0, lost: 0, lostAll: -150, sides: new Map() }, part.trades))).toEqual(["t1"]);
  });
  it("keeps every resting order that fits beside what is on by itself", () => {
    const rests = (id: string, at: number, risk: number) => live({ id, at, state: "resting", filledAt: undefined, ticket: { ...live().ticket, risk } });
    const book = { openRisk: 999, filled: 40, margin: 0, day: -40, lost: -40, lostAll: -190, sides: new Map() };
    const trades = [rests("new", 3, 20), rests("mid", 2, 20), rests("old", 1, 20)];
    // 275 may be lost in all: 190 is, 40 is on, and each of 20 fits beside that, though not all three at once.
    expect(Array.from(noRoom(5000, book, trades))).toEqual([]);
    expect(Array.from(noRoom(5000, { ...book, filled: 66 }, trades))).toEqual(["new", "mid", "old"]);
    expect(Array.from(noRoom(5000, book, [rests("small", 3, 4), rests("big", 2, 60)]))).toEqual(["big"]);
    // The day: 110, of what is lost alone.
    expect(Array.from(noRoom(5000, { ...book, lost: -91, lostAll: -91 }, trades))).toEqual(["new", "mid", "old"]);
    expect(Array.from(noRoom(5000, { ...book, filled: 150, lost: -40, lostAll: -40 }, trades))).toEqual([]);
    // One sent at the price now is counted as on already, and is not one that rests.
    const sent = { ...emptyLive(5000), trades: [rests("sent", 1, 20)] };
    sent.trades[0].ticket.market = true;
    expect(liveBook(sent, [], [], [], NOW).filled).toBeCloseTo(20, 5);
    sent.trades[0].ticket.rungs = [{ entry: 99, size: 1 }];
    expect(liveBook(sent, [], [], [], NOW).filled).toBeCloseTo(20, 5);
    expect(Array.from(noRoom(5000, { ...book, filled: 80 }, sent.trades))).toEqual([]);
    // The parts of a zone that is on, not its first order.
    expect(Array.from(noRoom(5000, { ...book, filled: 80 }, [live({ rest: 6 })]))).toEqual(["t1"]);
    expect(Array.from(noRoom(5000, { ...book, filled: 80 }, [live({ rest: 4 }), live({ id: "on", rest: undefined })]))).toEqual([]);
  });
});

/** Propr as its documents describe it, small enough to read: groups, positions, stops that wait for their entry. */
class FakePropr {
  orders: (PxOrder & Record<string, any>)[] = [];
  positions: PxPosition[] = [];
  fills: any[] = [];
  posts = 0;
  /** How often the account list was asked for: once a pass. */
  passes = 0;
  /** When each of those was (ms). */
  passAt: number[] = [];
  /** Every request, of any kind. */
  asks = 0;
  /** The account is not in the list. */
  noAccount = false;
  /** Nothing is answered. */
  down = false;
  /** Requests wait for this before they are answered; `held` counts the ones that did. */
  hold: Promise<void> | null = null;
  held = 0;
  /** Which requests wait for `hold`: all of them when not set. */
  holdOnly: ((method: string) => boolean) | null = null;
  /** How long after it was taken a new order is first in the list (ms). */
  late = 0;
  /** What was sent to Telegram. */
  told: string[] = [];
  /** Take the next order in, then drop the line. */
  loseNext = false;
  /** Lists begun (their first page), by name: "orders", "positions", "trades". */
  reads: string[] = [];
  /** Drop the line on the next read of a list. */
  loseRead = false;
  /** Rows to a page of its lists. */
  pageRows = 2;
  /** Every request made of Propr, whether it got an answer or not. */
  log: { method: string; path: string; q: URLSearchParams }[] = [];
  /** Answer a request badly before it gets anywhere: "cut" drops the line, a number is the status sent back. */
  fail: ((method: string, path: string, q: URLSearchParams) => "cut" | number | null | undefined) | null = null;
  refuse: ((o: any) => boolean) | null = null;
  /** Say yes to an order and never list it. */
  swallow: ((o: any) => boolean) | null = null;
  /** For a test to note orders in. */
  posted = new Set<string>();
  /** Lists as they were, given instead of those of now. */
  frozen: { orders: any[]; fills?: any[] } | null = null;
  /** Just before an order is taken in, and before one is cancelled (true: it was filled instead). */
  onPost: ((o: any) => void) | null = null;
  onCancel: ((o: any) => boolean) | null = null;
  attach = true;
  size: string | undefined = "5000";
  phasesInList = true;
  phaseOf: (() => object) | null = null;
  get phase() {
    return this.phaseOf?.() ?? { currentPhaseId: "ph", phases: [{ phaseId: "ph", status: "active", startingBalance: this.size }] };
  }
  mark = 101;
  leverage: Record<string, number> = {};
  fixedLeverage = false;
  keys = ["pk_test"];
  /** List "GOLD" as the base of "xyz:GOLD", as Propr may. */
  shortNames = false;
  private n = 0;
  fill(o: any) {
    o.status = "filled";
    o.cumulativeQuantity = o.quantity;
    const q = Number(o.quantity);
    let p = this.positions.find((x) => x.base === o.base && x.positionSide === o.positionSide);
    // One side a coin, as Propr does: sold beside a long, a short takes off the long first.
    const other = o.reduceOnly ? undefined : this.positions.find((x) => x.base === o.base && x.positionSide !== o.positionSide && Number(x.quantity) > 0);
    if (other && Number(other.quantity) >= q) {
      p = other;
      p.quantity = String(Number(p.quantity) - q);
    } else if (!o.reduceOnly) {
      if (!p) this.positions.push((p = pos({ positionId: `P${++this.n}`, base: o.base, positionSide: o.positionSide, quantity: "0", unrealizedPnl: "0", markPrice: String(this.mark) })));
      p.quantity = String(Number(p.quantity) + q);
    } else if (p) p.quantity = String(o.closePosition ? 0 : Math.max(0, Number(p.quantity) - q));
    o.positionId = p?.positionId ?? null;
    const at = Number(o.type === "market" ? this.mark : o.triggerPrice ?? o.price);
    o.averageFillPrice = String(at);
    this.fills.push({ tradeId: `T${++this.n}`, orderId: o.orderId, price: String(at), quantity: o.quantity, positionId: o.positionId, base: o.base, realizedPnl: o.reduceOnly ? "3" : "0", fee: "0.1", executedAt: iso(Date.now()) });
  }
  handle(url: string, method: string, body: any): { status: number; json: unknown } {
    const u = new URL(url);
    this.asks++;
    if (u.pathname.endsWith("/challenge-attempts")) {
      this.passes++;
      this.passAt.push(Date.now());
    }
    const path = u.pathname.replace(/^\/v1/, "");
    // Pages of two, whatever is asked for: the reader must not trust the page size.
    const short = (x: any) => (this.shortNames && String(x.base).includes(":") ? { ...x, asset: x.base, base: x.base.split(":")[1] } : x);
    const page = (list: unknown[]) => {
      if (method === "GET" && !Number(u.searchParams.get("offset"))) this.reads.push(path.split("/").pop()!);
      return { status: 200, json: { data: list.map(short).slice(Number(u.searchParams.get("offset")), Number(u.searchParams.get("offset")) + this.pageRows) } };
    };
    if (path === "/challenge-attempts" && this.noAccount) return { status: 200, json: { data: [] } };
    if (path === "/challenge-attempts") return { status: 200, json: { data: [{ attemptId: "att", accountId: "acc", status: "active", ...(this.phasesInList ? this.phase : {}) }] } };
    if (path === "/challenge-attempts/att") return { status: 200, json: { attemptId: "att", accountId: "acc", ...this.phase } };
    if (path.includes("/margin-config/")) {
      if (method === "PUT") {
        if (this.fixedLeverage) return { status: 403, json: { code: 1, message: "not allowed" } };
        this.leverage[body.asset] = body.leverage;
      }
      return { status: 200, json: { configId: "urn:cfg", marginMode: "cross", leverage: String(this.leverage[path.split("/").pop()!] ?? 1) } };
    }
    if (path.endsWith("/positions")) return page(this.positions);
    if (path.endsWith("/trades")) return page(this.frozen?.fills ?? this.fills);
    const cancel = path.match(/orders\/(.+)\/cancel$/);
    if (cancel) {
      const o = this.orders.find((x) => x.orderId === decodeURIComponent(cancel[1]))!;
      if (o.status === "open") this.onCancel?.(o);
      if (o.status !== "open") return { status: 400, json: { code: 13053, message: "already done" } };
      o.status = "cancelled";
      return { status: 201, json: o };
    }
    // The stop and target of a short are listed as "long", as Propr does: the side of the order, not of the position.
    if (method === "GET") return page((this.frozen?.orders ?? this.orders).map((o) => (o.reduceOnly && o.positionSide ? { ...o, positionSide: o.side === "buy" ? "long" : "short" } : o)).filter((o) => !((o as any).listedFrom > Date.now()) && (!u.searchParams.get("base") || o.base === u.searchParams.get("base"))));
    this.posts++;
    if (body.orders.length > 1 && !body.orderGroupId) return { status: 400, json: { code: 13059, message: "group id required" } };
    for (const o of body.orders) {
      if (this.refuse?.(o)) return { status: 400, json: { code: 1, message: "bad quantity" } };
      if (this.orders.some((x) => x.intentId === o.intentId)) continue;
      this.onPost?.(o);
      if (this.swallow?.(o)) continue;
      if (!this.attach && o.type === "stop_market" && body.orders.length > 1) continue;
      const row = { ...order(), triggerPrice: null, ...o, orderId: `O${++this.n}`, orderGroupId: body.orderGroupId ?? null, status: "open", cumulativeQuantity: "0", ...(this.late ? { listedFrom: Date.now() + this.late } : {}) };
      this.orders.push(row);
      if (o.type === "market" || (o.type === "limit" && (o.side === "sell" ? Number(o.price) <= this.mark : Number(o.price) >= this.mark))) this.fill(row);
    }
    return { status: 201, json: { data: [] } };
  }
  get entries() {
    return this.orders.filter((o) => !o.reduceOnly);
  }
  get on() {
    return this.orders.filter((o) => o.status === "open");
  }
}

const mids: Record<string, string> = {};
/** Hyperliquid answering "too many requests": to its prices, to its lists of markets. */
const venueDown = { mids: false, markets: false };
/** What was asked of Hyperliquid, by kind. */
const venueAsked: string[] = [];
/** Candles by coin, as Hyperliquid sends them. */
const bars: Record<string, { t: number; c: number }[]> = {};
/** Hyperliquid, its own book and the one with stocks, metals and indices. */
/** The index perp's price. */
let index = "7000";
const venue = (body: any) => {
  const coins = body.dex === "xyz" ? { "xyz:GOLD": "3000", "xyz:SP500": index } : { ...mids };
  if (body.type === "allMids") return coins;
  if (body.type === "perpDexs") return [null, { name: "xyz" }];
  if (body.type === "candleSnapshot") return (bars[body.req.coin] ?? []).map((b) => ({ t: b.t, T: b.t + 14_399_999, s: body.req.coin, i: body.req.interval, o: String(b.c), h: String((b as { h?: number }).h ?? b.c), l: String((b as { l?: number }).l ?? b.c), c: String(b.c), v: "1", n: 1 }));
  return { universe: Object.keys(coins).map((name) => ({ name, szDecimals: 3, maxLeverage: 10 })) };
};

describe("propr live: the page's figures", () => {
  const t = (x: Partial<LiveTrade>) => ({ state: "done", filledAt: 1, qty: 2, stop: 95, ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: null, size: 2, risk: 10 }, ...x }) as LiveTrade;
  it("adds the closed trades up a point a day, and leaves the others out", () => {
    const day = (n: number) => Date.UTC(2026, 0, n);
    expect(liveCurve([t({ closedAt: day(2), pnl: -5 }), t({ closedAt: day(1), pnl: 20 }), t({ closedAt: day(2) + 1, pnl: 10 }), t({ filledAt: undefined, closedAt: day(3) }), t({ state: "open" })])).toEqual([
      { day: "2026-01-01", cumulativeR: 2, cumulativePnL: 20 },
      { day: "2026-01-02", cumulativeR: 2.5, cumulativePnL: 25 },
    ]);
  });
  it("says what a fill cost against the coach's entry, and holds the closed trades against the paper pilot's", () => {
    // In at 101 where he said 100, with 5 of risk: a fifth of an R worse. A short the other way round.
    expect(fillCost(t({ plan: { entry: 100, stop: 95 }, fill: 101 }))).toBeCloseTo(0.2);
    expect(fillCost(t({ plan: { entry: 100, stop: 105 }, fill: 101, ticket: { coin: "ABC", side: "short", entry: 100, stop: 105, target: null, size: 2, risk: 10 } }))).toBeCloseTo(-0.2);
    // A future quoted 50 above this market: his 100 is 50 here.
    expect(fillCost(t({ plan: { entry: 100, stop: 95 }, gap: 50, fill: 50.5 }))).toBeCloseTo(0.1);
    expect(fillCost(t({ plan: { entry: 100, stop: 95 } }))).toBeNull();
    const all = [t({ id: "a", plan: { entry: 100, stop: 95 }, fill: 101, pnl: 15, closedAt: 5 }), t({ id: "b", plan: { entry: 100, stop: 95 }, fill: 99.5, pnl: -10, closedAt: 6 }), t({ id: "c", state: "open", plan: { entry: 100, stop: 95 }, fill: 100 })];
    expect(fillTally(all, { a: { entry: 100, state: "done", r: 2 }, b: { entry: 100, state: "open" } })).toEqual({ n: 3, cost: expect.closeTo(0.0333, 3), both: 1, live: 1.5, paper: 2 });
  });
  it("counts no risk once the stop is past the entry", () => {
    expect(stopRisk(t({ state: "open" }))).toBe(10);
    expect(stopRisk(t({ state: "open", stop: 101 }))).toBe(0);
  });
  it("counts the risk of what is on now, not of the most the trade held", () => {
    // Half taken off: half the risk. Without the account's word, as before.
    expect(stopRisk(t({ state: "open" }), 1)).toBe(5);
    expect(stopRisk(t({ state: "open" }), undefined)).toBe(10);
  });
  it("knows what the owner pressed that has not happened yet, and asks sooner only then and only for a while", () => {
    const o = (x: Partial<LiveTrade>) => t({ id: "a", state: "open", took: [], sends: [], ...x });
    const d = (x: Partial<LiveTrade>, more: object = {}) => ({ on: true, trades: [o(x)], scale: {}, ...more });
    expect(livePending(d({}))).toBe(false);
    // A close asked for, a half asked off, an order on its way, his own stop not on the book yet.
    expect(livePending(d({ quit: true }))).toBe(true);
    expect(livePending(d({ cuts: [{ at: "x", pct: 50 }] }))).toBe(true);
    expect(cutWaits(o({ cuts: [{ at: "x", pct: 50 }] }))).toBe(true);
    expect(livePending(d({ cuts: [{ at: "x", pct: 50 }], took: ["x"] }))).toBe(false);
    expect(cutWaits(o({ cuts: [{ at: "x", pct: 50 }], took: ["x"] }))).toBe(false);
    // Taken, its order still on its way: not done yet. A close is not a part.
    const going = (closePosition: boolean) => o({ cuts: [{ at: "x", pct: 50 }], took: ["x"], sends: [{ orders: [{ type: "market", closePosition }], sent: 1 }] as never });
    expect([cutWaits(going(false)), cutWaits(going(true))]).toEqual([true, false]);
    // A press whose answer was lost is in the record once it shows there: the next press is another half.
    const lost = o({ cuts: [{ at: "x", pct: 50, key: "k1" }], took: ["x"] });
    expect([cutSeen(lost, "k1"), cutSeen(lost, "k2"), cutSeen(lost, null)]).toEqual([true, false, false]);
    // His stop as he typed it, the one in force rounded to the market's steps: nothing left to wait for.
    expect(livePending(d({ mine: { stop: 97.123456 }, stop: 97.12 }))).toBe(false);
    expect(livePending(d({ sends: [{ orders: [], sent: 1 }] as never }))).toBe(true);
    expect(livePending(d({ mine: { stop: 97 } }))).toBe(true);
    expect(livePending(d({ mine: { stop: 97 }, stop: 97 }))).toBe(false);
    // Another size asked for a resting order: pressed at once, pending until the order is sent again at it.
    expect(scaleWanted(o({ state: "resting" }), { a: 2 })).toBe(2);
    expect(scaleWanted(o({ state: "resting", scale: 2 }), {})).toBe(1);
    expect(scaleWanted(o({ state: "resting", scale: 2 }), undefined)).toBe(2);
    expect(livePending(d({ state: "resting" }, { scale: { a: 2 } }))).toBe(true);
    expect(livePending(d({ state: "resting", scale: 2 }, { scale: { a: 2 } }))).toBe(false);
    // Stopped: orders still resting are being taken back.
    expect(livePending(d({ state: "resting" }, { on: false }))).toBe(true);
    // Finished trades never wait for anything.
    expect(livePending(d({ state: "done", quit: true }))).toBe(false);
    // But one taken back for another size, for the moment before it is out again at it: the page keeps asking soon.
    expect(livePending(d({ state: "done", how: "resized", filledAt: undefined }))).toBe(true);
    expect(livePending(d({ state: "done", how: "resized" }))).toBe(false);
    expect(livePending(d({ state: "done", how: "the coach is out", filledAt: undefined }))).toBe(false);
    const now = 1_000_000;
    expect(livePollMs(d({ quit: true }), now - 5_000, now)).toBe(LIVE_SOON_MS);
    expect(livePollMs(d({}), now - 5_000, now)).toBe(LIVE_POLL_MS);
    expect(livePollMs(d({ quit: true }), now - LIVE_SOON_FOR_MS - 1, now)).toBe(LIVE_POLL_MS);
    expect(livePollMs(d({ quit: true }), 0, now)).toBe(LIVE_POLL_MS);
    expect(livePollMs(null, now, now)).toBe(LIVE_POLL_MS);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("propr live: against a stand-in for Propr", () => {
  let fake: FakePropr;
  let m: typeof import("../server/propr-live");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  let saveKey: (key: string) => Promise<{ status: number; body: any }>;
  let press: (what: string, id?: string, more?: object) => Promise<{ status: number; body: any }>;
  /** What the page is given. */
  let page: () => Promise<any>;
  const put = (t: CoachTrade) => store.set("trades", t.id, JSON.stringify(t), iso(Date.now()));
  const now = () => Date.now();
  const fresh = (x: Partial<CoachTrade> = {}) => call({ postedAt: iso(now() + 1500), ...x });
  const tick = () => m.proprLiveTick(now() + 2000);
  const doc = async () => (await m.readLive())!;

  beforeEach(async () => {
    vi.stubEnv("PROPR_API_KEY", "pk_test");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    fake = new FakePropr();
    Object.assign(mids, { ABC: "101", BTC: "101", ETH: "101", SOL: "101", XRP: "101" });
    Object.assign(venueDown, { mids: false, markets: false });
    venueAsked.length = 0;
    const answer = async (url: unknown, init?: any) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      let out: { status: number; json: unknown };
      if (String(url).includes("api.telegram.org")) fake.told.push(String(body.text));
      if (String(url).includes("propr.xyz")) {
        const u = new URL(String(url));
        const asked = { method: String(init?.method ?? "GET"), path: u.pathname.replace(/^\/v1/, ""), q: u.searchParams };
        fake.log.push(asked);
        if (fake.hold && (fake.holdOnly?.(asked.method) ?? true)) {
          fake.held++;
          await fake.hold;
        }
        const bad = fake.fail?.(asked.method, asked.path, asked.q);
        if (bad === "cut") throw new TypeError("fetch failed");
        if (bad) return new Response(JSON.stringify({ message: "no" }), { status: bad, headers: { "content-type": "application/json" } });
        out = fake.keys.includes(init?.headers?.["X-API-Key"]) ? fake.handle(String(url), init?.method ?? "GET", body) : { status: 401, json: { message: "unknown key" } };
        if (fake.down) throw new TypeError("fetch failed");
        if (fake.loseNext && init?.method === "POST") {
          fake.loseNext = false;
          throw new TypeError("fetch failed");
        }
        if (fake.loseRead && (init?.method ?? "GET") === "GET" && /\/(orders|positions|trades)\?/.test(String(url))) {
          fake.loseRead = false;
          throw new TypeError("fetch failed");
        }
      } else if (venueAsked.push(String(body.type))) out = (body.type === "allMids" ? venueDown.mids : venueDown.markets && body.type !== "candleSnapshot") ? { status: 429, json: null } : { status: 200, json: venue(body) };
      return new Response(JSON.stringify(out.json), { status: out.status, headers: { "content-type": "application/json" } });
    };
    vi.resetModules();
    vi.stubGlobal("fetch", answer);
    vi.doMock("undici", async (actual) => ({ ...(await actual<typeof import("undici")>()), fetch: answer }));
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    m = await import("../server/propr-live");
    m.setTestWait(1);
    m.setBegan(0);
    const posts: Record<string, (req: unknown, res: unknown) => Promise<void>> = {};
    m.registerProprLiveRoutes({ get: (p: string, h: (typeof posts)[string]) => (posts[`get ${p.split("/").pop()!}`] = h), post: (p: string, h: (typeof posts)[string]) => (posts[p.split("/").pop()!] = h) } as never);
    page = async () => (await to("get live")(undefined)).body;
    const to = (path: string) => async (body: unknown) => {
      const out = { status: 200, body: null as any };
      const res = { status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res), setHeader() {} };
      await posts[path]({ body }, res);
      return out;
    };
    press = (what, id, more) => to("live")({ do: what, id, ...more });
    saveKey = (key) => to("key")({ key });
  });
  /** The connections of the server a test ran: each test has its own, and Postgres takes only so many. */
  const hangUp = async () => void (await (await import("../server/db")).sql.end({ timeout: 1 }));
  afterEach(async () => {
    await hangUp();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock("undici");
    vi.resetModules();
  });
  const begin = async () => {
    expect((await press("test")).status).toBe(200);
    expect((await press("start")).status).toBe(200);
    fake.orders = [];
    fake.fills = [];
    fake.posts = 0;
    fake.positions = [];
  };

  it("places a call the same whether or not it is told that the account is Propr's", async () => {
    // server/coach-hl.ts asks the same question for another account: Propr's own answer must not depend on it.
    await begin();
    const { otherReader } = await import("../server/propr-other");
    const { marketOf } = await import("../server/propr-live");
    const mid = async (coin: string) => Number(mids[coin]);
    for (const testOther of [undefined, { at: "", state: "passed" as const, steps: [], fee: 0.0004 }]) {
      const d = { ...(await doc()), testOther };
      for (const c of [fresh(), fresh({ entry: 50, stop: 45 }), fresh({ instrument: "NOPE" }), fresh({ instrument: "SPX", entry: 6990, stop: 6950, target: 7100 }), fresh({ instrument: "GOLD", entry: 2990, stop: 2950, target: 3100 })]) {
        const own = { ...structuredClone(d) };
        const said = { ...structuredClone(d) };
        const usual = await m.placed(own, c, mid, otherReader(now()), now());
        expect(await m.placed(said, c, mid, otherReader(now()), now(), { market: (coin, p, fee) => marketOf(d.account!, coin, p, fee), other: m.otherOn(d) })).toEqual(usual);
        expect(said).toEqual(own);
        // Another account's answer is its own, and is not kept for Propr's.
        await m.placed(structuredClone(d), c, mid, otherReader(now()), now(), { market: async () => null, other: !testOther });
        expect(await m.placed(structuredClone(d), c, mid, otherReader(now()), now())).toEqual(usual);
      }
    }
  });
  it("will not start before its test passed, and the test leaves nothing behind", async () => {
    expect((await press("start")).body.message).toMatch(/test has to pass/);
    expect((await press("test")).status).toBe(200);
    expect((await doc()).test!.steps.map((s) => s.what)).toEqual(["Account found", "Account size read", "BTC is free", "Price read", "Order filled", "Stop attached", "Target attached", "Stop moved", "Closed", "Nothing left"]);
    expect(fake.on).toEqual([]);
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
    expect((await press("start")).status).toBe(200);
  });
  it("fails the test and closes the order when the stop did not attach", async () => {
    fake.attach = false;
    const r = await press("test");
    expect(r.body.message).toBe("Test failed: Stop attached");
    expect(fake.on).toEqual([]);
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
    expect((await press("start")).status).toBe(409);
  });
  it("saves its record on every pass with a position on, and the sheet does not count as changed by it", async () => {
    const { callSheetGen } = await import("../server/storage");
    await begin();
    // Levels are worked too, as on an account whose other markets passed their test: they are read from the calls.
    await store.set("meta", "pilotPrefs", JSON.stringify({ levelSources: ["coach-a"], instruments: ["NQ"] }), iso(NOW));
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), testOther: { at: iso(NOW), state: "passed", steps: [], fee: 0.00015 } }), iso(NOW));
    await put(fresh());
    await tick();
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    const listed: string[] = [];
    const list = store.list.bind(store);
    store.list = (c: string, since?: string) => (listed.push(c), list(c, since));
    const gen = callSheetGen.docs;
    const version = (await store.get("meta", "proprLive"))!.version;
    for (let i = 1; i <= 3; i++) {
      // The price moves between passes: the record holds it, so it is written again.
      Object.assign(fake.positions[0], { markPrice: String(101 + i), unrealizedPnl: String(2 * i) });
      await m.proprLiveTick(now() + 2000 + i * 20_000);
    }
    expect((await store.get("meta", "proprLive"))!.version).toBe(version + 3);
    expect((await doc()).positions?.[0]).toMatchObject({ mark: 104, pnl: 6 });
    // Nothing built once per change was thrown away: only the calls themselves were read, once a pass.
    expect(callSheetGen.docs).toBe(gen);
    expect(listed).toEqual(["trades", "trades", "trades"]);
    // A call that is saved still counts.
    await put(fresh({ id: "t2", instrument: "XRP" }));
    expect(callSheetGen.docs).toBe(gen + 1);
  });
  it("sends a call once, follows it in and out, and records the result", async () => {
    await begin();
    await put(fresh());
    await tick();
    await tick();
    expect(fake.entries).toHaveLength(1);
    expect(fake.on.map((o) => o.type)).toEqual(["limit", "stop_market", "take_profit_limit"]);
    fake.fill(fake.entries[0]);
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    await put(fresh({ status: "open", events: [{ at: iso(now() + 5000), kind: "stop", price: 100 }] as never, stopNow: 100 } as never));
    await m.proprLiveTick(now() + 10_000);
    await m.proprLiveTick(now() + 10_000);
    await m.proprLiveTick(now() + 10_000);
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["100"]);
    await put(fresh({ status: "win" }));
    for (let i = 0; i < 4; i++) await tick();
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ state: "done", how: "the coach is out", pnl: 2.8 });
    expect(fake.on).toEqual([]);
  });
  it("risks a share of the account's own size, wherever Propr says it, and does not guess one", async () => {
    fake.size = "25000";
    fake.phasesInList = false;
    await begin();
    await put(fresh());
    await tick();
    expect((await doc()).size).toBe(25000);
    const { risk } = (await doc()).trades[0].ticket;
    expect(risk).toBeGreaterThan(99);
    expect(risk).toBeLessThanOrEqual(100);
    await press("stop");
    for (let i = 0; i < 3; i++) await tick();
    fake.size = undefined;
    expect((await press("test")).body.message).toBe("Test failed: Account size read");
    expect((await press("start")).status).toBe(409);
  });
  it("does not send twice after a lost answer, arrived or not, nor from two servers", async () => {
    await begin();
    fake.loseNext = true;
    await put(fresh());
    await tick();
    await Promise.all([tick(), tick()]);
    expect(fake.entries).toHaveLength(1);
    expect((await doc()).trades[0].sends).toEqual([]);
  });
  it("acts on the record as the database has it, not as this server remembers it, when another server wrote it", async () => {
    // A deploy: the old server and the new one take turns at the lock for a minute. Each kept its own copy of the record.
    const { sql } = await import("../server/db");
    const inDb = async () => JSON.parse((await sql<{ body: string }[]>`SELECT body FROM call_sheet_docs WHERE collection = 'meta' AND id = 'proprLive'`)[0].body);
    const byOther = (d: object) => sql`UPDATE call_sheet_docs SET body = ${JSON.stringify(d)}, version = version + 1 WHERE collection = 'meta' AND id = 'proprLive'`;
    await begin();
    await put(fresh());
    await tick();
    const taken = await inDb();
    const first = fake.entries[0].intentId;
    expect(taken.trades).toHaveLength(1);
    // This server remembers the record from before the call was taken; the other one took it, and Propr's list does not show the order yet.
    await store.set("meta", "proprLive", JSON.stringify({ ...taken, trades: [], decisions: [] }), iso(now()));
    await byOther(taken);
    fake.orders = [];
    await tick();
    // The same order again under the same id, which Propr takes as one: not a second order for the call.
    expect(fake.entries.map((o) => o.intentId)).toEqual([first]);
    expect((await inDb()).trades.map((t: LiveTrade) => [t.id, t.at])).toEqual([[taken.trades[0].id, taken.trades[0].at]]);
    // The owner's Stop, answered by the other server: this one does not write it back to on, nor trade on.
    await byOther({ ...(await inDb()), on: false });
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    expect((await inDb()).on).toBe(false);
    expect(fake.entries.some((o) => o.base === "ETH")).toBe(false);
    // And a button pressed on this server changes the record as it is, not as it was remembered.
    await byOther({ ...(await inDb()), size: 4321 });
    expect((await press("stop")).status).toBe(200);
    expect((await inDb()).size).toBe(4321);
  });
  it("reads the account's lists once a pass, however many trades run", async () => {
    await begin();
    for (const [id, instrument] of [["t1", "ABC"], ["t2", "ETH"], ["t3", "SOL"]]) await put(fresh({ id, instrument }));
    // A fourth on a coin already taken: kept out for now, and looked at again on every pass.
    await put(fresh({ id: "t4", instrument: "ABC", entry: 99 }));
    await tick();
    await tick();
    expect(fake.entries).toHaveLength(3);
    fake.reads = [];
    await tick();
    expect(fake.reads.sort()).toEqual(["orders", "positions", "trades"]);
    // And still each trade's own orders: one filled is seen as on, the others left resting.
    fake.fill(fake.entries[1]);
    await tick();
    expect((await doc()).trades.map((t) => t.state).sort()).toEqual(["open", "resting", "resting"]);
  });
  it("asks once more for a list whose answer was lost", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.loseRead = true;
    await tick();
    expect(fake.loseRead).toBe(false);
    expect((await doc()).trades[0].state).toBe("open");
  });
  it("manages a trade on an account with more than forty pages of fills", async () => {
    await begin();
    await put(fresh());
    await tick();
    for (let i = 0; i < 90; i++) fake.fills.unshift({ tradeId: `old${i}`, positionId: "old", base: "XRP", realizedPnl: "0", fee: "0", executedAt: iso(Date.now()) } as never);
    fake.fill(fake.entries[0]);
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    expect((await press("close", "t1")).status).toBe(200);
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).trades[0].state).toBe("done");
  });
  it("does not walk a long order list again for every trade being closed", async () => {
    await begin();
    for (const [id, instrument] of [["t1", "ABC"], ["t2", "ETH"], ["t3", "SOL"]]) await put(fresh({ id, instrument }));
    await tick();
    for (const o of [...fake.entries]) fake.fill(o);
    await tick();
    for (let i = 0; i < 1100; i++) fake.orders.push(order({ orderId: `old${i}`, intentId: `old${i}`, base: "XRP", status: "filled" }));
    fake.pageRows = 100;
    for (const id of ["t1", "t2", "t3"]) expect((await press("close", id)).status).toBe(200);
    fake.log = [];
    await tick();
    const whole = fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders") && !r.q.get("base"));
    // Once for the trades, and once for the book as it is after them.
    expect(whole.filter((r) => !Number(r.q.get("offset"))).length).toBeLessThanOrEqual(2);
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades.map((t) => t.state)).toEqual(["done", "done", "done"]);
  });
  it("still manages a coin's trade when the account's whole order list is too long to read", async () => {
    await begin();
    // Said at the same time: the newest is sent first, so a second ticking over between the two would swap them.
    const postedAt = iso(now() + 1500);
    await put(fresh({ postedAt }));
    await put(fresh({ id: "t2", instrument: "ETH", postedAt }));
    await tick();
    for (const o of fake.entries) fake.fill(o);
    await tick();
    expect((await doc()).trades.map((t) => t.state)).toEqual(["open", "open"]);
    // Nine hundred finished orders of another coin, two to a page: more than the four hundred pages the reader walks.
    for (let i = 0; i < 900; i++) fake.orders.push(order({ orderId: `old${i}`, intentId: `old${i}`, base: "XRP", status: "filled" }));
    expect((await press("close", "t1")).status).toBe(200);
    fake.log = [];
    await m.proprLiveTick(now() + 10_000);
    // The whole list is walked once in a pass, not once more for every trade: it is no shorter the second time.
    expect(fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders") && !r.q.get("base")).length).toBeLessThanOrEqual(400);
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 10_000);
    expect(fake.positions.map((p) => [p.base, Number(p.quantity) > 0])).toEqual([["ABC", false], ["ETH", true]]);
    expect((await doc()).trades.map((t) => [t.id, t.state, t.how])).toEqual([["t2", "open", undefined], ["t1", "done", "closed by you"]]);
    // The other one keeps its stop.
    expect(fake.on.filter((o) => o.base === "ETH" && o.type === "stop_market")).toHaveLength(1);
  });
  it("counts a pass in which no running trade's orders could be read as one that failed", async () => {
    await begin();
    await put(fresh());
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    await tick();
    expect(fake.on).toHaveLength(6);
    // One coin's orders still read: the pass did its work.
    fake.fail = (method, path, q) => (method === "GET" && path.endsWith("/orders") && q.get("base") !== "ETH" ? 500 : null);
    await expect(tick()).resolves.toBe(true);
    // None read: the pass failed, and nothing was touched.
    fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
    await expect(tick()).rejects.toThrow(/orders could not be read/);
    expect(fake.on).toHaveLength(6);
    expect((await doc()).trades.map((t) => t.state)).toEqual(["resting", "resting"]);
    fake.fail = null;
    await expect(tick()).resolves.toBe(true);
  });
  it("tells the owner once after five minutes of passes that could read no running trade's orders", async () => {
    await begin();
    await put(fresh());
    await tick();
    await tick();
    const told = vi.spyOn(await import("../server/telegram"), "sendTelegram").mockResolvedValue(true);
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = () => said.mock.calls.filter((c) => /^\[propr-live\] (?!ABC)/.test(String(c[0]))).length;
    const alerts = () => told.mock.calls.filter((c) => /cannot be read for five minutes/.test(String(c[0]))).length;
    fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      m.startProprLive(20_000);
      for (let i = 1; i <= 16; i++) {
        vi.advanceTimersByTime(20_000);
        // The pass runs on the real clock: waited for until it has been written down as failed.
        for (let waited = 0; failed() < i && waited < 400; waited++) await new Promise((r) => setTimeout(r, 5));
        expect(failed()).toBe(i);
        expect(alerts()).toBe(i < 15 ? 0 : 1);
      }
    } finally {
      vi.useRealTimers();
      said.mockRestore();
      told.mockRestore();
    }
    expect(fake.on).toHaveLength(3);
  });
  it("does not read the fills a second time in the pass a trade ends in", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    // Stopped out on Propr: the position is gone, and after three passes without it the trade has ended.
    const stop = fake.on.find((o) => o.type === "stop_market")!;
    fake.fill({ ...stop, closePosition: true });
    for (const o of fake.on) o.status = "cancelled";
    fake.positions = [];
    await tick();
    await tick();
    fake.reads = [];
    await tick();
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ state: "done", how: "stop or target" });
    // Its result is of its own fills, fees taken off: one closing fill of 3, two fees of 0.1.
    expect(t.pnl).toBe(2.8);
    expect(fake.reads.filter((r) => r === "trades")).toHaveLength(1);
  });
  it("reads the orders again for the next trade once the pass has cancelled or sent one", async () => {
    await begin();
    await put(fresh());
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    await tick();
    const [first, second] = (await doc()).trades;
    expect([first.state, second.state]).toEqual(["resting", "resting"]);
    expect((await press("close", first.id)).status).toBe(200);
    // While the first one's order is being cancelled, the second one's fills at Propr.
    let cancels = 0;
    fake.fail = (method, path) => {
      if (method === "POST" && path.endsWith("/cancel") && !cancels++) fake.fill(fake.entries.find((o) => o.base === second.ticket.coin));
      return null;
    };
    fake.log = [];
    await m.proprLiveTick(now() + 10_000);
    expect(cancels).toBeGreaterThan(0);
    // The list was read before the cancel and again after it, and the second trade was looked at on the later one.
    expect(fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders") && !Number(r.q.get("offset"))).length).toBeGreaterThanOrEqual(2);
    expect((await doc()).trades.find((t) => t.id === second.id)!.state).toBe("open");
  });
  it("looks at each trade with its own coin's orders only: another coin's stop does not count as this one's", async () => {
    await begin();
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    expect(fake.on.filter((o) => o.base === "ETH" && o.type === "stop_market")).toHaveLength(1);
    // A second trade whose stop Propr keeps refusing, while the first one's stop is on the book.
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries.find((o) => o.base === "ABC"));
    fake.refuse = (o) => o.type === "stop_market" && o.base === "ABC";
    for (let i = 0; i < 9; i++) await tick();
    expect(fake.positions.map((p) => [p.base, Number(p.quantity) > 0])).toEqual([["ETH", true], ["ABC", false]]);
  });
  it("tests that two longs of a coin each keep a stop and are told apart, and leaves nothing behind", async () => {
    expect((await press("testBoth")).body.message).toMatch(/first test has to pass/);
    await begin();
    // Not on a coin that has something on it.
    fake.positions = [pos({ positionId: "P0", base: "SOL" })];
    fake.fills = [];
    expect((await press("testBoth")).status).toBe(200);
    const t = (await doc()).testBoth!;
    expect([t.state, t.coin]).toEqual(["passed", "XRP"]);
    expect(t.steps.map((s) => s.what)).toEqual(["A coin is free", "Price read", "Long filled", "Second long added", "Two stops, each for its own size", "Each stop is told by its side", "One that waits leaves what is on alone", "It is taken back", "Position read", "One closed, the other untouched",
      "Each order says what it filled", "The other keeps its stop", "Closed whole", "Nothing left"]);
    expect(fake.on).toEqual([]);
    expect(fake.positions.filter((p) => p.quantity !== "0").map((p) => p.base)).toEqual(["SOL"]);
  });
  it("fails that test, and closes what it opened, on an account that closes both for one", async () => {
    await begin();
    const fill = fake.fill.bind(fake);
    fake.fill = (o: any) => {
      fill(o);
      if (o.reduceOnly) for (const p of fake.positions.filter((x) => x.base === o.base)) p.quantity = "0";
    };
    expect((await press("testBoth")).body.message).toBe("Test failed: One closed, the other untouched");
    expect(fake.on).toEqual([]);
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
  });
  it("sends no trade against one on the same coin, tested or not, and sends it once that one is over", async () => {
    await begin();
    expect((await press("testBoth")).status).toBe(200);
    await put(fresh());
    await tick();
    fake.fill(fake.entries.find((o) => o.base === "ABC")!);
    await put(fresh({ id: "t2", source: "coach-b", side: "short", entry: 104, stop: 109, target: 90 }));
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades.map((t) => t.id)).toEqual(["t1"]);
    expect((await doc()).waiting!.map((w) => w.cond)).toEqual(["opposes the long on ABC"]);
    await put(fresh({ status: "win" }));
    for (let i = 0; i < 6; i++) await tick();
    expect((await doc()).trades.map((t) => [t.id, t.state])).toEqual([["t2", "resting"], ["t1", "done"]]);
  });
  it("still finds an order of that test whose answer was lost and which shows and fills only later", async () => {
    await begin();
    m.setTestWait(40);
    const fill = fake.fill.bind(fake);
    fake.fill = (o: any) => void (o.closePosition ? fill(o) : setTimeout(() => fill(o), 70));
    fake.late = 70;
    fake.loseNext = true;
    const r = await press("testBoth");
    expect(r.body.message).toMatch(/did not answer/);
    await new Promise((x) => setTimeout(x, 150));
    expect(fake.fills.length).toBeGreaterThan(1);
    expect(fake.on).toEqual([]);
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
  });
  it("takes back an order of that test that shows only minutes after it failed, and says once that one has filled", async () => {
    await begin();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    fake.swallow = () => true;
    expect((await press("testBoth")).body.message).toBe("Test failed: Long filled");
    fake.swallow = null;
    const t = (await doc()).testBoth!;
    const at = (id: string, name: string, x: object = {}) => ({ ...order(), orderId: id, intentId: m.idOf("acc", t.ms!, "test both", `${name} entry`), base: t.coin!, price: "50", ...x });
    // Somebody's own order on that coin is not the test's.
    const own = at("X1", "a", { intentId: "01HZZZZZZZZZZZZZZZZZZZZZZZ" });
    const late = at("L1", "a");
    fake.orders.push(own, late);
    await tick();
    expect([own.status, late.status]).toEqual(["open", "cancelled"]);
    // Filled into the owner's own position: not sold for it.
    fake.positions.push(pos({ positionId: "H", base: t.coin!, quantity: "5" }));
    fake.orders.push(at("L2", "c", { status: "filled", cumulativeQuantity: "2", positionId: "H" }));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.positions[0].quantity).toBe("5");
    expect((await doc()).testBoth!.told).toBe(true);
  });
  it("knows a trade's stop and target by what they do, whatever else Propr says of them", async () => {
    await begin();
    for (const [id, side, entry, stop, target] of [["t1", "long", 100, 95, 115], ["t2", "short", 102, 107, 90]] as const) {
      fake.orders = [];
      fake.positions = [];
      await put(fresh({ id, side, entry, stop, target }));
      await tick();
      const e = fake.entries[0];
      // As if Propr had made them itself, and with the wrong word on whether they only take off.
      for (const o of fake.orders.filter((x) => x !== e)) Object.assign(o, { intentId: `px-${o.orderId}`, reduceOnly: false, positionSide: o.side === "buy" ? "long" : "short" });
      fake.fill(e);
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 2000 + i * 200_000);
      expect(fake.on.map((o) => o.type).sort()).toEqual(["stop_market", "take_profit_limit"]);
      await put(fresh({ id, side, entry, stop, target, status: "win" }));
      for (let i = 0; i < 6; i++) await tick();
      expect((await doc()).trades.find((t) => t.id === id)!.state).toBe("done");
      expect(fake.on).toEqual([]);
    }
  });
  it("lets an order wait until its call's own time, a week or not, and sends it again when that was given later", async () => {
    await begin();
    const week = { postedAt: iso(now() - 8 * 86_400_000) };
    const good = { ...week, expiresAt: iso(now() + 5 * 86_400_000) };
    const out = () => fake.entries.filter((o) => o.base === "ABC" && o.status === "open");
    // Without candles it is not known whether the move is over.
    await put(fresh(good));
    await tick();
    expect(out()).toHaveLength(0);
    bars.ABC = [{ t: now() - 5 * 86_400_000, c: 104 }, { t: now() - 86_400_000, c: 101 }];
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 70_000);
    expect(out()).toHaveLength(1);
    expect(fake.entries.filter((o) => o.base === "ABC")).toHaveLength(1);
    // No time of its own: a week.
    await put(fresh(week));
    for (let i = 0; i < 3; i++) await tick();
    expect(out()).toHaveLength(0);
    expect((await doc()).trades.map((t) => [t.state, t.how])).toEqual([["done", "not filled in time"]]);
    await put(fresh({ ...good, expiresAt: iso(now() - 1000) }));
    for (let i = 0; i < 3; i++) await tick();
    expect(out()).toHaveLength(0);
    await put(fresh(good));
    for (let i = 0; i < 3; i++) await tick();
    expect(out()).toHaveLength(1);
    expect((await doc()).trades.map((t) => t.state)).toEqual(["resting"]);
    // Taken back by the owner's hand, or one that filled in part first, does not return for this, its decision kept or not.
    const d = await doc();
    fake.orders = [];
    for (const x of [{ quit: true }, { filledAt: now() }])
      for (const decisions of [d.decisions, []]) {
        await store.set("meta", "proprLive", JSON.stringify({ ...d, decisions, trades: d.trades.map((t) => ({ ...t, state: "done", how: "not filled in time", closedAt: now(), sends: [], ...x })) }), iso(Date.now()));
        for (let i = 0; i < 3; i++) await tick();
        expect(out()).toHaveLength(0);
      }
  });
  it("goes in with a coach who gets in on a plan older than a week", async () => {
    await begin();
    const plan = { postedAt: iso(now() - 9 * 86_400_000), openedAt: iso(now() - 9 * 86_400_000), expiresAt: iso(now() + 9 * 86_400_000) };
    bars.ABC = [{ t: now() - 86_400_000, c: 104 }];
    await put(fresh(plan));
    await tick();
    const first = fake.entries.find((o) => o.base === "ABC")!;
    expect(first.status).toBe("open");
    await put(fresh({ ...plan, status: "open" }));
    for (const s of [0, 70, 90, 110]) await m.proprLiveTick(now() + 2000 + s * 1000);
    expect(first.status).toBe("cancelled");
    expect((await doc()).trades[0]).toMatchObject({ id: "t1", ticket: { market: true } });
  });
  it("judges a plan older than a week anew from when its entry or stop was changed", async () => {
    await begin();
    const old = { postedAt: iso(now() - 20 * 86_400_000), expiresAt: iso(now() + 30 * 86_400_000) };
    bars.ABC = [{ t: now() - 12 * 86_400_000, c: 104 }, { t: now() - 10 * 86_400_000, c: 99 }, { t: now() - 8 * 86_400_000, c: 94 }, { t: now() - 60_000, c: 104 }];
    mids.ABC = "140";
    await put(fresh({ ...old, target: 170, stop: 92 }));
    await tick();
    mids.ABC = "101";
    await put(fresh({ ...old, target: 170 }));
    await tick();
    expect((await doc()).planAs?.t1).toMatchObject({ as: "long 100 95" });
    // Nothing but the candles after the change counts.
    bars.ABC.push({ t: now() + 60_000, c: 104 });
    await m.proprLiveTick(now() + 120_000);
    expect(fake.entries.filter((o) => o.base === "ABC" && o.status === "open")).toHaveLength(1);
  });
  it("holds the candles of a pause against a plan changed in it", async () => {
    await begin();
    const old = { postedAt: iso(now() - 20 * 86_400_000), expiresAt: iso(now() + 30 * 86_400_000), target: 170 };
    bars.ABC = [{ t: now() - 3 * 86_400_000, c: 104 }, { t: now() - 2 * 86_400_000, c: 99 }, { t: now() - 86_400_000, c: 94 }, { t: now() - 60_000, c: 101 }];
    mids.ABC = "140";
    await put(fresh({ ...old, stop: 92 }));
    await tick();
    // Nobody looked for four days.
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), lookedAt: now() - 4 * 86_400_000 }), iso(Date.now()));
    mids.ABC = "101";
    await put(fresh(old));
    await tick();
    expect(fake.entries.filter((o) => o.base === "ABC")).toEqual([]);
    expect((await doc()).decisions.find((x) => x.id === "t1")).toMatchObject({ ticket: null, why: "price has been to the stop" });
  });
  it("does not send a plan older than a week whose move is over, whatever the paper pilot saw", async () => {
    await begin();
    const old = { postedAt: iso(now() - 20 * 86_400_000), expiresAt: iso(now() + 30 * 86_400_000) };
    const at = (d: number, c: number) => ({ t: now() - d * 86_400_000, c });
    bars.ABC = [at(15, 104), at(10, 99), at(8, 90), at(1, 103)];
    bars.ETH = [at(15, 104), at(10, 99), at(8, 118), at(1, 103)];
    await put(fresh(old));
    await put(fresh({ ...old, id: "t2", instrument: "ETH" }));
    await put(fresh({ ...old, id: "t3", instrument: "SOL", trigger: "daily close above 120", triggerPrice: 120, triggerDir: "above" } as never));
    // Its condition was met before the move that ended it.
    bars.XRP = [at(15, 104), at(10, 99), at(8, 90), at(1, 103)];
    await put(fresh({ ...old, id: "t4", instrument: "XRP", triggerPrice: 100.5, triggerDir: "above" } as never));
    // Given before the candles go back to.
    bars.BTC = [at(40, 104), at(1, 103)];
    await put(fresh({ ...old, id: "t5", instrument: "BTC", postedAt: iso(now() - 55 * 86_400_000) }));
    await store.set("meta", "pilot", JSON.stringify({ positions: [{ id: "t3", state: "done", filledAt: 1, via: "trigger" }] }), iso(Date.now()));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.entries.filter((o) => ["ABC", "ETH", "SOL", "XRP", "BTC"].includes(o.base) && o.status === "open")).toEqual([]);
    const d = await doc();
    expect(d.decisions.find((x) => x.id === "t1")).toMatchObject({ ticket: null, why: "price has been to the stop" });
    expect(d.decisions.find((x) => x.id === "t2")).toMatchObject({ ticket: null, why: "price has been to the target" });
    expect(d.decisions.find((x) => x.id === "t4")).toMatchObject({ ticket: null, why: "price has been to the stop" });
    expect(d.decisions.find((x) => x.id === "t5")).toMatchObject({ ticket: null, why: "seen too late" });
    expect(d.triggered?.t3).toBeUndefined();
  });
  it("does not take the word of that test for another account", async () => {
    await begin();
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), on: false, account: "old", testBoth: { at: iso(NOW), state: "passed", steps: [] } }), iso(NOW));
    expect((await press("test")).status).toBe(200);
    expect((await doc()).testBoth).toBeUndefined();
  });
  it("clears the coin of that test when the server died in it", async () => {
    await begin();
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), testBoth: { at: iso(NOW), state: "running", steps: [], coin: "XRP" } }), iso(NOW));
    fake.positions = [pos({ positionId: "P1", base: "XRP" }), pos({ positionId: "P2", base: "XRP", positionSide: "short" })];
    await tick();
    expect((await doc()).testBoth!.state).toBe("failed");
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
    // And says so where it cannot.
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), testBoth: { at: iso(NOW), state: "running", steps: [], coin: "XRP" } }), iso(NOW));
    fake.positions = [pos({ positionId: "P1", base: "XRP" })];
    fake.refuse = (o) => o.type === "market";
    await tick();
    expect((await doc()).testBoth!.steps.at(-1)!.what).toBe("XRP is still on the account");
  });
  describe("with two longs of one coin", () => {
    /** ABC long from 100 (stop 95, target 115) and another coach's from 98 (stop 92, target 120). */
    const second = (x: Partial<CoachTrade> = {}) => fresh({ id: "t2", source: "coach-b", entry: 98, stop: 92, target: 120, ...x });
    const ready = async () => {
      await begin();
      expect((await press("testBoth")).status).toBe(200);
      fake.orders = [];
      fake.positions = [];
      fake.fills = [];
    };
    for (const [what, tested, lone] of [
      ["a short, which would close that long", true, { side: "short", entry: 104, stop: 109, target: 90 }],
      ["a short where the coin takes one", false, { side: "short", entry: 104, stop: 109, target: 90 }],
      ["another long", true, { side: "long", entry: 98, stop: 92, target: 120 }],
    ] as const)
      it(`takes back an order of its own that lost its record beside a long: ${what}`, async () => {
        if (tested) await ready();
        else await begin();
        await put(fresh({ id: "t2", source: "coach-b", ...lone }));
        await tick();
        const lost = fake.orders.filter((o) => o.base === "ABC");
        const stray = lost.find((o) => o.type === "limit" && Number(o.price) === lone.entry)!;
        expect(stray.status).toBe("open");
        // Out of the record and, for now, out of sight, so that the long goes out.
        fake.orders = fake.orders.filter((o) => o.base !== "ABC");
        const d = await doc();
        await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: d.trades.filter((t) => t.id !== "t2"), decisions: d.decisions.filter((x) => x.id !== "t2") }), iso(Date.now()));
        await put(fresh({ id: "t2", source: "coach-b", ...lone, own: { hold: true } } as never));
        await put(fresh());
        await tick();
        const long = fake.entries.find((o) => o.base === "ABC" && o.price === "100")!;
        fake.fill(long);
        await tick();
        fake.orders.push(...lost);
        await m.proprLiveTick(now() + 200_000);
        expect(stray.status).toBe("cancelled");
        expect(fake.on.some((o) => o.base === "ABC" && o.type === "stop_market" && o.side === "sell")).toBe(true);
      });
    const of = async (id: string) => (await doc()).trades.find((t) => t.id === id)!;
    const entryAt = (px: string) => fake.entries.find((o) => o.price === px)!;
    const held = () => Number(fake.positions.find((p) => p.base === "ABC")!.quantity);
    /** Both filled: what each holds. */
    const two = async () => {
      await ready();
      await put(fresh());
      await tick();
      await put(second());
      await tick();
      await tick();
      fake.fill(entryAt("100"));
      fake.fill(entryAt("98"));
      await tick();
      await tick();
      const [a, b] = [Number(entryAt("100").quantity), Number(entryAt("98").quantity)];
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["open", "open"]);
      expect(held()).toBeCloseTo(a + b, 6);
      return { a, b };
    };
    it("sends the second beside the first, on or resting, and only once the account was seen to tell them apart", async () => {
      await begin();
      await put(fresh());
      await tick();
      await put(second());
      await tick();
      expect((await doc()).waiting!.map((w) => w.cond)).toEqual(["already long ABC"]);
      const d = await doc();
      // One that passed before it looked at what each order says is not enough.
      await store.set("meta", "proprLive", JSON.stringify({ ...d, testBoth: { at: iso(NOW), state: "passed", steps: [] } }), iso(Date.now()));
      await tick();
      expect((await doc()).waiting!.map((w) => w.cond)).toEqual(["already long ABC"]);
      expect((await press("testBoth")).status).toBe(200);
      fake.fill(entryAt("100"));
      await tick();
      await tick();
      expect(entryAt("98")).toBeTruthy();
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["open", "resting"]);
      expect((await doc()).trades.every((t) => t.shared)).toBe(true);
      // The one that rests is not taken for filled because the coin is held.
      for (let i = 0; i < 4; i++) await tick();
      expect((await of("t2")).state).toBe("resting");
    });
    describe("one of them with two targets", () => {
      let at = 0;
      const go = async (n = 1) => {
        for (let i = 0; i < n; i++) await m.proprLiveTick(now() + (at += 21_000));
      };
      const held = () => Number(fake.positions.find((p) => p.base === "ABC")?.quantity ?? 0);
      const covered = () => fake.on.filter((o) => o.type === "stop_market").reduce((x, o) => x + Number(o.quantity), 0);
      /** Both on, price at the first's first target. How much each holds. */
      const both = async (): Promise<[number, number]> => {
        at = 0;
        await ready();
        await put(fresh({ source: "haven-loma", target: 115, targets: [115, 140], own: { hold: false } } as never));
        await tick();
        await put(second({ target: 130 }));
        await tick();
        await tick();
        fake.fill(entryAt("100"));
        await go(2);
        fake.fill(entryAt("98"));
        await go(3);
        fake.positions[0].markPrice = "115.5";
        fake.mark = 115.5;
        return [Number(entryAt("100").quantity), Number(entryAt("98").quantity)];
      };
      it("sells half of that one and leaves the other alone", async () => {
        const [a, b] = await both();
        await go(8);
        expect(held()).toBeCloseTo(a / 2 + b, 1);
        expect(covered()).toBeCloseTo(held(), 6);
        const t = await of("t1");
        expect(t).toMatchObject({ took: ["first target"], stop: t.even });
        expect((await of("t2")).stop).toBe(92);
      });
      it("gives up a half refused three times, with every stop and target back", async () => {
        const [a, b] = await both();
        fake.refuse = (o) => o.type === "market";
        await go(12);
        expect(held()).toBeCloseTo(a + b, 6);
        expect(covered()).toBeCloseTo(a + b, 6);
        expect(await of("t1")).toMatchObject({ took: [], firstNo: 3, state: "open" });
      });
      it("counts a sale that went through with its answer lost as its own, once", async () => {
        const [a, b] = await both();
        let n = 0;
        fake.refuse = (o) => {
          if (o.type !== "market") return false;
          if (!n++) fake.positions[0].quantity = String(held() - Number(o.quantity));
          return true;
        };
        await go(10);
        expect(n).toBe(1);
        expect(held()).toBeCloseTo(a / 2 + b, 1);
        expect((await of("t1")).took).toEqual(["first target"]);
        expect((await of("t2")).off ?? 0).toBe(0);
      });
      it("ends it when the whole position goes while a refused half is held", async () => {
        await both();
        fake.refuse = (o) => o.type === "market";
        await go(1);
        fake.positions = [];
        for (const o of fake.on) o.status = "cancelled";
        await go(10);
        expect((await of("t1")).state).toBe("done");
      });
    });
    it("keeps out the same coach's plan told again, a level, and one beside what the owner opened himself", async () => {
      await ready();
      await put(fresh());
      await tick();
      await put(second({ source: fresh().source, entry: 100.5, stop: 95.2 }));
      await tick();
      expect((await doc()).waiting!.map((w) => w.cond)).toEqual(["already long ABC"]);
      await put(second());
      fake.fill(entryAt("100"));
      fake.positions[0].quantity = String(held() + 1);
      await tick();
      await tick();
      expect((await doc()).waiting!.map((w) => w.cond)).toEqual(["already long ABC"]);
    });
    it("closes one for what it holds, and leaves the other its size, stop and target", async () => {
      const { a, b } = await two();
      await put(second({ status: "closed" }));
      for (let i = 0; i < 4; i++) await tick();
      const t2 = await of("t2");
      expect(t2.state).toBe("done");
      // In at 98, out at 101: by its own entry, not the average of the two. Two fills, a tenth each.
      expect(t2.pnl).toBeCloseTo((101 - 98) * b - 0.2, 2);
      expect((await of("t1")).state).toBe("open");
      expect(held()).toBeCloseTo(a, 6);
      expect(fake.orders.filter((o) => o.type === "market" && o.base === "ABC").map((o) => [Number(o.quantity), o.closePosition])).toEqual([[b, false]]);
      expect(fake.on.map((o) => [o.type, Number(o.triggerPrice), Number(o.quantity)]).sort()).toEqual([["stop_market", 95, a], ["take_profit_limit", 115, a]]);
      // The last one of the two still goes by its own.
      await put(fresh({ status: "win" }));
      for (let i = 0; i < 4; i++) await tick();
      expect((await of("t1")).state).toBe("done");
      expect(held()).toBe(0);
      expect(fake.on).toEqual([]);
    });
    it("sees one stopped, takes its target off at once, and sells nothing of the other", async () => {
      const { a, b } = await two();
      fake.fill(fake.on.find((o) => o.type === "stop_market" && Number(o.triggerPrice) === 95));
      await tick();
      expect(fake.on.some((o) => Number(o.triggerPrice) === 115)).toBe(false);
      await tick();
      const t1 = await of("t1");
      expect([t1.state, t1.how]).toEqual(["done", "stop or target"]);
      expect(t1.pnl).toBeCloseTo((95 - 100) * a - 0.2, 1);
      for (let i = 0; i < 4; i++) await tick();
      expect((await of("t2")).state).toBe("open");
      expect(held()).toBeCloseTo(b, 6);
      expect(fake.orders.some((o) => o.type === "market" && o.base === "ABC")).toBe(false);
    });
    it("takes half of one off, and puts its stop and target again for what is left", async () => {
      const { a, b } = await two();
      expect((await press("cut", "t1", { pct: 50 })).status).toBe(200);
      for (let i = 0; i < 6; i++) await tick();
      const half = Number(fake.orders.find((o) => o.type === "market" && o.base === "ABC")!.quantity);
      expect(half).toBeCloseTo(a / 2, 2);
      expect(held()).toBeCloseTo(a - half + b, 6);
      const its = (px: number) => fake.on.filter((o) => Number(o.triggerPrice) === px).map((o) => Number(o.quantity));
      expect(its(95)).toEqual([expect.closeTo(a - half, 6)]);
      expect(its(115)).toEqual([expect.closeTo(a - half, 6)]);
      expect([its(92), its(120)]).toEqual([[b], [b]]);
    });
    it("moves the stop of one alone", async () => {
      const { a, b } = await two();
      expect((await press("edit", "t2", { stop: 97 })).status).toBe(200);
      for (let i = 0; i < 4; i++) await tick();
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => [Number(o.triggerPrice), Number(o.quantity)]).sort()).toEqual([[95, a], [97, b]]);
    });
    it("never sells twice when Propr lists a sale late, or never", async () => {
      const { a, b } = await two();
      // Taken, carried out and not listed: the position is smaller, no order says why.
      fake.swallow = (o) => o.type === "market" && ((fake.positions[0].quantity = String(held() - Number(fake.posted.has(o.intentId) ? 0 : o.quantity))), fake.posted.add(o.intentId), true);
      await put(fresh({ status: "win" }));
      for (let i = 0; i < 12; i++) await tick();
      expect(fake.posted.size).toBe(1);
      expect(held()).toBeCloseTo(b, 6);
      expect((await of("t1")).state).toBe("done");
      expect((await of("t2")).state).toBe("open");
      expect(fake.on.map((o) => [Number(o.triggerPrice), Number(o.quantity)]).sort()).toEqual([[120, b], [92, b]]);
      expect(a).toBeGreaterThan(0);
    });
    it("ends one whose sale never shows when it was all that was held, the other still waiting", async () => {
      await ready();
      await put(fresh());
      await tick();
      await put(second());
      await tick();
      await tick();
      fake.fill(entryAt("100"));
      await tick();
      await tick();
      fake.swallow = (o) => o.type === "market" && ((fake.positions[0].quantity = "0"), true);
      await put(fresh({ status: "win" }));
      for (let i = 0; i < 12; i++) await tick();
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "resting"]);
      expect(fake.on.map((o) => o.type).sort()).toEqual(["limit", "stop_market", "take_profit_limit"]);
      fake.swallow = null;
      fake.fill(entryAt("98"));
      await tick();
      await tick();
      expect((await of("t2")).state).toBe("open");
      expect(fake.on.map((o) => Number(o.triggerPrice)).sort()).toEqual([120, 92]);
    });
    it("counts what the owner sold in Propr's app from the newest, once it is sure", async () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
      const { a, b } = await two();
      fake.positions[0].quantity = String(held() - 0.2);
      await tick();
      await tick();
      expect(fake.on.find((o) => Number(o.triggerPrice) === 92)!.quantity).toBe(String(b));
      for (let i = 0; i < 10; i++) await tick();
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => [Number(o.triggerPrice), Number(o.quantity)]).sort()).toEqual([[92, expect.closeTo(b - 0.2, 6)], [95, a]]);
      // All of it gone: both are over.
      fake.positions[0].quantity = "0";
      for (let i = 0; i < 6; i++) await tick();
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "done"]);
      expect(fake.on).toEqual([]);
    });
    it("counts the risk of each by its own size, and shows each its own result", async () => {
      const { a, b } = await two();
      fake.positions[0].markPrice = "101";
      await tick();
      const d = await doc();
      const { positionOf } = await import("../shared/propr-told");
      expect(positionOf(d, await of("t1"))).toMatchObject({ qty: a, pnl: expect.closeTo(a, 2) });
      expect(positionOf(d, await of("t2"))).toMatchObject({ qty: b, pnl: expect.closeTo(3 * b, 2) });
      const book = liveBook(d, fake.positions, [], [], now());
      expect(book.openRisk).toBeGreaterThan(5 * a + 6 * b);
      expect(book.openRisk).toBeLessThan((5 * a + 6 * b) * 1.1);
    });
    it("keeps what an order filled when it has dropped off Propr's list", async () => {
      const { a, b } = await two();
      fake.orders = fake.orders.filter((o) => o.status === "open");
      for (let i = 0; i < 6; i++) await tick();
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["open", "open"]);
      expect(held()).toBeCloseTo(a + b, 6);
      expect(fake.on).toHaveLength(4);
    });
    /** What the exits of a kind could still sell. */
    const could = (type: string, px?: number) => fake.on.filter((o) => o.type === type && (px == null || Number(o.triggerPrice) === px)).reduce((x, o) => x + Number(o.quantity) - Number(o.cumulativeQuantity), 0);
    /** Orders and fills as Propr lists them from here on: as they were. */
    const freeze = (fills = true) => {
      fake.frozen = { orders: fake.orders.map((o) => ({ ...o })), ...(fills ? { fills: fake.fills.map((f) => ({ ...f })) } : {}) };
    };
    it("takes its stop off before it sells, and sells nothing when the stop went first", async () => {
      const { a, b } = await two();
      // Price is past its stop, which Propr has not carried out yet.
      fake.positions[0].markPrice = "94.9";
      fake.mark = 94.9;
      fake.onPost = (o) => {
        if (o.type === "market") for (const x of fake.on.filter((y) => y.type === "stop_market" && Number(y.triggerPrice) === 95)) fake.fill(x);
      };
      await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect((await of("t1")).how).toBe("price is past the stop");
      for (let i = 0; i < 3; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect((await of("t2")).state).toBe("open");
      expect(a).toBeGreaterThan(0);
    });
    it("sells nothing when its stop fills as it is being taken off", async () => {
      const { b } = await two();
      await put(fresh({ status: "closed" }));
      fake.onCancel = (o) => o.type === "stop_market" && Number(o.triggerPrice) === 95 && (fake.fill(o), true);
      for (let i = 0; i < 4; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect(fake.orders.some((o) => o.type === "market" && o.base === "ABC")).toBe(false);
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "open"]);
    });
    it("does the same for two shorts", async () => {
      await ready();
      await put(fresh({ side: "short", entry: 104, stop: 109, target: 90 }));
      await tick();
      await put(fresh({ id: "t2", source: "coach-b", side: "short", entry: 106, stop: 112, target: 88 }));
      await tick();
      await tick();
      fake.fill(entryAt("104"));
      fake.fill(entryAt("106"));
      await tick();
      await tick();
      const b = Number(entryAt("106").quantity);
      fake.positions[0].markPrice = "109.1";
      fake.mark = 109.1;
      fake.onPost = (o) => {
        if (o.type === "market") for (const x of fake.on.filter((y) => y.type === "stop_market" && Number(y.triggerPrice) === 109)) fake.fill(x);
      };
      for (let i = 0; i < 4; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "open"]);
      expect(fake.on.map((o) => [o.type, Number(o.triggerPrice), Number(o.quantity)]).sort()).toEqual([["stop_market", 112, b], ["take_profit_limit", 88, b]]);
    });
    it("never has more on the book to sell than it holds, as a target fills in part and as a part is taken off", async () => {
      const { a, b } = await two();
      const target = fake.on.find((o) => Number(o.triggerPrice) === 115)!;
      Object.assign(target, { cumulativeQuantity: "1", averageFillPrice: "115" });
      fake.positions[0].quantity = String(held() - 1);
      for (let i = 0; i < 4; i++) {
        await tick();
        expect(could("take_profit_limit", 115)).toBeCloseTo(a - 1, 6);
      }
      expect(could("stop_market", 95)).toBeCloseTo(a - 1, 6);
      expect((await press("cut", "t1", { pct: 50 })).status).toBe(200);
      await tick();
      // The stop for the rest is there in the same pass as the sale.
      const left = held() - b;
      expect(left).toBeLessThan(a - 1);
      expect(could("stop_market", 95)).toBeCloseTo(left, 6);
      for (let i = 0; i < 3; i++) await tick();
      expect(could("take_profit_limit", 115)).toBeCloseTo(left, 6);
      expect([could("stop_market", 92), could("take_profit_limit", 120)]).toEqual([b, b]);
    });
    it("works a zone in parts beside another, its stops for what is in and no more", async () => {
      await ready();
      await put(second({ stop: 90 }));
      await tick();
      const sib = entryAt("98");
      fake.fill(sib);
      await tick();
      await put(fresh({ id: "z", source: "haven-loma", instrument: "ABC", entry: 100, stop: 92, target: 115, entryZone: [96, 100] } as never));
      await tick();
      await tick();
      await tick();
      const parts = fake.entries.filter((o) => o !== sib);
      expect(parts.length).toBeGreaterThan(2);
      let on = 0;
      for (const p of parts) {
        fake.fill(p);
        on += Number(p.quantity);
        for (let i = 0; i < 2; i++) await tick();
        const asleep = parts.filter((x) => x.status === "open").reduce((x, y) => x + Number(y.quantity), 0);
        const z = await of("z");
        expect(could("stop_market", z.stop)).toBeCloseTo(on + asleep, 5);
        expect(could("take_profit_limit", 115)).toBeCloseTo(on + asleep, 5);
      }
      const b = Number(sib.quantity);
      expect(could("stop_market", 90)).toBeCloseTo(b, 6);
      await put(fresh({ id: "z", source: "haven-loma", instrument: "ABC", entry: 100, stop: 92, target: 115, entryZone: [96, 100], status: "win" } as never));
      for (let i = 0; i < 4; i++) await tick();
      expect((await of("z")).state).toBe("done");
      expect(held()).toBeCloseTo(b, 5);
      expect(fake.on.map((o) => Number(o.quantity))).toEqual([b, b]);
    });
    it("keeps a target for no more than what has filled of an order that waits for the rest", async () => {
      await ready();
      await put(second());
      await tick();
      fake.fill(entryAt("98"));
      await tick();
      await put(fresh());
      await tick();
      await tick();
      const e = entryAt("100");
      for (const got of [1, 1.5]) {
        fake.positions[0].quantity = String(held() + got - Number(e.cumulativeQuantity));
        Object.assign(e, { status: "partially_filled", cumulativeQuantity: String(got), averageFillPrice: "100" });
        for (let i = 0; i < 3; i++) await tick();
        expect(could("take_profit_limit", 115)).toBeCloseTo(got, 6);
        expect(could("stop_market", 95)).toBeGreaterThanOrEqual(got);
      }
    });
    it("does not sell while a stop of its own may be on the book after a cancel without an answer", async () => {
      const { b } = await two();
      await put(fresh({ status: "closed" }));
      let lost = 0;
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/cancel") && lost++ < 1 ? "cut" : null);
      await tick();
      expect(held()).toBeGreaterThan(b);
      // Read at once again, the list has that order as cancelled; Propr's own has it live.
      fake.onPost = (o) => {
        if (o.type === "market") expect(fake.on.filter((x) => x.type === "stop_market" && Number(x.triggerPrice) === 95)).toEqual([]);
      };
      await m.proprLiveTick(now() + 2000, true);
      for (let i = 0; i < 4; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect((await of("t2")).state).toBe("open");
    });
    it("puts the stop before back when Propr refuses a new one", async () => {
      const { b } = await two();
      fake.refuse = (o) => o.type === "stop_market" && Number(o.triggerPrice) === 97;
      expect((await press("edit", "t2", { stop: 97 })).status).toBe(200);
      for (let i = 0; i < 8; i++) await tick();
      expect((await of("t2")).state).toBe("open");
      expect(could("stop_market", 92)).toBeCloseTo(b, 6);
      // Another price of his is tried.
      expect((await press("edit", "t2", { stop: 96 })).status).toBe(200);
      for (let i = 0; i < 3; i++) await tick();
      expect([could("stop_market", 92), could("stop_market", 96)]).toEqual([0, b]);
    });
    it("does not sell for a stop that went without a word from Propr on which order it was", async () => {
      const { a, b } = await two();
      // The stop is gone and the position smaller; neither the orders nor the fills say why.
      fake.orders.find((o) => o.type === "stop_market" && Number(o.triggerPrice) === 95)!.status = "triggered";
      fake.positions[0].quantity = String(held() - a);
      fake.positions[0].markPrice = "94.9";
      for (let i = 0; i < 16; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "open"]);
      expect(could("stop_market", 92)).toBeCloseTo(b, 6);
    });
    it("sends the close of one again without selling another that filled meanwhile", async () => {
      await ready();
      await put(fresh());
      await tick();
      await put(second());
      await tick();
      await tick();
      fake.fill(entryAt("100"));
      await tick();
      await tick();
      const b = Number(entryAt("98").quantity);
      await put(fresh({ status: "closed" }));
      let lost = 0;
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/orders") && lost++ < 1 ? "cut" : null);
      await tick();
      expect(lost).toBe(1);
      fake.fill(entryAt("98"));
      for (let i = 0; i < 5; i++) await tick();
      expect(held()).toBeCloseTo(b, 6);
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "open"]);
    });
    it("lets go of a trade only once Propr's own list has none of its stops", async () => {
      const { b } = await two();
      fake.fill(fake.on.find((o) => Number(o.triggerPrice) === 115));
      let lost = 0;
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/cancel") && lost++ < 1 ? "cut" : null);
      await tick();
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 2000, true);
      for (let i = 0; i < 4; i++) await tick();
      expect((await of("t1")).state).toBe("done");
      expect(could("stop_market", 95)).toBe(0);
      expect(could("stop_market", 92)).toBeCloseTo(b, 6);
    });
    it("puts no second stop beside one whose cancel was lost", async () => {
      await two();
      const a = Number(entryAt("100").quantity);
      expect((await press("edit", "t1", { stop: 97 })).status).toBe(200);
      let lost = 0;
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/cancel") && lost++ < 1 ? "cut" : null);
      await tick();
      for (let i = 0; i < 3; i++) {
        await m.proprLiveTick(now() + 2000, true);
        expect(could("stop_market", 95) + could("stop_market", 97)).toBeCloseTo(a, 6);
      }
    });
    it("closes all at the loss limit at once, though the owner has sold some by hand", async () => {
      await two();
      fake.positions[0].quantity = String(held() - 0.2);
      fake.positions[0].unrealizedPnl = "-150";
      for (let i = 0; i < 3; i++) await tick();
      expect(held()).toBe(0);
      expect((await doc()).on).toBe(false);
    });
    it("closes both at the loss limit by woken passes though Propr refuses at first", async () => {
      await two();
      fake.positions[0].unrealizedPnl = "-150";
      let no = 2;
      fake.refuse = (o) => o.type === "market" && no-- > 0;
      for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 2000, true);
      expect(no).toBeLessThan(0);
      expect(held()).toBe(0);
    });
    it("closes both at the loss limit though none of their stops can be cancelled", async () => {
      await two();
      fake.positions[0].unrealizedPnl = "-150";
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/cancel") ? 429 : null);
      for (let i = 0; i < 2; i++) await m.proprLiveTick(now() + 2000, true);
      expect(held()).toBe(0);
    });
    it("closes the other at the loss limit when the stop of the larger one has just filled", async () => {
      const { a, b } = await two();
      const id = fake.positions[0].positionId;
      fake.fills.push({ tradeId: "S9", positionId: id, base: "ABC", realizedPnl: "-10", fee: "0", quantity: String(Math.max(a, b)), executedAt: iso(now()) } as never);
      fake.positions[0].quantity = String(Math.min(a, b));
      fake.positions[0].unrealizedPnl = "-150";
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 2000, true);
      expect((await doc()).on).toBe(false);
      expect(held()).toBe(0);
    });
    it("tries a refused target again once more of its order has filled", async () => {
      await ready();
      await put(second());
      await tick();
      fake.fill(entryAt("98"));
      await tick();
      await put(fresh());
      await tick();
      await tick();
      const e = entryAt("100");
      const fillTo = (q: number) => {
        fake.positions[0].quantity = String(held() + q - Number(e.cumulativeQuantity));
        Object.assign(e, { status: q >= Number(e.quantity) ? "filled" : "partially_filled", cumulativeQuantity: String(q), averageFillPrice: "100" });
      };
      fake.refuse = (o) => /take/.test(o.type) && Number(o.quantity) < 0.1;
      fillTo(0.05);
      for (let i = 0; i < 8; i++) await tick();
      expect(could("take_profit_limit", 115)).toBe(0);
      fillTo(Number(e.quantity));
      for (let i = 0; i < 3; i++) await tick();
      expect(could("take_profit_limit", 115)).toBeCloseTo(Number(e.quantity), 6);
    });
    it("gives up a refused target after three tries, says so once, and tries again when the owner gives it again", async () => {
      await ready();
      await put(second());
      await tick();
      fake.fill(entryAt("98"));
      await tick();
      await put(fresh());
      await tick();
      await tick();
      const e = entryAt("100");
      const whole = Number(e.quantity);
      const fillTo = (q: number) => {
        fake.positions[0].quantity = String(held() + q - Number(e.cumulativeQuantity));
        Object.assign(e, { status: q >= whole ? "filled" : "partially_filled", cumulativeQuantity: String(q), averageFillPrice: "100" });
      };
      fillTo(whole - 0.05);
      for (let i = 0; i < 3; i++) await tick();
      expect(could("take_profit_limit", 115)).toBeCloseTo(whole - 0.05, 6);
      // The last of it is too little for an order of its own.
      let tries = 0;
      fake.refuse = (o) => /take/.test(o.type) && Number(o.quantity) < 0.1 && ++tries > 0;
      const told = vi.spyOn(await import("../server/telegram"), "sendTelegram").mockResolvedValue(true);
      fillTo(whole);
      vi.useFakeTimers({ toFake: ["Date"], now: now() });
      try {
        for (let i = 0; i < 20; i++) {
          vi.setSystemTime(Date.now() + 200_000);
          await m.proprLiveTick(Date.now());
        }
        expect(tries).toBe(3);
        const said = told.mock.calls.map((c) => String(c[0])).filter((x) => /refused its target/.test(x));
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(/for 0\.05 of it, the rest has one/);
        expect(could("stop_market", 95)).toBeCloseTo(whole, 6);
        fake.refuse = null;
        expect((await press("edit", "t1", { target: 115 })).status).toBe(200);
        for (let i = 0; i < 2; i++) {
          vi.setSystemTime(Date.now() + 20_000);
          await m.proprLiveTick(Date.now());
        }
        expect(could("take_profit_limit", 115)).toBeCloseTo(whole, 6);
      } finally {
        vi.useRealTimers();
        told.mockRestore();
      }
    });
    it("charges no trade with a sale Propr lists late", async () => {
      const { a, b } = await two();
      // The fills are ahead of the orders: they say whose it was at once.
      freeze(false);
      fake.fill(fake.orders.find((o) => o.type === "stop_market" && Number(o.triggerPrice) === 95));
      for (let i = 0; i < 3; i++) await tick();
      expect((await of("t2")).off).toBeUndefined();
      expect((await of("t2")).state).toBe("open");
      fake.frozen = null;
      for (let i = 0; i < 3; i++) await tick();
      expect([(await of("t1")).state, (await of("t2")).state]).toEqual(["done", "open"]);
      expect(held()).toBeCloseTo(b, 6);
      expect([could("stop_market"), could("take_profit_limit")]).toEqual([b, b]);
      expect(a).toBeGreaterThan(0);
    });
    it("gives back what it took by guess once the order that sold it shows", async () => {
      const { a, b } = await two();
      const row = fake.orders.find((o) => o.type === "stop_market" && Number(o.triggerPrice) === 95)!;
      freeze();
      Object.assign(row, { status: "cancelled", cumulativeQuantity: "1", averageFillPrice: "95" });
      fake.positions[0].quantity = String(held() - 1);
      // A few passes say nothing.
      for (let i = 0; i < 6; i++) await tick();
      expect((await doc()).trades.some((t) => t.off)).toBe(false);
      for (let i = 0; i < 6; i++) await tick();
      expect((await of("t2")).off).toBeCloseTo(1, 6);
      fake.frozen = null;
      for (let i = 0; i < 4; i++) await tick();
      expect((await doc()).trades.some((t) => t.off)).toBe(false);
      expect(could("stop_market", 95)).toBeCloseTo(a - 1, 6);
      expect(could("stop_market", 92)).toBeCloseTo(b, 6);
    });
    it("tells the owner once of what is on beside its trades", async () => {
      const { a, b } = await two();
      fake.positions[0].quantity = String(held() + 2);
      for (let i = 0; i < 14; i++) await tick();
      expect((await doc()).extra![fake.positions[0].positionId]).toBe(10);
      expect(could("stop_market")).toBeCloseTo(a + b, 6);
      fake.positions[0].quantity = String(a + b);
      await tick();
      expect((await doc()).extra).toBeUndefined();
    });
    it("tells whose each order is, and will not close them as one", async () => {
      await two();
      const desk = await import("../server/propr-desk");
      await expect(desk.deskCheck({ do: "close", position: fake.positions[0].positionId })).rejects.toThrow(/Several trades share/);
      expect((await desk.readDesk()).orders.map((o) => [o.price, o.trade]).sort()).toEqual([[115, "t1"], [120, "t2"], [92, "t2"], [95, "t1"]]);
      expect((await desk.deskCheck({ do: "trade", id: "t2", act: "close" })).live).toMatchObject({ do: "close", id: "t2", was: "open" });
    });
  });
  it("does not keep a read of the whole list that failed: the next trade asks again", async () => {
    await begin();
    // A market beside crypto has no read of its own, only the whole list.
    fake.mark = 3000;
    fake.shortNames = true;
    expect((await press("testOther")).status).toBe(200);
    fake.orders = [];
    await put(fresh({ id: "g1", instrument: "XAU", entry: 2990, stop: 2960, target: 3100 }));
    await tick();
    await tick();
    await put(fresh());
    await tick();
    await tick();
    // The newest is looked at first: the coin, then gold.
    expect((await doc()).trades.map((t) => [t.ticket.coin, t.state])).toEqual([["ABC", "resting"], ["xyz:GOLD", "resting"]]);
    fake.fill(fake.entries.find((o) => o.base === "xyz:GOLD"));
    // Every read of the whole list is lost until the coin's trade has given up on it and asked for its own.
    const own = () => fake.log.some((r) => r.q.get("base") === "ABC");
    fake.log = [];
    fake.fail = (method, path, q) => (method === "GET" && path.endsWith("/orders") && !q.get("base") && !own() ? "cut" : null);
    await tick();
    // The coin's trade fell back on its own read, once; gold asked for the whole list again and was seen filled.
    expect(fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders") && r.q.get("base") && !Number(r.q.get("offset"))).map((r) => r.q.get("base"))).toEqual(["ABC"]);
    expect((await doc()).trades.map((t) => [t.ticket.coin, t.state])).toEqual([["ABC", "resting"], ["xyz:GOLD", "open"]]);
  });
  it("never sends an order, a cancel or a leverage change a second time when it got no answer", async () => {
    await begin();
    const api = await import("../server/propr-api");
    const sent = () => fake.log.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.replace("/accounts/acc", "")}`);
    for (const bad of ["cut", 500] as const) {
      fake.fail = (method) => (method === "GET" ? null : bad);
      fake.log = [];
      await expect(api.propr.send("acc", [])).rejects.toBeInstanceOf(api.ProprNoAnswer);
      await expect(api.propr.cancel("acc", "o1")).rejects.toBeInstanceOf(api.ProprNoAnswer);
      // The leverage that is on is the one counted with.
      expect(await api.propr.leverage("acc", "ABC", 5)).toBe(1);
      expect(sent()).toEqual(["POST /orders", "POST /orders/o1/cancel", "PUT /margin-config/urn%3Acfg"]);
    }
    // And in the loop: an order Propr took before the line dropped went out once in that pass. The stand-in would
    // not list a second one, so it is the requests that are counted.
    fake.fail = null;
    fake.loseNext = true;
    await put(fresh());
    fake.log = [];
    await tick();
    expect(fake.loseNext).toBe(false);
    expect(sent().filter((x) => x.startsWith("POST"))).toEqual(["POST /orders"]);
    expect(fake.entries).toHaveLength(1);
  });
  it("does not ask again for a read Propr answered with too many requests", async () => {
    await begin();
    const api = await import("../server/propr-api");
    // The same page, that is: the list was read before, so its pages go out side by side.
    const asked = () => fake.log.filter((r) => r.path.endsWith("/trades") && !Number(r.q.get("offset"))).length;
    fake.fail = (_, path) => (path.endsWith("/trades") ? 429 : null);
    fake.log = [];
    await expect(api.propr.fills("acc")).rejects.toMatchObject({ slow: true });
    expect(asked()).toBe(1);
    // A server's own fault is asked once more, and no more than that.
    fake.fail = (_, path) => (path.endsWith("/trades") ? 503 : null);
    fake.log = [];
    await expect(api.propr.fills("acc")).rejects.toBeInstanceOf(api.ProprNoAnswer);
    expect(asked()).toBe(2);
  });
  it("does not ask again for a read that took more than three seconds to fail", async () => {
    await begin();
    const api = await import("../server/propr-api");
    const asked = () => fake.log.filter((r) => r.path.endsWith("/trades") && !Number(r.q.get("offset"))).length;
    const clock = Date.now.bind(Date);
    let passed = 0;
    const at = vi.spyOn(Date, "now").mockImplementation(() => clock() + passed);
    try {
      for (const [took, times] of [[3_001, 1], [2_500, 2]]) {
        // The line drops, that long after the request went out.
        fake.fail = (_, path) => (path.endsWith("/trades") ? ((passed += took), "cut") : null);
        fake.log = [];
        await expect(api.propr.fills("acc")).rejects.toBeInstanceOf(api.ProprNoAnswer);
        expect(asked()).toBe(times);
      }
    } finally {
      at.mockRestore();
    }
  });
  describe("a list read before", () => {
    // Three to a page: read again, each begins on the last row of the one before.
    beforeEach(() => void (fake.pageRows = 3));
    const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => order({ orderId: `h${from + i}`, intentId: `h${from + i}`, status: "filled" }));
    const offsets = () => fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders")).map((r) => Number(r.q.get("offset")));
    /** A read with every request held back: how many are out at once, then the rows. */
    const held = async <T,>(read: () => Promise<T[]>, want = 5) => {
      let free = () => {};
      fake.hold = new Promise<void>((r) => (free = r));
      fake.holdOnly = (method) => method === "GET";
      fake.held = 0;
      fake.log = [];
      const got = read();
      for (let i = 0; i < 40 && fake.held < want; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 20));
      const atOnce = fake.held;
      fake.hold = null;
      free();
      return { atOnce, rows: await got };
    };
    it("is asked for by its pages side by side, no more of them, and ends as it did", async () => {
      const api = await import("../server/propr-api");
      fake.orders = rows(7);
      // The first time, a page after the other: nothing is known of it.
      fake.log = [];
      expect(await api.propr.orders("acc")).toHaveLength(7);
      expect(offsets()).toEqual([0, 3, 6, 7]);
      const again = await held(() => api.propr.orders("acc"), 4);
      // All four were out before any was answered: the read is as long as its slowest page, not the four in a row.
      expect(again.atOnce).toBe(4);
      expect(again.rows.map((o) => o.orderId)).toEqual(fake.orders.map((o) => o.orderId));
      expect(offsets().sort((a, b) => a - b)).toEqual([0, 2, 4, 6]);
    });
    it("asks for a list of one row and the page after it together, and reads on when it is no longer that row alone", async () => {
      const api = await import("../server/propr-api");
      const asked = () => fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/positions")).map((r) => Number(r.q.get("offset")));
      const one = (id: string) => pos({ positionId: id, base: "ABC", positionSide: "long", quantity: "1", unrealizedPnl: "0", markPrice: "100" });
      fake.positions = [one("P-a")];
      fake.log = [];
      expect(await api.propr.positions("acc")).toHaveLength(1);
      expect(asked()).toEqual([0, 1]);
      // Read again: both requests are out before either is answered, so the read is one answer long, not two.
      fake.positions = [one("P-a")];
      const again = await held(() => api.propr.positions("acc") as Promise<unknown[]>, 2);
      expect(again.atOnce).toBe(2);
      expect(again.rows).toHaveLength(1);
      expect(asked().sort()).toEqual([0, 1]);
      // A second position since: the page after the first row is not empty, and the list is read on to its end.
      fake.positions = [one("P-a"), one("P-b"), one("P-c"), one("P-d")];
      fake.log = [];
      expect((await api.propr.positions("acc")).map((p) => p.positionId)).toEqual(["P-a", "P-b", "P-c", "P-d"]);
      // Another row in its place, alone: not taken for the list as it was without the page after it.
      fake.positions = [one("P-e")];
      await api.propr.positions("acc");
      fake.positions = [one("P-f")];
      expect((await api.propr.positions("acc")).map((p) => p.positionId)).toEqual(["P-f"]);
      // Gone: an empty list, and the next read begins as a first one.
      fake.positions = [];
      expect(await api.propr.positions("acc")).toHaveLength(0);
      fake.positions = [one("P-g"), one("P-h")];
      expect(await api.propr.positions("acc")).toHaveLength(2);
    });
    it("loses no row when orders come in between two of its pages' answers", async () => {
      const api = await import("../server/propr-api");
      fake.pageRows = 4;
      fake.orders = rows(11);
      await api.propr.orders("acc");
      const f = globalThis.fetch;
      let first = true;
      // The newest first: all pages but the first are answered, two more orders are taken, then the first is.
      vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
        if (first && /\/orders\?.*offset=0$/.test(String(u))) {
          first = false;
          await new Promise((r) => setTimeout(r, 40));
          fake.orders = [...rows(2, 100), ...fake.orders];
        }
        return f(u, i);
      });
      try {
        expect((await api.propr.orders("acc")).map((o) => o.orderId).sort()).toEqual(fake.orders.map((o) => o.orderId).sort());
        expect(first).toBe(false);
      } finally {
        vi.stubGlobal("fetch", f);
      }
    });
    it("is read on from where it ended when it has grown, and from its start when its pages no longer join up", async () => {
      const api = await import("../server/propr-api");
      fake.orders = rows(7);
      await api.propr.orders("acc");
      // Three more since, the newest first as Propr may list them: every row is still read.
      fake.orders = [...rows(3, 100), ...fake.orders];
      fake.log = [];
      expect((await api.propr.orders("acc")).map((o) => o.orderId).sort()).toEqual(fake.orders.map((o) => o.orderId).sort());
      // The pages it had, then on from where the rows end until one brings nothing new.
      expect(offsets().slice(4)).toEqual([9, 10]);
      // Propr cuts its pages shorter than it did: what was asked for leaves rows unread between the pages, and is not used.
      fake.pageRows = 1;
      fake.log = [];
      expect((await api.propr.orders("acc")).map((o) => o.orderId).sort()).toEqual(fake.orders.map((o) => o.orderId).sort());
      expect(offsets().slice(-11)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      // A list that shrank: the positions, when some have closed.
      fake.pageRows = 3;
      fake.positions = [1, 2, 3, 4, 5].map((n) => pos({ positionId: `p${n}` }));
      expect(await api.propr.positions("acc")).toHaveLength(5);
      fake.positions = fake.positions.slice(0, 1);
      expect((await api.propr.positions("acc")).map((p) => p.positionId)).toEqual(["p1"]);
      fake.positions = [];
      expect(await api.propr.positions("acc")).toEqual([]);
      expect(await api.propr.positions("acc")).toEqual([]);
    });
    it("has eight of its pages out at a time, however long it is", async () => {
      const api = await import("../server/propr-api");
      fake.orders = rows(31);
      await api.propr.orders("acc");
      const again = await held(() => api.propr.orders("acc"), 8);
      expect(again.atOnce).toBe(8);
      expect(again.rows).toHaveLength(31);
      // Of all lists together, that is, and each gets all of its own.
      fake.fills = Array.from({ length: 22 }, (_, i) => ({ tradeId: `f${i}`, positionId: "p", realizedPnl: "0", fee: "0" }));
      await api.propr.fills("acc");
      const both = await held(async () => [...(await Promise.all([api.propr.orders("acc"), api.propr.fills("acc")]))], 9);
      expect(both.atOnce).toBe(8);
      expect(both.rows.map((x) => x.length)).toEqual([31, 22]);
      expect(offsets().sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i * 2));
    });
    describe("on a long-lived account", () => {
      const ids = (xs: { orderId: string }[]) => xs.map((o) => o.orderId);
      const live = (id: string) => order({ orderId: id, intentId: id, status: "open" });
      /** The clock, moved on by hand: rows are left unread once they have been the same for ten minutes. */
      let ahead = 0;
      let at: ReturnType<typeof vi.spyOn> | null = null;
      beforeEach(() => {
        const clock = Date.now.bind(Date);
        ahead = 0;
        at = vi.spyOn(Date, "now").mockImplementation(() => clock() + ahead);
      });
      afterEach(() => at?.mockRestore());
      const load = async () => {
        const api = await import("../server/propr-api");
        api.setPartFrom(4);
        return api;
      };
      const read = async (api: typeof import("../server/propr-api")) => {
        fake.log = [];
        const got = await api.propr.orders("acc");
        expect(ids(got)).toEqual(ids(fake.orders));
        expect(got.map((o) => o.status)).toEqual(fake.orders.map((o) => o.status));
        return offsets().sort((a, b) => a - b);
      };
      it("asks only for the pages that can have changed, and has every row all the same", async () => {
        const api = await load();
        // The newest first: two orders resting, forty that ended.
        fake.orders = [live("n1"), live("n2"), ...rows(40)];
        await read(api);
        // Just read, any of them may still change: every page. Ten minutes on too: seen once is not seen the same.
        expect(await read(api)).toHaveLength(22);
        ahead = 11 * 60_000;
        expect(await read(api)).toHaveLength(22);
        // The page with the two that rest, and the last two: the list ends where it did.
        expect(await read(api)).toEqual([0, 40, 41]);
        // One of them filled, and a new one before it: seen, and the list read to its new end.
        fake.orders = [live("n3"), order({ orderId: "n1", intentId: "n1", status: "filled" }), ...fake.orders.slice(1)];
        expect(await read(api)).toEqual([0, 40, 41, 43]);
        // The other way about, new rows at the end: read on from there.
        fake.orders = [...fake.orders, live("n4"), live("n5"), live("n6")];
        expect(await read(api)).toEqual([0, 2, 40, 42, 45, 46]);
        // What rests at either end is read each time, the ones that ended between them are not.
        expect(await read(api)).toEqual([0, 2, 42, 44, 45]);
        // The fills too, none of which can change.
        fake.fills = Array.from({ length: 30 }, (_, i) => ({ tradeId: `f${i}`, positionId: "p", realizedPnl: "1", fee: "0" }));
        const asked = () => fake.log.filter((r) => r.path.endsWith("/trades")).map((r) => Number(r.q.get("offset"))).sort((a, b) => a - b);
        await api.propr.fills("acc");
        ahead += 11 * 60_000;
        await api.propr.fills("acc");
        fake.log = [];
        expect(await api.propr.fills("acc")).toHaveLength(30);
        expect(asked()).toEqual([0, 28, 29]);
        fake.fills = [{ tradeId: "new", positionId: "p", realizedPnl: "-5", fee: "0" }, ...fake.fills];
        fake.log = [];
        expect((await api.propr.fills("acc")).map((f) => f.tradeId)).toEqual(fake.fills.map((f) => f.tradeId));
        expect(asked()).toEqual([0, 28, 29, 31]);
      });
      it("reads the whole list at the first row that is not where it was", async () => {
        const api = await load();
        const start = async () => {
          fake.orders = [live("n1"), ...rows(40)];
          ahead += 16 * 60_000;
          await read(api);
          ahead += 11 * 60_000;
          await read(api);
          expect(await read(api)).toEqual([0, 38, 40]);
        };
        const whole = (asked: number[]) => expect(asked.length).toBeGreaterThan(15);
        // An order that shows late, among the ones read: not at the start, where a new one would stand.
        await start();
        fake.orders = [fake.orders[0], live("late"), ...fake.orders.slice(1)];
        whole(await read(api));
        // One that shows late among the ones left unread: the last row is no longer where it was.
        await start();
        fake.orders = [...fake.orders.slice(0, 20), live("late"), ...fake.orders.slice(20)];
        whole(await read(api));
        // A row gone from among them.
        await start();
        fake.orders = [...fake.orders.slice(0, 20), ...fake.orders.slice(21)];
        whole(await read(api));
        // One gone and one come in the same read: the first page shows it.
        await start();
        fake.orders = [live("n9"), ...fake.orders.slice(1)];
        whole(await read(api));
        // Listed the other way round all at once.
        await start();
        fake.orders = [...fake.orders].reverse();
        whole(await read(api));
        // Pages cut shorter than they were, or longer.
        for (const rows of [2, 1, 4]) {
          await start();
          fake.pageRows = rows;
          expect((await read(api)).length).toBeGreaterThan(10);
          fake.pageRows = 3;
        }
        // Listed by last change, the oldest first: an old order that changes goes to the end, and the last one after it.
        await start();
        const o = fake.orders;
        fake.orders = [...o.slice(0, 20), ...o.slice(21, -1), { ...o[20], cumulativeQuantity: "7" }, { ...o[o.length - 1], cumulativeQuantity: "7" }];
        whole(await read(api));
        // A hundred new orders at once, more than a page of them.
        await start();
        fake.orders = [...rows(5, 500), ...fake.orders];
        whole(await read(api));
        // A filter Propr does not honour changes nothing: none is asked for.
        expect(fake.log.every((r) => !r.q.get("status"))).toBe(true);
      });
      it("believes a row left unread for a quarter of an hour at most", async () => {
        const api = await load();
        fake.orders = [live("n1"), ...rows(40)];
        await read(api);
        ahead = 11 * 60_000;
        await read(api);
        expect(await read(api)).toEqual([0, 38, 40]);
        // Propr changes an order that had ended, against all it says: the next whole read has it.
        fake.orders = fake.orders.map((o) => (o.orderId === "h20" ? { ...o, cumulativeQuantity: "7" } : o));
        // Reads of a few pages in between do not put that off.
        ahead = 20 * 60_000;
        await api.propr.orders("acc");
        ahead = 27 * 60_000;
        fake.log = [];
        const got = await api.propr.orders("acc");
        expect(offsets().length).toBeGreaterThan(15);
        expect(got.find((o) => o.orderId === "h20")?.cumulativeQuantity).toBe("7");
        // And it is read again for ten minutes, having changed.
        ahead += 1;
        expect((await read(api)).length).toBeGreaterThan(8);
      });
      it("has the list as it is after any run of changes, expected or not, also between two answers", async () => {
        const api = await load();
        let seed = Number(process.env.FUZZ_SEED) || 7;
        const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
        fake.orders = [live("a0"), live("a1"), ...rows(60)];
        let made = 0;
        let part = 0;
        const change = () => {
          const o = fake.orders;
          const at = 1 + rnd(o.length - 1);
          const what = rnd(12);
          if (what < 4) fake.orders = [live(`x${made++}`), ...o];
          else if (what < 6) fake.orders = [...o, live(`x${made++}`)];
          else if (what < 9) fake.orders = o.map((x, i) => (i === rnd(4) || i === o.length - 1 - rnd(4) ? { ...x, status: x.status === "open" ? "filled" : x.status } : x));
          else if (what === 9) fake.orders = [...o.slice(0, at), live(`x${made++}`), ...o.slice(at)];
          else if (what === 10) fake.orders = [...o.slice(0, at), ...o.slice(at + 1)];
          else fake.orders = [...o.slice(0, at), ...o.slice(at, at + 5).reverse(), ...o.slice(at + 5)];
        };
        const f = globalThis.fetch;
        try {
          for (let step = 0; step < 150; step++) {
            ahead += rnd(3) ? 11 * 60_000 : 60_000;
            const before = fake.orders;
            // One read in three has the list change while its pages are on their way.
            let due = rnd(3) === 0 ? 1 + rnd(3) : 0;
            vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
              const got = await f(u, i);
              if (/\/orders\?/.test(String(u)) && due && !--due) change();
              return got;
            });
            fake.log = [];
            const got = await api.propr.orders("acc");
            const ended = fake.orders === before;
            if (ended) {
              expect(got.map((o) => `${o.orderId} ${o.status}`)).toEqual(before.map((o) => `${o.orderId} ${o.status}`));
              if (offsets().length < 8) part++;
            } else {
              // Changed under the read: no row that was there before and after is missing, and none is there twice.
              const has = new Set(ids(got));
              expect(has.size).toBe(got.length);
              for (const o of before) if (fake.orders.includes(o)) expect(has.has(o.orderId)).toBe(true);
            }
            vi.stubGlobal("fetch", f);
            if (rnd(2)) change();
          }
        } finally {
          vi.stubGlobal("fetch", f);
        }
        // Many of them were a few pages only.
        expect(part).toBeGreaterThan(5);
      });
      it("asks again for the same few pages after a lost answer", async () => {
        const api = await load();
        fake.orders = [live("n1"), ...rows(40)];
        await read(api);
        ahead = 11 * 60_000;
        await read(api);
        fake.fail = (_m, path, q) => (path.endsWith("/orders") && q.get("offset") === "40" ? "cut" : null);
        await expect(api.propr.orders("acc")).rejects.toBeInstanceOf(api.ProprNoAnswer);
        fake.fail = null;
        expect(await read(api)).toEqual([0, 38, 40]);
      });
      it("reads an order again until it has been the same for ten minutes, whenever it last was", async () => {
        const api = await load();
        const filled = (id: string, qty: string) => (fake.orders = fake.orders.map((o) => (o.orderId === id ? { ...o, status: "filled", cumulativeQuantity: qty } : o)));
        const qty = async (id: string) => (await api.propr.orders("acc")).find((o) => o.orderId === id)?.cumulativeQuantity;
        // Two that rest are far enough from both ends not to be read for the ends' sake.
        fake.orders = [...rows(10, 100), live("n1"), ...rows(40)];
        await read(api);
        ahead = 11 * 60_000;
        await read(api);
        // It rested all that time, and fills: what it filled may still be put right.
        filled("n1", "1");
        expect(await qty("n1")).toBe("1");
        filled("n1", "2");
        expect(await qty("n1")).toBe("2");
        // Read once, then not at all for longer than that: it is not known to have been the same.
        ahead += 20 * 60_000;
        fake.orders = [...rows(10, 200), ...fake.orders];
        await read(api);
        filled("h205", "3");
        ahead += 11 * 60_000;
        expect(await qty("h205")).toBe("3");
      });
      it("asks for its few pages one after the other while Propr wants fewer requests", async () => {
        const api = await load();
        fake.orders = [live("n1"), ...rows(40)];
        await read(api);
        ahead = 11 * 60_000;
        await read(api);
        expect((await held(() => api.propr.orders("acc"), 3)).atOnce).toBe(3);
        fake.fail = (_m, path) => (path.endsWith("/orders") ? null : 429);
        await expect(api.propr.accounts()).rejects.toMatchObject({ slow: true });
        fake.fail = null;
        fake.log = [];
        expect((await held(() => api.propr.orders("acc"))).atOnce).toBe(1);
        expect(offsets()).toEqual([0, 38, 40]);
      });
      it("reads a list of a few pages whole, as ever", async () => {
        const api = await import("../server/propr-api");
        fake.orders = [live("n1"), ...rows(30)];
        await read(api);
        ahead = 11 * 60_000;
        await read(api);
        expect(await read(api)).toHaveLength(16);
      });
    });
    it("goes back to a page after the other once a read failed, and for a while for every list when Propr asks for fewer requests", async () => {
      const api = await import("../server/propr-api");
      fake.orders = rows(31);
      fake.fills = Array.from({ length: 5 }, (_, i) => ({ tradeId: `f${i}`, positionId: "p", realizedPnl: "0", fee: "0" }));
      await api.propr.orders("acc");
      await api.propr.fills("acc");
      // Too many requests, said to the first page: the pages on their way are all there is, no more are asked for.
      fake.fail = () => 429;
      fake.log = [];
      // Two lists read together are told so together: that is once.
      const told = [api.propr.orders("acc"), api.propr.fills("acc")];
      for (const x of await Promise.allSettled(told)) expect(x).toMatchObject({ status: "rejected", reason: { slow: true } });
      expect(offsets()).toHaveLength(8);
      fake.fail = null;
      // From then on every list is read a page after the other.
      const fills = await held(() => api.propr.fills("acc"));
      expect(fills.atOnce).toBe(1);
      expect(fills.rows).toHaveLength(5);
      expect(fake.log.filter((r) => r.path.endsWith("/trades")).map((r) => Number(r.q.get("offset")))).toEqual([0, 3, 5]);
      fake.log = [];
      expect(await api.propr.orders("acc")).toHaveLength(31);
      expect(offsets()).toEqual([...Array.from({ length: 11 }, (_, i) => i * 3), 31]);
      // Ten minutes on they go side by side again.
      const clock = Date.now.bind(Date);
      const at = vi.spyOn(Date, "now").mockImplementation(() => clock() + 11 * 60_000);
      try {
        expect((await held(() => api.propr.orders("acc"), 8)).atOnce).toBe(8);
        // A line that drops says nothing of how many requests Propr takes: only that list is read a page after the other, once.
        fake.fail = (_m, path, q) => (path.endsWith("/orders") && q.get("offset") === "4" ? "cut" : null);
        await expect(api.propr.orders("acc")).rejects.toBeInstanceOf(api.ProprNoAnswer);
        fake.fail = null;
        fake.log = [];
        expect(await api.propr.orders("acc")).toHaveLength(31);
        expect(offsets()).toEqual([...Array.from({ length: 11 }, (_, i) => i * 3), 31]);
        expect((await held(() => api.propr.orders("acc"), 8)).atOnce).toBe(8);
        expect(await held(() => api.propr.fills("acc"), 3)).toMatchObject({ atOnce: 3, rows: { length: 5 } });
        // Said to another request only, the pages beside it having taken the room: the lists are read apart all the same.
        fake.fail = (_m, path) => (path.endsWith("/orders") || path.endsWith("/trades") ? null : 429);
        await expect(api.propr.accounts()).rejects.toMatchObject({ slow: true });
        fake.fail = null;
        expect((await held(() => api.propr.orders("acc"))).atOnce).toBe(1);
      } finally {
        at.mockRestore();
      }
    });
  });
  it("takes a resting order back on Stop, and gives a fill its stop, while Hyperliquid's prices cannot be read", async () => {
    await begin();
    await put(fresh());
    await tick();
    expect(fake.on).toHaveLength(3);
    venueDown.mids = true;
    await press("stop");
    await tick();
    await tick();
    expect(fake.on).toHaveLength(0);
    // On again: an order rests, Propr does not attach its stop, and it fills while the prices are away. Another call waits.
    venueDown.mids = false;
    expect((await press("start")).status).toBe(200);
    fake.attach = false;
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    venueDown.mids = true;
    fake.fill(fake.entries.find((o) => o.base === "ETH"));
    await put(fresh({ id: "t3", instrument: "SOL" }));
    // The pass still fails, as the new call cannot be looked at; the trade that is on was seen to first, and that is kept.
    await expect(tick()).rejects.toThrow();
    expect(fake.on.filter((o) => o.base === "ETH" && o.type === "stop_market")).toHaveLength(1);
    expect((await doc()).trades.find((t) => t.id === "t2")).toMatchObject({ state: "open" });
    expect(fake.entries.some((o) => o.base === "SOL")).toBe(false);
    // Price goes through the stop meanwhile and Propr's own did not fire: closed on Propr's mark, as ever.
    fake.positions[0].markPrice = "90";
    await tick().catch(() => undefined);
    await tick().catch(() => undefined);
    expect(fake.positions[0].quantity).toBe("0");
  });
  it("closes a trade after a restart while Hyperliquid's list of markets cannot be read", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ state: "open" });
    await press("close", "t1");
    // A new server: nothing is remembered of Hyperliquid's markets, and it answers "too many requests", as just after a deploy.
    await (await import("../server/db")).sql.end({ timeout: 2 });
    vi.resetModules();
    const again = await import("../server/propr-live");
    venueDown.markets = true;
    await again.proprLiveTick(now() + 2000);
    expect(fake.positions[0].quantity).toBe("0");
    expect((await again.readLive())!.trades[0].sz).toBe(3);
  });
  it("keeps what a pass saw of the trades that are on though a new call ends it: a fill is told once and can be closed, a stopped trade ends", async () => {
    await begin();
    await put(fresh());
    await tick();
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await (await import("../server/db")).sql.end({ timeout: 2 });
    vi.resetModules();
    const told = vi.spyOn(await import("../server/telegram"), "sendTelegram").mockResolvedValue(true);
    const again = await import("../server/propr-live");
    again.setBegan(0);
    // The markets cannot be read, the prices can; the order has filled and another call waits.
    venueDown.markets = true;
    fake.fill(fake.entries[0]);
    for (let i = 0; i < 3; i++) await expect(again.proprLiveTick(now() + 2000)).rejects.toThrow();
    expect((await again.readLive())!.trades[0]).toMatchObject({ id: "t1", state: "open", filledAt: expect.any(Number) });
    expect(told.mock.calls.filter((x) => /filled at/.test(JSON.stringify(x)))).toHaveLength(1);
    // Its stop fires: ended after the passes that miss it, as with nothing else waiting.
    fake.positions[0].quantity = "0";
    for (let i = 0; i < 5; i++) await again.proprLiveTick(now() + 2000).catch(() => undefined);
    expect((await again.readLive())!.trades.find((t) => t.id === "t1")).toMatchObject({ state: "done" });
  });
  it("puts back a stop that went missing", async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
  });
  it("closes a position whose stop Propr keeps refusing", async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.refuse = (o) => o.type === "stop_market";
    for (let i = 0; i < 9; i++) await tick();
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
  });
  it("keeps a position whose stop Propr takes without a word and never lists, and says so once", async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.swallow = (o) => o.type === "stop_market";
    for (let i = 0; i < 20; i++) await tick();
    // Not closed for it: a list read badly must not take a trade off.
    expect(fake.positions.some((p) => Number(p.quantity) > 0)).toBe(true);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", noStopTold: true });
  });
  it("does not close a trade that has its stop when the order list comes back empty", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    const held = fake.orders;
    fake.orders = [];
    for (let i = 0; i < 16; i++) await tick();
    expect(fake.positions.some((p) => Number(p.quantity) > 0)).toBe(true);
    fake.orders = [...held, ...fake.orders];
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades[0].state).toBe("open");
    expect(fake.positions.some((p) => Number(p.quantity) > 0)).toBe(true);
  });
  it("keeps the trade and its stop through one read that misses the position", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    const held = fake.positions;
    fake.positions = [];
    await tick();
    fake.positions = held;
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
  });
  it("keeps the old stop in the record when Propr refuses the new one, and does not close the trade for it", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    fake.refuse = (o) => o.type === "stop_market";
    await put(fresh({ status: "open", events: [{ at: iso(now() + 5000), kind: "stop", price: 100 }] as never, stopNow: 100 } as never));
    for (let i = 0; i < 12; i++) await m.proprLiveTick(now() + 10_000);
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ state: "open", stop: 95 });
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["95"]);
    expect(fake.positions.some((p) => Number(p.quantity) > 0)).toBe(true);
  });
  it("carries out a coach's change and what was pressed at once, not at the next pass", async () => {
    await begin();
    // The loop as it runs live, its own passes an hour apart: whatever happens below is a pass that was woken.
    m.startProprLive(3_600_000);
    m.setWakeGap(0);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const seen = async (what: () => boolean) => {
      for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
      return what();
    };
    await applyCallWrites([{ op: "set", collection: "trades", id: "t1", data: fresh({ postedAt: iso(now() - 1000) }) }]);
    expect(await seen(() => fake.entries.length === 1)).toBe(true);
    expect((await press("close", "t1")).status).toBe(200);
    expect(await seen(() => fake.entries[0].status === "cancelled")).toBe(true);
    // Three written at once are one pass's work, and none is sent twice.
    await applyCallWrites(["ETH", "SOL", "XRP"].map((instrument) => ({ op: "set" as const, collection: "trades", id: instrument, data: fresh({ id: instrument, instrument, postedAt: iso(now() - 1000) }) })));
    expect(await seen(() => fake.entries.length === 4)).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.entries).toHaveLength(4);
  });
  it("sends an order it took back to send again in a moment, not at the loop's next pass", async () => {
    await begin();
    // The loop's own passes an hour apart: the pass that sends the order again is one that was asked for.
    m.startProprLive(3_600_000);
    m.setWakeGap(0);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const seen = async (what: () => boolean) => {
      for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
      return what();
    };
    await applyCallWrites([{ op: "set", collection: "trades", id: "t1", data: fresh({ postedAt: iso(now() - 1000) }) }]);
    expect(await seen(() => fake.entries.length === 1)).toBe(true);
    const first = Number(fake.entries[0].quantity);
    // Half the size by the owner's word: the order comes back, and the smaller one goes out without waiting for the loop.
    expect((await press("scale", "t1", { x: 0.5 })).status).toBe(200);
    expect(await seen(() => fake.entries[0].status === "cancelled")).toBe(true);
    expect(await seen(() => fake.entries.length === 2)).toBe(true);
    expect(Number(fake.entries[1].quantity)).toBeCloseTo(first / 2, 1);
    // One pass more and no other: nothing is sent twice, and one order rests.
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.entries).toHaveLength(2);
    expect(fake.on.filter((o) => o.type === "limit")).toHaveLength(1);
    // Taken back because price went away, it waits: no pass is asked for.
    const passes = fake.passes;
    mids.ABC = "200";
    await m.proprLiveTick(now() + 2000);
    expect(fake.entries[1].status).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.passes).toBe(passes + 1);
  });
  it("counts only the loop's own passes toward a position being gone, not the ones woken in between", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    // Not in Propr's list, and looked at many times within moments: the trade and its stop stay.
    const held = fake.positions;
    fake.positions = [];
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 2000, true);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", gone: 0 });
    expect(fake.on.map((o) => o.type)).toContain("stop_market");
    // Listed again: nothing happened. Missing on the loop's own passes: over, as before.
    fake.positions = held;
    await tick();
    expect((await doc()).trades[0].state).toBe("open");
    fake.positions = [];
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).trades[0].state).toBe("done");
  });
  it("a burst of writes makes few passes: none sooner than the gap after the one before, six a minute, and a press still gets its own", async () => {
    await begin();
    m.startProprLive(3_600_000);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const edit = (i: number) => applyCallWrites([{ op: "set", collection: "trades", id: "far", data: fresh({ id: "far", entry: 50, stop: 45, note: `edit ${i}` }) }]);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    m.setWakeGap(300);
    let before = fake.passes;
    for (let i = 0; i < 40; i++) {
      await edit(i);
      await wait(25);
    }
    await wait(400);
    // Forty writes in about a second: a pass every 300 ms at the most, not forty.
    expect(fake.passes - before).toBeGreaterThanOrEqual(2);
    expect(fake.passes - before).toBeLessThanOrEqual(6);
    // With no gap at all, the minute's six are the ceiling.
    m.setWakeGap(0);
    before = fake.passes;
    for (let i = 0; i < 70; i++) {
      await edit(100 + i);
      await wait(60);
    }
    await wait(400);
    expect(fake.passes - before).toBe(6);
    // What the owner presses is not held up by them: its pass comes at once, on a count of its own.
    before = fake.passes;
    await edit(999);
    await wait(400);
    expect(fake.passes).toBe(before);
    expect((await press("scale", "far", { x: 0.5 })).status).toBe(200);
    await wait(300);
    expect(fake.passes).toBe(before + 1);
  }, 20_000);
  it("a woken pass sends nothing twice, leaves a refusal to the loop, and does not give up on an order just sent", async () => {
    await begin();
    // The answer to the entry is lost and Propr does not list it yet: sent once, waited for.
    fake.swallow = (o) => !o.reduceOnly;
    await put(fresh());
    await tick();
    expect(fake.posts).toBe(1);
    for (let i = 0; i < 6; i++) await m.proprLiveTick(now() + 2000, true);
    expect(fake.posts).toBe(1);
    expect((await doc()).trades[0]).toMatchObject({ state: "resting", sends: [{ sent: 1 }] });
    // Stop pressed: when its minute to show is over, a woken pass does not write it off, the loop's own decides.
    await press("stop");
    await m.proprLiveTick(now() + 62_000, true);
    expect((await doc()).trades[0].state).toBe("resting");
    await m.proprLiveTick(now() + 62_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "switched off" });
  });
  it("refused stops close a position by the loop's count alone, however many passes are woken in between", async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.refuse = (o) => o.type === "stop_market";
    await tick();
    await tick();
    const was = (await doc()).trades[0];
    expect(was).toMatchObject({ state: "open", badStop: 1 });
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 2000, true);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", badStop: 1 });
    expect(fake.positions.some((p) => Number(p.quantity) > 0)).toBe(true);
  });
  it("asks again when the other server holds the lock, and makes the pass once it lets go", async () => {
    await begin();
    m.startProprLive(3_600_000);
    m.setWakeGap(0);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const { sql } = await import("../server/db");
    let free = () => {};
    const held = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(7205512)`;
      await new Promise<void>((r) => (free = r));
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(await m.proprLiveTick(now(), true)).toBe(false);
    await applyCallWrites([{ op: "set", collection: "trades", id: "t1", data: fresh({ postedAt: iso(now() - 1000) }) }]);
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.entries).toHaveLength(0);
    free();
    await held;
    for (let i = 0; i < 300 && !fake.entries.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(fake.entries).toHaveLength(1);
  });
  /** Wait for it, a few seconds at most. */
  const seen = async (what: () => boolean, ms = 3000) => {
    for (const end = Date.now() + ms; Date.now() < end && !what(); ) await new Promise((r) => setTimeout(r, 5));
    return what();
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Propr answers nothing until the returned function is called. */
  const holdPropr = () => {
    let free = () => {};
    fake.hold = new Promise<void>((r) => (free = r));
    return () => {
      fake.hold = null;
      free();
    };
  };
  /** A position whose stop Propr takes and never lists. */
  const noStopListed = async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.swallow = (o) => o.type === "stop_market";
  };
  const woken = () => m.proprLiveTick(now() + 2000, true);
  /** The loop at a pace a test can wait for, stopped when the test ends. */
  let loops: (() => void)[] = [];
  const loopEvery = (ms: number) => {
    m.startProprLive(ms);
    loops.push(m.stopProprLive);
  };
  afterEach(() => {
    loops.forEach((stop) => stop());
    loops = [];
  });
  /** The coach says the call waits for a price it has not reached: an order resting for it is no longer wanted. */
  const nowWaits = () => put(fresh({ trigger: "above 104", triggerPrice: 104, triggerDir: "above" }));

  it("gives up on an order sent four times at the loop's next pass, not at a woken pass before it", async () => {
    await noStopListed();
    for (let i = 0; i < 8 && (await doc()).trades[0].sends[0]?.sent !== 4; i++) await tick();
    const [sent] = (await doc()).trades[0].sends;
    expect(sent).toMatchObject({ sent: 4, orders: [{ type: "stop_market" }] });
    // Woken a moment after the loop's fourth send: still waited for, and the owner is not told there is no stop.
    for (let i = 0; i < 3; i++) await woken();
    expect((await doc()).trades[0].sends).toEqual([sent]);
    expect((await doc()).trades[0].noStopTold).toBeUndefined();
    await tick();
    expect((await doc()).trades[0].noStopTold).toBe(true);
  });
  it("sends a woken pass's order again only once it has been out for an interval, and gives it up no sooner than one of the loop's own", async () => {
    await noStopListed();
    for (let i = 0; i < 4 && (await doc()).trades[0].sends[0]?.orders[0].type !== "stop_market"; i++) await woken();
    const id = (await doc()).trades[0].sends[0].orders[0].intentId;
    expect((await doc()).trades[0].sends[0]).toMatchObject({ sent: 1, orders: [{ type: "stop_market" }] });
    // The loop's pass a moment later sends nothing: the answer may be lost with the order still on its way.
    const posts = fake.posts;
    await tick();
    expect(fake.posts).toBe(posts);
    expect((await doc()).trades[0].sends[0]).toMatchObject({ sent: 1 });
    // From an interval on it is the loop's like any other: sent three times more, and given up at the pass after, 80 s or more on.
    const from = now();
    for (const s of [22, 42, 62]) await m.proprLiveTick(from + s * 1000);
    expect(fake.posts).toBe(posts + 3);
    expect((await doc()).trades[0].sends.map((s) => s.orders[0].intentId)).toEqual([id]);
    expect((await doc()).trades[0].noStopTold).toBeUndefined();
    await m.proprLiveTick(from + 82_000);
    expect((await doc()).trades[0].noStopTold).toBe(true);
    expect((await doc()).trades[0].sends.map((s) => s.orders[0].intentId)).not.toContain(id);
  });
  it("makes the loop's pass right after a woken one it fell into, once", async () => {
    await begin();
    // An entry Propr takes and never lists: only the loop's own passes send it again.
    fake.swallow = (o) => !o.reduceOnly;
    await put(fresh());
    await tick();
    expect(fake.posts).toBe(1);
    loopEvery(700);
    const began = Date.now();
    const free = holdPropr();
    m.wakeProprLive(0, "press");
    expect(await seen(() => fake.held > 0)).toBe(true);
    // The loop's passes at 700 and 1400 ms fall into the woken one, which is still reading.
    await wait(1600 - (Date.now() - began));
    expect(fake.posts).toBe(1);
    free();
    // One pass of the loop's follows at once, well before its next at 2100 ms, and one only.
    expect(await seen(() => fake.posts === 2, 300)).toBe(true);
    expect(Date.now() - began).toBeLessThan(2000);
    await wait(2000 - (Date.now() - began));
    expect(fake.posts).toBe(2);
    expect((await doc()).trades[0].sends[0].sent).toBe(2);
  });
  it("a loop pass that fell into a woken one does not start the count of failed passes over", async () => {
    await begin();
    // The same server with Telegram on, so that what it says can be read.
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    vi.stubEnv("TELEGRAM_CHAT_ID", "1");
    await hangUp();
    vi.resetModules();
    m = await import("../server/propr-live");
    fake.down = true;
    const from = fake.passes;
    loopEvery(40);
    // Eight of the loop's passes have failed, each asking for the account list twice.
    expect(await seen(() => fake.passes - from >= 16)).toBe(true);
    const free = holdPropr();
    m.wakeProprLive(0, "press");
    expect(await seen(() => fake.held > 0)).toBe(true);
    await wait(100);
    free();
    // Fifteen failed passes of the loop's in all, the woken one beside them: not fifteen more after the one that was skipped.
    expect(await seen(() => fake.told.some((t) => /cannot be read/.test(t)), 5000)).toBe(true);
    // A pass that fails asks for the account list twice (a lost read is asked once more), so fifteen and the woken one are
    // some thirty requests. Counted over from the skipped one, they would be nearer fifty.
    expect(fake.passes - from).toBeGreaterThanOrEqual(16);
    expect(fake.passes - from).toBeLessThanOrEqual(40);
  }, 15_000);
  it("an order a woken pass has just sent is not written off by the loop's pass that follows at once", async () => {
    await begin();
    // Propr lists a new order 400 ms after it took it.
    fake.late = 400;
    await put(fresh());
    const from = fake.passes;
    loopEvery(700);
    const began = Date.now();
    // The woken pass has read the call and is sending its order when the coach changes what it waits for.
    fake.holdOnly = (method) => method === "POST";
    const free = holdPropr();
    m.wakeProprLive(0, "press");
    expect(await seen(() => fake.held > 0)).toBe(true);
    await nowWaits();
    // The loop's pass at 700 ms falls into it, and is made the moment it ends: the order is not in the list yet.
    await wait(800 - (Date.now() - began));
    free();
    expect(await seen(() => fake.passes === from + 2, 300)).toBe(true);
    await wait(100);
    expect(fake.entries.map((o) => o.status)).toEqual(["open"]);
    expect((await doc()).trades[0]).toMatchObject({ state: "resting", sends: [{ woken: true }] });
    // Listed, it is taken back like any order that is no longer wanted: nothing rests at Propr that the record does not know.
    expect(await seen(() => fake.entries[0].status === "cancelled")).toBe(true);
    expect(await seen(() => fake.on.length === 0)).toBe(true);
    expect(fake.entries).toHaveLength(1);
  });
  it("nor by a pass of the loop's that comes a moment after the woken one, and one that never arrived is written off a minute later", async () => {
    await begin();
    fake.late = 400;
    await put(fresh());
    await woken();
    expect(fake.entries).toHaveLength(1);
    await nowWaits();
    // The woken pass ended a moment before the loop's own came due.
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ state: "resting", sends: [{ sent: 1, woken: true }] });
    expect(fake.entries[0].status).toBe("open");
    // The loop's next, twenty seconds on: in the list by then, and cancelled.
    await wait(450);
    await m.proprLiveTick(now() + 22_000);
    expect(fake.entries[0].status).toBe("cancelled");
    await m.proprLiveTick(now() + 42_000);
    expect((await doc()).trades.filter((t) => t.state !== "done")).toHaveLength(0);
    // One that Propr never lists, sent by a woken pass and no longer wanted: left by the loop's pass a moment later,
    // written off once it has had its minute to show, as one the loop sent first is.
    fake.swallow = (o) => !o.reduceOnly;
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await woken();
    expect((await doc()).trades[0]).toMatchObject({ id: "t2", state: "resting", sends: [{ sent: 1, woken: true }] });
    await press("stop");
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "t2", state: "resting" });
    await m.proprLiveTick(now() + 62_000);
    expect((await doc()).trades[0]).toMatchObject({ id: "t2", state: "done", how: "switched off" });
  });
  it("a record kept before a send had its time is read as it always was", async () => {
    await begin();
    fake.swallow = (o) => !o.reduceOnly;
    await put(fresh());
    await woken();
    const kept = await doc();
    expect(kept.trades[0].sends[0]).toMatchObject({ sent: 1, woken: true, at: expect.any(Number) });
    const posts = fake.posts;
    await tick();
    expect(fake.posts).toBe(posts);
    // Without the time, the loop's next pass sends it again, as it does one it sent itself.
    delete kept.trades[0].sends[0].at;
    await store.set("meta", "proprLive", JSON.stringify(kept), iso(now()));
    await tick();
    expect(fake.posts).toBe(posts + 1);
    expect((await doc()).trades[0].sends[0].sent).toBe(2);
  });
  it("a fill a woken pass saw is not given up sooner than one the loop saw, its position not listed yet", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    const on = fake.positions.splice(0);
    const from = now();
    await m.proprLiveTick(from, true);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", filledWoken: true });
    // The loop's passes a second later and on: on main the third that counts comes a minute after the fill was seen.
    for (const s of [1, 21, 41]) await m.proprLiveTick(from + s * 1000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", gone: 2 });
    fake.positions.push(...on);
    await m.proprLiveTick(from + 61_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", gone: 0 });
    expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
  });
  it("remembers that a trade's stop went out though the pass fails on another call after it", async () => {
    await noStopListed();
    await put(fresh({ id: "t2", instrument: "ETH" }));
    fake.fail = (_method, path) => (path.includes("/margin-config/") ? 500 : null);
    const before = fake.posts;
    for (let i = 0; i < 5; i++) await expect(woken()).rejects.toThrow();
    expect(fake.posts).toBe(before + 1);
    expect((await doc()).trades[0].sends[0]).toMatchObject({ sent: 1, woken: true, orders: [{ type: "stop_market" }] });
  });
  it("closes a position once while Propr still lists it: again only by the loop, an interval after the close went out", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await press("close", "t1");
    // Closed, but the list of positions is behind: it keeps showing what was on.
    const was = { ...fake.positions[0] };
    const lag = () => fake.positions.splice(0, fake.positions.length, { ...was });
    const closes = () => fake.orders.filter((o) => o.closePosition && o.type === "market").length;
    await woken();
    expect(closes()).toBe(1);
    for (let i = 0; i < 4; i++) {
      lag();
      await woken();
    }
    // Nor by a pass of the loop's that comes a moment later.
    lag();
    await tick();
    lag();
    await tick();
    expect(closes()).toBe(1);
    lag();
    await m.proprLiveTick(now() + 22_000);
    expect(closes()).toBe(2);
  });
  it("remembers that an order went out though the pass fails further on: the next woken pass does not send it again", async () => {
    await begin();
    fake.swallow = (o) => !o.reduceOnly;
    await put(fresh());
    await put(fresh({ id: "t2", instrument: "ETH" }));
    // The second call's leverage cannot be read, which ends the pass.
    fake.fail = (_method, path) => (path.includes("/margin-config/") && fake.posts > 0 ? 500 : null);
    await expect(woken()).rejects.toThrow();
    expect(fake.posts).toBe(1);
    expect((await doc()).trades[0].sends[0]).toMatchObject({ sent: 1, woken: true, at: expect.any(Number) });
    for (let i = 0; i < 4; i++) await woken().catch(() => {});
    expect(fake.posts).toBe(1);
  });
  it("acts on a refusal a woken pass got a whole interval later, as on one the loop got", async () => {
    await begin();
    fake.attach = false;
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    fake.refuse = (o) => o.type === "stop_market";
    for (let i = 0; i < 4 && (await doc()).trades[0].sends[0]?.orders[0].type !== "stop_market"; i++) await woken();
    expect((await doc()).trades[0].sends[0]).toMatchObject({ sent: 1, woken: true, refused: expect.any(String) });
    // The loop's pass a moment later: the refusal is not counted yet, and no other stop is sent on its heels.
    const posts = fake.posts;
    await tick();
    expect((await doc()).trades[0].badStop ?? 0).toBe(0);
    expect((await doc()).trades[0].sends).toHaveLength(1);
    expect(fake.posts).toBe(posts);
    // Its next, twenty seconds on, counts it and sends the stop again.
    await m.proprLiveTick(now() + 22_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", badStop: 1 });
    expect(fake.posts).toBe(posts + 1);
  });
  it("never makes two of the loop's passes closer together than its interval: the one made after a woken pass starts the wait anew", async () => {
    await begin();
    await put(fresh({ id: "far", entry: 50, stop: 45 }));
    const from = fake.passes;
    loopEvery(700);
    const began = Date.now();
    const free = holdPropr();
    m.wakeProprLive(0, "press");
    expect(await seen(() => fake.held > 0)).toBe(true);
    // The loop's pass at 700 ms falls into the woken one, and is made when that ends, at 1000 ms.
    await wait(1000 - (Date.now() - began));
    free();
    expect(await seen(() => fake.passes === from + 3, 2000)).toBe(true);
    // Its next is 700 ms after that, not at 1400 ms where it was due before.
    expect(fake.passAt[from + 2] - fake.passAt[from + 1]).toBeGreaterThanOrEqual(650);
    expect(fake.passAt[from + 2] - fake.passAt[from + 1]).toBeLessThan(1000);
  });
  it("makes no pass on the heels of one of the loop's own that ran long", async () => {
    await begin();
    await put(fresh({ id: "far", entry: 50, stop: 45 }));
    const from = fake.passes;
    const free = holdPropr();
    loopEvery(500);
    const began = Date.now();
    // The loop's pass at 500 ms is still reading when its next two come due, at 1000 and 1500 ms.
    expect(await seen(() => fake.held > 0)).toBe(true);
    await wait(1600 - (Date.now() - began));
    free();
    expect(await seen(() => fake.passes === from + 1, 300)).toBe(true);
    // Nothing follows it before the pass at 2000 ms.
    await wait(1900 - (Date.now() - began));
    expect(fake.passes).toBe(from + 1);
    expect(await seen(() => fake.passes === from + 2, 400)).toBe(true);
  });
  it("counts only the loop's own passes toward the account being gone", async () => {
    await begin();
    await put(fresh());
    await tick();
    expect((await doc()).trades[0].state).toBe("resting");
    // Not in Propr's list, and looked at many times within moments: nothing is switched off.
    fake.noAccount = true;
    for (let i = 0; i < 8; i++) await woken();
    expect(await doc()).toMatchObject({ on: true, trades: [{ state: "resting" }] });
    // Four of the loop's own leave it too; the fifth takes the challenge as ended, as before.
    for (let i = 0; i < 4; i++) await tick();
    expect(await doc()).toMatchObject({ on: true, trades: [{ state: "resting" }] });
    for (let i = 0; i < 8; i++) await woken();
    expect((await doc()).on).toBe(true);
    await tick();
    expect(await doc()).toMatchObject({ on: false, halted: "the challenge is no longer active", trades: [{ state: "done" }] });
  });
  it("a Test wakes no pass; Stop does", async () => {
    m.startProprLive(3_600_000);
    expect((await press("test")).status).toBe(200);
    const asks = fake.asks;
    await wait(500);
    expect(fake.asks).toBe(asks);
    expect((await press("stop")).status).toBe(200);
    expect(await seen(() => fake.asks > asks)).toBe(true);
  });
  it("a pass woken by a write waits two seconds after the pass before; one the owner pressed for does not", async () => {
    await begin();
    m.startProprLive(3_600_000);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const edit = (i: number) => applyCallWrites([{ op: "set", collection: "trades", id: "far", data: fresh({ id: "far", entry: 50, stop: 45, note: `edit ${i}` }) }]);
    const from = fake.passes;
    await edit(1);
    expect(await seen(() => fake.passes === from + 1)).toBe(true);
    await edit(2);
    expect(await seen(() => fake.passes === from + 2)).toBe(true);
    // From when one pass asked to when the next did: the pass itself and two seconds after its end.
    expect(fake.passAt[from + 1] - fake.passAt[from]).toBeGreaterThanOrEqual(2000);
    expect((await press("scale", "far", { x: 0.5 })).status).toBe(200);
    expect(await seen(() => fake.passes === from + 3, 1000)).toBe(true);
    expect(fake.passAt[from + 2] - fake.passAt[from + 1]).toBeLessThan(1000);
  }, 15_000);
  it("asks for Hyperliquid's prices beside Propr's lists, not after them, and reads them anew when the lists were slow", async () => {
    await begin();
    await put(fresh());
    await tick();
    await tick();
    const prices = () => venueAsked.filter((x) => x === "allMids").length;
    /** One pass with Propr's lists held back for `ms`: how often prices were asked for before the lists came, and in all. */
    const pass = async (ms: number) => {
      venueAsked.length = 0;
      let free = () => {};
      fake.hold = new Promise<void>((r) => (free = r));
      fake.holdOnly = (method) => method === "GET";
      const made = tick();
      await new Promise((r) => setTimeout(r, ms));
      const before = prices();
      fake.hold = null;
      free();
      await made;
      return [before, prices()];
    };
    // The order rests, so the pass needs its price: on its way while the lists still are, and not asked for twice.
    expect(await pass(40)).toEqual([1, 1]);
    // The lists came long after the prices: those are not used for an order, and are read again.
    m.setAhead(30);
    expect(await pass(120)).toEqual([1, 2]);
    // Prices that could not be read at the start are asked for again when they are needed, as they always were.
    m.setAhead(1500);
    venueDown.mids = true;
    const down = await pass(120);
    // Read while they are waited for, a failure stands: no more is asked of a venue in trouble than before.
    const waited = await pass(0);
    venueDown.mids = false;
    expect(down[0]).toBeGreaterThan(0);
    expect(down[1]).toBe(2 * down[0]);
    expect(waited[1]).toBe(down[0]);
    // A pass that needs none asks for none, and neither does the one after it.
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    venueAsked.length = 0;
    await tick();
    expect(prices()).toBe(0);
  });
  it("makes ten passes a minute for what the owner presses, and leaves the rest to the loop", async () => {
    await begin();
    await put(fresh({ id: "far", entry: 50, stop: 45 }));
    await tick();
    m.startProprLive(3_600_000);
    const from = fake.passes;
    for (let i = 0; i < 13; i++) {
      expect((await press("scale", "far", { x: i % 2 ? 1 : 0.5 })).status).toBe(200);
      const had = fake.passes;
      await seen(() => fake.passes > had, 300);
      expect(fake.passes - from).toBe(Math.min(i + 1, 10));
    }
  }, 15_000);
  it("asks five times more while the other server holds the lock, then leaves it to the loop", async () => {
    await begin();
    m.startProprLive(3_600_000);
    const { sql } = await import("../server/db");
    let free = () => {};
    const held = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(7205512)`;
      await new Promise<void>((r) => (free = r));
    });
    await wait(100);
    // Each try for the lock is a transaction of its own.
    const tries = vi.spyOn(sql, "begin");
    try {
      m.wakeProprLive(0, "press");
      // The first, and five more a second apart.
      expect(await seen(() => tries.mock.calls.length === 6, 8000)).toBe(true);
      await wait(2500);
      expect(tries.mock.calls.length).toBe(6);
    } finally {
      tries.mockRestore();
      free();
      await held;
    }
    // Nothing was put off for when the lock is free: the next pass is the loop's.
    const passes = fake.passes;
    await wait(1500);
    expect(fake.passes).toBe(passes);
  }, 20_000);
  it("asked for during a pass, one more follows it", async () => {
    await begin();
    m.startProprLive(3_600_000);
    m.setWakeGap(0);
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const from = fake.passes;
    const free = holdPropr();
    m.wakeProprLive(0, "press");
    expect(await seen(() => fake.held > 0)).toBe(true);
    // Written while that pass is still reading: its wake comes due during the pass.
    await applyCallWrites([{ op: "set", collection: "trades", id: "far", data: fresh({ id: "far", entry: 50, stop: 45 }) }]);
    await wait(400);
    expect(fake.passes).toBe(from);
    free();
    expect(await seen(() => fake.passes === from + 2)).toBe(true);
    await wait(500);
    expect(fake.passes).toBe(from + 2);
  });
  it("drops a refused order and says why", async () => {
    await begin();
    fake.refuse = () => true;
    await put(fresh());
    await tick();
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "refused: 1 bad quantity" });
  });
  it("Stop cancels what is waiting and keeps the stop of what is open", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await press("stop");
    await put(fresh({ id: "t2" }));
    await tick();
    expect(fake.entries).toHaveLength(1);
    expect(fake.on.map((o) => o.type)).toEqual(["stop_market", "take_profit_limit"]);
    expect((await doc()).trades[0].state).toBe("open");
  });
  it("closes everything and switches off at the day's loss limit", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    fake.positions[0].unrealizedPnl = "-131";
    await tick();
    expect(await doc()).toMatchObject({ on: false, halted: expect.stringMatching(/loss limit/) });
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
  });
  it("sends other markets only after their own test, a low-timeframe trade small, under their whole name", async () => {
    await begin();
    const gold = (id: string) => fresh({ id, instrument: "XAU", entry: 2990, stop: 2960, target: 3100, tf: "15m" });
    fake.mark = 3000;
    await put(gold("g1"));
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).decisions).toEqual([]);
    await put(fresh({ id: "g1", status: "closed" }));
    fake.shortNames = true;
    expect((await press("testOther")).status).toBe(200);
    expect(fake.on).toEqual([]);
    expect((await doc()).testOther!.fee).toBeCloseTo(0.2 / (2 * 0.02 * 3000));
    expect((await doc()).on).toBe(true);
    fake.orders = [];
    await put(gold("g2"));
    await tick();
    await tick();
    expect(fake.entries).toHaveLength(1);
    expect(fake.entries[0]).toMatchObject({ asset: "xyz:GOLD", price: "2990" });
    const t = (await doc()).trades[0];
    expect(t.sends).toEqual([]);
    expect(t.ticket.risk).toBeGreaterThan(2.3);
    expect(t.ticket.risk).toBeLessThanOrEqual(2.5);
    // A clear one on a higher timeframe goes out at a crypto trade's risk, also when it rested small before. Not taken
    // back while it could not go straight out again: just after a start, its price unread, or no room in the day.
    await put({ ...gold("g2"), tf: "4h" });
    const stays = async () => {
      for (let i = 0; i < 3; i++) await tick();
      expect(fake.on.filter((o) => !o.reduceOnly).map((o) => o.orderId)).toEqual([fake.entries[0].orderId]);
    };
    m.setBegan(now());
    await stays();
    m.setBegan(0);
    venueDown.mids = true;
    await stays();
    venueDown.mids = false;
    // 262 of 275 lost in all: room for the small one alone.
    fake.fills = [{ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: "-262", fee: "0", executedAt: iso(now() - 2 * 86_400_000) }] as never;
    await stays();
    fake.fills = [];
    for (let i = 0; i < 4; i++) await tick();
    const on = fake.on.filter((o) => !o.reduceOnly);
    expect(on).toHaveLength(1);
    expect((await doc()).trades).toHaveLength(1);
    expect((await doc()).trades[0]).toMatchObject({ id: "g2", clear: true });
    expect((await doc()).trades[0].ticket.risk).toBeGreaterThan(19);
    expect((await doc()).trades[0].ticket.risk).toBeLessThanOrEqual(20);
    const sent = fake.entries.length;
    for (let i = 0; i < 4; i++) await tick();
    expect(fake.entries).toHaveLength(sent);
  });
  it("sends a futures call and a coach's level at the index's own price", async () => {
    await begin();
    fake.mark = 7000;
    // The bar that has closed when the tick runs, 2 s from now.
    const at = Math.floor((now() + 2000) / 300_000) * 300;
    const bars = (src: string, base: number, upTo: number, later = 0) => {
      const t = Array.from({ length: 40 }, (_, i) => upTo - (40 - i) * 300);
      const flat = (x: number) => t.map(() => x);
      return JSON.stringify({ instrument: "X", tf: 300, t, o: flat(base), h: flat(base + 2), l: flat(base - 2), c: flat(base), updatedAt: at, fetchedAt: Math.floor(now() / 1000) + 5 + later, src });
    };
    await store.set("candles", "SPX@5m", bars("hyperliquid-tradfi", 7000, at), iso(now()));
    await store.set("candles", "ES@5m", bars("yahoo", 7015, at - 900), iso(now()));
    await store.set("meta", "pilotPrefs", JSON.stringify({ levelSources: ["coach-a"], instruments: ["ES"] }), iso(now()));
    const live = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...live, testOther: { at: "", state: "passed", steps: [], fee: 0.0001 } }), iso(now()));
    await put(fresh({ id: "e1", instrument: "ES", entry: 6990, stop: 6960, target: 7100 }));
    await tick();
    const roll = (await import("../shared/propr-other")).contractRoll(now());
    if (roll) return expect(fake.entries).toEqual([]);
    expect(fake.entries.map((o) => o.price)).toEqual(["6975"]);
    expect(fake.on.find((o) => o.type === "stop_market")!.triggerPrice).toBe("6945");
    // The coach moves his stop, in his own prices.
    fake.fill(fake.entries[0]);
    await tick();
    await put(fresh({ id: "e1", instrument: "ES", status: "open", entry: 6990, stop: 6960, target: 7100, events: [{ at: iso(now() + 5000), kind: "stop", price: 6980 }] as never }));
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 10_000);
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["6965"]);
    await put(fresh({ id: "e1", instrument: "ES", status: "win" }));
    for (let i = 0; i < 4; i++) await tick();
    expect(fake.on).toEqual([]);
    // A box near price, his numbers; one far away waits.
    const box = (price: number) => ({ label: "Box", price, priceHigh: price + 5, tradable: true });
    await store.set("calls", "c1", JSON.stringify({ id: "c1", source: "coach-a", date: iso(now()).slice(0, 10), items: [{ instrument: "ES", at: iso(now()), levels: [box(7000), box(6800)] }] }), iso(now()));
    fake.orders = [];
    await tick();
    expect(fake.entries).toEqual([]);
    // Worked from the next finished bar on.
    await store.set("candles", "SPX@5m", bars("hyperliquid-tradfi", 7000, at + 300, 300), iso(now()));
    await m.proprLiveTick((at + 301) * 1000);
    expect(fake.entries.map((o) => o.price)).toEqual(["6990"]);
    expect((await doc()).trades[0]).toMatchObject({ id: expect.stringMatching(/^lv:limit:/), state: "resting" });
  });
  describe("a coach's levels", () => {
    /** Finished bars and prices of the index perp and its future, and the coach's boxes; the clock is moved by hand. */
    let at = 0;
    let price = 7000;
    /** The lowest of the last finished bar. */
    let low = 6998;
    const five = 300_000;
    const bars = async () => {
      const upTo = Math.floor(at / five) * 300;
      const of = (src: string, add: number, end: number) => {
        const t = Array.from({ length: 40 }, (_, i) => end - (40 - i) * 300);
        const flat = (x: number) => t.map(() => 7000 + add + x);
        return JSON.stringify({ instrument: "X", tf: 300, t, o: flat(0), h: flat(2), l: t.map((_, i) => (i === 39 ? low : 6998) + add), c: flat(0), updatedAt: upTo, fetchedAt: Math.floor(at / 1000) + 5, src });
      };
      await store.set("candles", "SPX@5m", of("hyperliquid-tradfi", 0, upTo), iso(at));
      await store.set("candles", "ES@5m", of("yahoo", 15, upTo - 900), iso(at));
    };
    const box = (p: number) => ({ label: "Box", price: p + 10, priceHigh: p + 15, tradable: true });
    /** Boxes given by the perp price their order rests at when bought. */
    const boxes = (...ps: number[]) => store.set("calls", "c1", JSON.stringify({ id: "c1", source: "coach-a", date: iso(at).slice(0, 10), items: [{ instrument: "ES", at: iso(at), levels: ps.map(box) }] }), iso(at));
    const pass = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        at += 20_000;
        fake.mark = price;
        index = String(price);
        await bars();
        await m.proprLiveTick(at);
      }
    };
    const resting = () => fake.on.filter((o) => !o.reduceOnly && /^limit$/i.test(o.type)).map((o) => Number(o.price));
    let clock: ReturnType<typeof vi.spyOn> | null = null;
    beforeEach(async () => {
      // A day no futures contract changes on.
      at = Date.UTC(2027, 0, 13, 15, 0, 2);
      clock = vi.spyOn(Date, "now").mockImplementation(() => at);
      price = 7000;
      low = 6998;
      await begin();
      await store.set("meta", "pilotPrefs", JSON.stringify({ levelSources: ["coach-a"], instruments: ["ES"] }), iso(at));
      const live = await doc();
      await store.set("meta", "proprLive", JSON.stringify({ ...live, testOther: { at: "", state: "passed", steps: [], fee: 0.0001 } }), iso(at));
    });
    afterEach(() => {
      clock?.mockRestore();
      index = "7000";
    });

    it("go out again when price comes back after it had left them", async () => {
      await boxes(6985);
      await pass(17);
      expect(resting()).toEqual([6985]);
      price = 7065;
      await pass(4);
      expect(resting()).toEqual([]);
      price = 7000;
      await pass(3);
      expect(resting()).toEqual([6985]);
      // Not one that a finished bar has touched meanwhile, nor one whose day is over.
      price = 7065;
      await pass(4);
      expect(resting()).toEqual([]);
      low = 6984;
      price = 7000;
      await pass(3);
      expect(resting()).toEqual([]);
    });
    it("go out again too when price stops between the entry's own distance and the rounded one's", async () => {
      // 6984.96, sent as 6985: at 7055.54 the first is 1 % away, the second is not.
      await boxes(6984.96);
      await pass(17);
      expect(resting()).toEqual([6985]);
      price = 7055.54;
      await pass(4);
      expect(resting()).toEqual([]);
      price = 7000;
      await pass(3);
      expect(resting()).toEqual([6985]);
    });
    it("the one price has come clearly nearer to takes the resting order's place, one order at a time", async () => {
      await boxes(6972, 6985);
      await pass(17);
      expect(resting()).toEqual([6985]);
      // Nearer to the lower one, not by enough: they do not trade places at every tick between them.
      await boxes(6985, 6972, 6980);
      await pass(17);
      expect(resting()).toEqual([6985]);
      expect(fake.entries).toHaveLength(1);
      // A box above the price is sold at its lower edge, 7013; price goes to it.
      await boxes(6985, 6972, 6980, 7018);
      await pass(17);
      expect(resting()).toEqual([6985]);
      price = 7008;
      const most: number[] = [];
      for (let i = 0; i < 4; i++) {
        await pass();
        most.push(resting().length);
      }
      expect(resting()).toEqual([7013]);
      expect(Math.max(...most)).toBe(1);
      const sale = (await doc()).trades.filter((t) => t.state !== "done");
      expect(sale).toMatchObject([{ state: "resting", ticket: { side: "short" } }]);
      // And back: the first is not put aside for having made room.
      price = 6990;
      await pass(4);
      expect(resting()).toEqual([6985]);
    });
    it("the nearest goes out first, whichever is listed first", async () => {
      // Bought at 6980, 20 away; sold at 7016, 16 away.
      await boxes(6980, 7021);
      await pass(17);
      expect(resting()).toEqual([7016]);
      expect(fake.entries).toHaveLength(1);
    });
    it("makes room only for one that can go out", async () => {
      await boxes(6985);
      await pass(17);
      await boxes(6985, 7018);
      await pass(17);
      price = 7008;
      // With fees like these the nearer one's stop is too near: refused, and what rests stays.
      const live = await doc();
      await store.set("meta", "proprLive", JSON.stringify({ ...live, testOther: { ...live.testOther, fee: 0.01 } }), iso(at));
      await pass(4);
      expect(resting()).toEqual([6985]);
      expect(fake.entries).toHaveLength(1);
    });
    it("makes no room beside an order set by hand on Propr: the market is taken either way", async () => {
      await boxes(6985);
      await pass(17);
      await boxes(6985, 7018);
      await pass(17);
      price = 7008;
      // Far below, on the same market.
      fake.orders.push({ ...fake.on.find((o) => !o.reduceOnly)!, orderId: "H1", intentId: "01HZZZZZZZZZZZZZZZZZZZZZZZ", orderGroupId: "H", price: "6900" });
      await pass(4);
      expect(resting()).toEqual([6985, 6900]);
      // Nor beside one that waits for its trigger.
      Object.assign(fake.orders.find((o) => o.orderId === "H1")!, { type: "stop_market", price: null, triggerPrice: "7100" });
      await pass(4);
      expect(resting()).toEqual([6985]);
      // Nor beside one the other way: Propr nets the two, so it takes the market too.
      Object.assign(fake.orders.find((o) => o.orderId === "H1")!, { type: "limit", price: "7100", triggerPrice: null, side: "sell", positionSide: "short" });
      await pass(4);
      expect(resting()).toEqual([6985, 7100]);
      expect(fake.on.some((o) => o.orderId === "H1")).toBe(true);
      fake.orders = fake.orders.filter((o) => o.orderId !== "H1");
      await pass(4);
      expect(resting()).toEqual([7013]);
    });
    it("a pullback after a confirmation neither makes room nor is taken back for its distance", async () => {
      await boxes(6985, 7018);
      await pass(17);
      expect(resting()).toEqual([7013]);
      const live = await doc();
      const id = live.trades[0].id.replace("lv:limit:", "lv:confirm:");
      // The same order, as one sent for a confirmed level: its ids on Propr are made of the call's.
      await store.set("meta", "proprLive", JSON.stringify({ ...live, trades: [{ ...live.trades[0], id }] }), iso(at));
      for (const o of fake.orders) for (const part of ["entry", "stop"]) if (o.intentId === m.idOf("acc", live.trades[0].at, live.trades[0].id, part)) o.intentId = m.idOf("acc", live.trades[0].at, id, part);
      price = 6990;
      await pass(4);
      expect(resting()).toEqual([7013]);
      price = 6930;
      await pass(4);
      expect(resting()).toEqual([7013]);
    });
    it("one the owner gave his own stop and target is not taken back to go out again without them", async () => {
      await boxes(6985, 7018);
      await pass(17);
      const live = await doc();
      expect(resting()).toEqual([7013]);
      await store.set("meta", "proprLive", JSON.stringify({ ...live, trades: live.trades.map((t) => ({ ...t, mine: { stop: 7040, target: 6950 } })) }), iso(at));
      price = 6990;
      await pass(4);
      expect(resting()).toEqual([7013]);
    });
    it("one not listed yet is waited for: never two orders with one of them followed by nobody", async () => {
      await boxes(6985, 7018);
      for (let i = 0; i < 20 && !fake.entries.length; i++) await pass();
      expect(resting()).toEqual([7013]);
      // Propr has it, its list does not show it for two and a half minutes.
      for (const o of fake.orders) o.listedFrom = at + 150_000;
      price = 6990;
      await pass(7);
      expect(resting()).toEqual([7013]);
      await pass(5);
      expect(resting()).toEqual([6985]);
      expect((await doc()).trades.filter((t) => t.state !== "done")).toMatchObject([{ ticket: { entry: 6985 } }]);
    });
    it("one that filled while it was to make room is kept, with its stop", async () => {
      await boxes(6985, 7018);
      await pass(17);
      const first = resting()[0];
      expect([6985, 7013]).toContain(first);
      price = first === 6985 ? 7008 : 6990;
      // Its order fills as the cancel is on its way.
      fake.fail = (method, path) => {
        if (/cancel/.test(path) || method === "DELETE") {
          const o = fake.on.find((x) => Number(x.price) === first && !x.reduceOnly);
          if (o) fake.fill(o);
        }
        return null;
      };
      await pass(4);
      fake.fail = null;
      await pass(3);
      expect(fake.positions.filter((p) => Number(p.quantity) > 0)).toHaveLength(1);
      expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
      expect(resting()).toEqual([]);
      expect((await doc()).trades.filter((t) => t.state !== "done")).toMatchObject([{ state: "open" }]);
    });
    it("do not go out again once a day has passed since they were seen", async () => {
      await boxes(6985);
      await pass(17);
      expect(resting()).toEqual([6985]);
      price = 7065;
      await pass(4);
      at += 24 * 3600_000;
      price = 7000;
      await pass(3);
      expect(resting()).toEqual([]);
    });
  });
  it("takes what the coaches already have on or waiting, when price is near, and gives it back when price leaves", async () => {
    await begin();
    const days = (n: number) => iso(now() - n * 86_400_000);
    await put(fresh({ id: "far", postedAt: days(3), entry: 90, stop: 85 }));
    await put(fresh({ id: "old", postedAt: days(8) }));
    bars.BTC = [{ t: now() - 86_400_000, c: 101 }];
    await put(fresh({ id: "on", instrument: "BTC", postedAt: days(2), status: "open" }));
    await tick();
    expect((await doc()).trades.map((t) => t.id)).toEqual(["on"]);
    expect((await doc()).waiting).toEqual([{ id: "far", source: "coach-a", instrument: "ABC", side: "long", entry: 90, off: 0.109 }]);
    mids.ABC = "91";
    await tick();
    expect((await doc()).trades.map((t) => t.id)).toEqual(["far", "on"]);
    mids.ABC = "107";
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades.map((t) => t.id)).toEqual(["on"]);
    expect((await doc()).waiting).toHaveLength(1);
    mids.ABC = "91";
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "far", state: "resting" });
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "limit")).toHaveLength(1);
  });
  it("does not take a list of calls that came back empty for every coach being out", async () => {
    await begin();
    await put(fresh({ id: "st", entry: 100, stop: 95 }));
    await tick();
    expect(fake.on.filter((o) => o.type === "limit")).toHaveLength(1);
    // The connections drop as the calls are asked for: no rows, and no error.
    const real = store.list;
    let lost = 0;
    store.list = async (collection, since) => (collection === "trades" ? (lost++, []) : real.call(store, collection, since));
    try {
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + i * 20_000).catch((err) => expect(String(err)).toContain("trades could not be read"));
    } finally {
      store.list = real;
    }
    expect(lost).toBe(3);
    for (let i = 3; i < 6; i++) await m.proprLiveTick(now() + i * 20_000);
    expect(fake.on.filter((o) => o.type === "limit")).toHaveLength(1);
    expect((await doc()).trades).toMatchObject([{ id: "st", state: "resting" }]);
    // The last call really deleted: its order is taken back.
    await store.remove("trades", "st");
    for (let i = 6; i < 9; i++) await m.proprLiveTick(now() + i * 20_000);
    expect(fake.on).toEqual([]);
  });
  it("shows what is on the account while switched off, its own trades or not", async () => {
    await begin();
    await press("stop");
    fake.positions = [{ positionId: "hand", base: "BTC", positionSide: "long", quantity: "0.01", entryPrice: "100", markPrice: "90", unrealizedPnl: "-12.5", marginUsed: "1" } as never];
    await m.proprLiveTick(now() + 120_000);
    expect(await doc()).toMatchObject({ total: -12.5, positions: [{ id: "hand", coin: "BTC", side: "long", mark: 90, pnl: -12.5 }] });
    expect(fake.on).toEqual([]);
  });
  it("reads the size of an attempt that has not traded yet: no phase active, the current one named by its other id", async () => {
    fake.phaseOf = () => ({ currentPhaseId: "ap1", phases: [{ attemptPhaseId: "ap2", phaseId: "ph2", order: 2, status: "not_started", startingBalance: "0" }, { attemptPhaseId: "ap1", phaseId: "ph1", order: 1, status: "not_started", startingBalance: "25000" }] });
    expect((await press("test")).status).toBe(200);
    expect((await doc()).size).toBe(25000);
    fake.phaseOf = () => ({ currentPhaseId: null, phases: [{ attemptPhaseId: "ap1", phaseId: "ph1", order: 1, status: "not_started", startingBalance: "10000" }] });
    expect((await press("test")).status).toBe(200);
    expect((await doc()).size).toBe(10000);
  });
  it("gets in at the price now when the coach is already in, and never rests at his entry for a retest", async () => {
    await begin();
    await put(fresh({ id: "in", status: "open" }));
    await tick();
    // The stand-in fills an order through the price at once.
    expect(fake.entries[0]).toMatchObject({ type: "limit", price: "101.2", status: "filled" });
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "in", state: "open", ticket: { market: true, stop: 95 } });
    // One that waited at the entry while the coach got in is taken back, and looked at again at the price now.
    await put(fresh({ id: "w", instrument: "BTC", entry: 100, stop: 95 }));
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "w", state: "resting" });
    await put(fresh({ id: "w", instrument: "BTC", entry: 100, stop: 95, status: "open" }));
    mids.BTC = "104";
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 90_000);
    expect(fake.on.filter((o) => o.base === "BTC")).toEqual([]);
    expect((await doc()).decisions.find((d) => d.id === "w")).toMatchObject({ ticket: null, why: "price has left the entry" });
  });
  it("waits for a breakout to get to its entry, then takes it at the price now, not on a pullback", async () => {
    await begin();
    mids.ABC = "98";
    await put(fresh({ id: "bo", entry: 100, stop: 95, target: 115 }));
    await tick();
    await tick();
    // Nothing sent, and not put aside: it waits.
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "bo", cond: "waits for a breakout" });
    expect((await doc()).decisions.find((d) => d.id === "bo")).toBeUndefined();
    // Through the entry: in at the market, with its stop.
    mids.ABC = "100.4";
    fake.mark = 100.4;
    await tick();
    expect(fake.entries[0]).toMatchObject({ type: "limit", status: "filled" });
    expect(Number(fake.entries[0].price)).toBeGreaterThan(100.4);
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "bo", state: "open", ticket: { market: true, stop: 95 } });
    expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
  });
  it("takes back a breakout order that did not fill and looks again at the price now", async () => {
    await begin();
    mids.ABC = "98";
    await put(fresh({ id: "bo", entry: 100, stop: 95, target: 115 }));
    await tick();
    // Through the entry, but the order rests: price moved on before it got there.
    mids.ABC = "100.4";
    fake.mark = 101;
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "bo", state: "resting", ticket: { market: true } });
    const first = fake.entries[0].price;
    // Run past it: the order is pulled, and it waits for price to come back near.
    mids.ABC = "103";
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 90_000 + i * 20_000);
    expect(fake.on.filter((o) => o.type === "limit")).toEqual([]);
    expect((await doc()).trades).toEqual([]);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "bo", cond: "price is past the breakout" });
    expect(first).toBeDefined();
  });
  it("forgets a breakout when the coach changes the call or adds a condition", async () => {
    await begin();
    mids.ABC = "99";
    await put(fresh({ id: "ed", entry: 100, stop: 95, target: 115 }));
    await tick();
    expect((await doc()).broke?.ed).toEqual({ side: "long", entry: 100 });
    // He moves the entry under the price: a pullback order there, not a buy at the price now.
    await put(fresh({ id: "ed", entry: 97, stop: 92, target: 115 }));
    mids.ABC = "98";
    fake.mark = 98;
    await tick();
    expect(fake.entries.at(-1)).toMatchObject({ type: "limit", price: "97", status: "open" });
    expect((await doc()).broke?.ed).toBeUndefined();
    expect((await doc()).trades[0].ticket).not.toHaveProperty("market");
    // A condition added later, beyond the entry: the entry is the pullback after it, a resting order.
    mids.BTC = "99";
    await put(fresh({ id: "cd", instrument: "BTC", entry: 100, stop: 95, target: 115 }));
    await tick();
    expect((await doc()).broke?.cd).toBeDefined();
    await put(fresh({ id: "cd", instrument: "BTC", entry: 100, stop: 95, target: 115, trigger: "above 104", triggerPrice: 104, triggerDir: "above" }));
    mids.BTC = "104.5";
    await tick();
    mids.BTC = "100.5";
    await tick();
    expect((await doc()).broke?.cd).toBeUndefined();
    const cd = (await doc()).trades.find((t) => t.id === "cd")!;
    expect(cd.ticket).toMatchObject({ entry: 100 });
    expect(cd.ticket).not.toHaveProperty("market");
  });
  it("checks a condition anew when the coach changes it after it was met", async () => {
    await begin();
    mids.ABC = "97";
    const call = (x: object) => fresh({ id: "ch", entry: 100, stop: 95, target: 115, triggerDir: "above", ...x } as never);
    await put(call({ trigger: "above 98", triggerPrice: 98 }));
    await tick();
    mids.ABC = "98.5";
    await tick();
    expect((await doc()).triggered?.ch).toBeDefined();
    // Now he wants price above 102 first: 100.1 is not it, and nothing is bought.
    await put(call({ trigger: "above 102", triggerPrice: 102 }));
    // The paper pilot still holds its old word that the condition was met: not taken for the changed one.
    await store.set("meta", "pilot", JSON.stringify({ positions: [{ id: "ch", state: "waiting", via: "limit" }] }), iso(now()));
    mids.ABC = "100.1";
    fake.mark = 100.1;
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).triggered?.ch).toBeUndefined();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.find((w) => w.id === "ch")?.cond).toBe("above 102");
  });
  it("trades a waiting call as the owner set it: his condition first, his entry, and looks again after his edit", async () => {
    await begin();
    // No condition from the coach, and the paper pilot already counts it as waiting at its entry.
    await store.set("meta", "pilot", JSON.stringify({ positions: [{ id: "ow", state: "waiting", via: "limit" }] }), iso(now()));
    const base = { id: "ow", entry: 100, stop: 95, target: 115 };
    await put(fresh({ ...base, own: { cond: { said: "above 103", price: 103 }, editedAt: iso(now()) } } as never));
    await tick();
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.find((w) => w.id === "ow")?.cond).toBe("above 103");
    // Met: his entry is the pullback after it.
    mids.ABC = "103.5";
    fake.mark = 103.5;
    await tick();
    expect(fake.entries.at(-1)).toMatchObject({ type: "limit", price: "100", status: "open" });
    // He moves the entry: the order is taken back and goes out again at his price.
    await put(fresh({ ...base, own: { cond: { said: "above 103", price: 103 }, entry: 101, editedAt: iso(now()), at: { entry: iso(now()) } } } as never));
    for (let i = 0; i < 4; i++) await tick();
    expect(fake.on.filter((o) => o.type === "limit").map((o) => o.price)).toEqual(["101"]);
    // A call put aside (no stop) is looked at again once he gives it one.
    await put(fresh({ id: "ns", instrument: "BTC", entry: 100, stop: undefined, target: 115 } as never));
    await tick();
    expect((await doc()).decisions.find((d) => d.id === "ns")).toMatchObject({ ticket: null });
    await put(fresh({ id: "ns", instrument: "BTC", entry: 100, stop: undefined, target: 115, own: { stop: 96, editedAt: iso(now() + 60_000), at: { stop: iso(now()) } } } as never));
    for (let i = 0; i < 2; i++) await m.proprLiveTick(now() + 61_000 + i * 20_000);
    expect((await doc()).trades.find((t) => t.id === "ns")).toMatchObject({ ticket: { stop: 96 }, mine: { stop: 96 } });
    // Filled, and he then drags the stop on the call sheet: the position's stop stays where the trade has it.
    const order = fake.on.find((o) => o.base === "BTC" && o.type === "limit")!;
    fake.fill(order);
    await m.proprLiveTick(now() + 120_000);
    await put(fresh({ id: "ns", instrument: "BTC", entry: 100, stop: undefined, target: 115, own: { stop: 99.5, editedAt: iso(now() + 130_000), at: { stop: iso(now()) } } } as never));
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 140_000 + i * 20_000);
    expect((await doc()).trades.find((t) => t.id === "ns")).toMatchObject({ state: "open", stop: 96 });
    expect(fake.on.filter((o) => o.base === "BTC" && o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["96"]);
  });
  it("looks again at a call saved without a stop once it has one, and judges it as any other", async () => {
    await begin();
    const calls = [
      { id: "w", entry: 100 },
      { id: "in", instrument: "BTC", entry: 100, status: "open" as const },
      { id: "gone", instrument: "ETH", entry: 90, status: "open" as const },
      // Said two days ago: price may have been through its stop since. One that still waits is taken all the same.
      { id: "old", instrument: "SOL", entry: 100, status: "open" as const, postedAt: iso(now() - 48 * 3600_000) },
    ];
    for (const c of calls) await put(fresh({ ...c, stop: undefined, target: 115 } as never));
    await tick();
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).decisions.map((d) => d.why)).toEqual(Array(4).fill("no usable entry and stop"));
    // Worked out later. The last one's price has left by then.
    for (const c of calls) await put(fresh({ ...c, stop: c.entry - 10, target: 115, inferred: ["stop"] } as never));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id).sort()).toEqual(["in", "w"]);
    expect(d.trades.map((t) => t.ticket.risk).every((r) => r < 60)).toBe(true);
    expect(d.decisions.find((x) => x.id === "gone")).toMatchObject({ ticket: null, why: "price has left the entry" });
    expect(d.decisions.find((x) => x.id === "old")).toMatchObject({ ticket: null, why: "no usable entry and stop" });
    expect(d.decisions).toHaveLength(4);
  });
  it("sends a waiting limit whose target price was already past when he said it, and not one that ran without us", async () => {
    await begin();
    const said = now() - 5 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    Object.assign(mids, { BTC: "109", ETH: "109", SOL: "109" });
    bars.BTC = [{ t: at(0), c: 108 }, { t: at(4), c: 109 }];
    bars.ETH = [{ t: at(0), c: 103 }, { t: at(4), c: 109 }];
    delete bars.SOL;
    for (const instrument of ["BTC", "ETH", "SOL"]) await put(fresh({ id: instrument, instrument, entry: 100, stop: 98, target: 106, postedAt: iso(said) }));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id)).toEqual(["BTC"]);
    expect(fake.entries.at(-1)).toMatchObject({ base: "BTC", type: "limit", price: "100", status: "open" });
    expect(d.decisions.find((x) => x.id === "ETH")).toMatchObject({ ticket: null, why: "price got to the target first" });
    // Its candles could not be read: it waits.
    expect(d.waiting?.find((w) => w.id === "SOL")?.cond).toBe("no live price");
  });
  it("sends such a limit at its coach's size, and at the usual one where the day has no room for that", async () => {
    await begin();
    const usual = (await doc()).size * PROPR_LIMITS.risk;
    const said = now() - 5 * 3600_000;
    mids.BTC = mids.ETH = "109";
    bars.BTC = bars.ETH = [{ t: Math.floor(said / 900_000) * 900_000, c: 108 }];
    expect((await press("coach", "coach-a", { risk: usual * 2 })).status).toBe(200);
    const call = { entry: 100, stop: 98, target: 106, postedAt: iso(said) };
    await put(fresh({ id: "BTC", instrument: "BTC", ...call }));
    await tick();
    const risk = async (id: string) => (await doc()).trades.find((t) => t.id === id)!.ticket.risk;
    expect(await risk("BTC")).toBeGreaterThan(usual * 1.8);
    // With this lost, there is room for the usual size only.
    fake.fills.push({ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: String(-usual * 4.4), fee: "0", executedAt: iso(now()) } as never);
    await put(fresh({ id: "ETH", instrument: "ETH", ...call }));
    await tick();
    expect(await risk("ETH")).toBeGreaterThan(usual * 0.9);
    expect(await risk("ETH")).toBeLessThanOrEqual(usual);
  });
  it("asks the same of a short, and drops a plan that price has been back to since", async () => {
    await begin();
    const said = now() - 5 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    Object.assign(mids, { BTC: "92", ETH: "92", SOL: "109" });
    bars.BTC = [{ t: at(0), c: 93 }, { t: at(4), c: 92 }];
    bars.ETH = [{ t: at(0), c: 97 }, { t: at(4), c: 92 }];
    // Said up there, came back to the entry, and is up there again.
    bars.SOL = [{ t: at(0), c: 108 }, { t: at(2), c: 99.5 }, { t: at(4), c: 109 }];
    const short = { side: "short" as const, entry: 100, stop: 102, target: 94, postedAt: iso(said) };
    await put(fresh({ id: "BTC", instrument: "BTC", ...short }));
    await put(fresh({ id: "ETH", instrument: "ETH", ...short }));
    await put(fresh({ id: "SOL", instrument: "SOL", entry: 100, stop: 98, target: 106, postedAt: iso(said) }));
    // Put aside before this was asked: looked at once more.
    const d0 = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...d0, decisions: [{ id: "BTC", at: iso(now()), source: "coach-a", instrument: "BTC", side: "short", ticket: null, why: "price is past the target" }] }), iso(now()));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id)).toEqual(["BTC"]);
    for (const id of ["ETH", "SOL"]) expect(d.decisions.find((x) => x.id === id)).toMatchObject({ ticket: null, why: "price got to the target first" });
  });
  it("joins a coach who gets into his plan late for what price did after he got in, not before", async () => {
    await begin();
    const said = now() - 30 * 3600_000;
    bars.BTC = [{ t: said, c: 116 }, { t: now() - 3600_000, c: 116 }];
    // A scalp by its timeframe, too: its day begins with his entry.
    const plan = { id: "p", instrument: "BTC", entry: 100, stop: 95, target: 115, tf: "5m", postedAt: iso(said), openedAt: iso(said) };
    mids.BTC = "140";
    await put(fresh(plan));
    await tick();
    expect((await doc()).trades).toEqual([]);
    mids.BTC = "101";
    await put(fresh({ ...plan, status: "open" }));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id)).toEqual(["p"]);
    expect(d.trades[0].ticket.market).toBe(true);
    // Nobody looked for an hour in between: when he got in is not known, so it counts from the plan.
    const q = { ...plan, id: "q", instrument: "ETH", tf: undefined };
    bars.ETH = bars.BTC;
    mids.ETH = "140";
    await put(fresh(q));
    await tick();
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), lookedAt: now() - 3600_000 }), iso(now()));
    mids.ETH = "101";
    await put(fresh({ ...q, status: "open" }));
    await tick();
    await tick();
    expect((await doc()).trades.map((t) => t.id)).toEqual(["p"]);
    expect((await doc()).decisions.find((x) => x.id === "q")).toMatchObject({ ticket: null, why: "price has been to the target" });
  });
  it("goes in when the coach says he is in, though neither step of his plan has been", async () => {
    await begin();
    const plan = { id: "two", entry: 100, stop: 90, target: 120, firstPrice: 98, firstDir: "below", trigger: "15m close back above 100", tf: "15m", triggerPrice: 100, triggerDir: "above", postedAt: iso(now() - 3 * 3600_000), inferred: ["trigger", "stop"] };
    bars.ABC = [{ t: now() - 3 * 3600_000, c: 104 }];
    mids.ABC = "103";
    await put(fresh(plan as never));
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "two", cond: "first below 98" });
    await put(fresh({ ...plan, status: "open", entry: 102.5, openedAt: iso(now()), inferred: ["entry", "stop"] } as never));
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "two", ticket: { side: "long", market: true, stop: 90 } });
  });
  it("looks again at a plan it had put aside once the coach is in, and not when a price replay says so", async () => {
    await begin();
    const plan = { postedAt: iso(now() - 3 * 3600_000), target: 120 };
    bars.ABC = [{ t: now() - 3 * 3600_000, c: 103 }];
    mids.ABC = "101";
    for (const [id, x] of [["aside", {}], ["replay", { resolvedBy: "price" }], ["late", {}]] as const) {
      const c = { id, ...plan, source: `coach-${id}` };
      mids.ABC = "140";
      await put(fresh(c));
      await tick();
      const d = await doc();
      expect(d.trades.map((t) => t.id)).not.toContain(id);
      const put0 = { id, at: iso(now() - 3600_000), source: c.source, instrument: "ABC", side: "long", ticket: null, why: "price has been to the target" };
      await store.set("meta", "proprLive", JSON.stringify({ ...d, decisions: [put0, ...d.decisions.filter((y) => y.id !== id)] }), iso(now()));
      mids.ABC = "101";
      await put(fresh({ ...c, ...(id === "late" ? { entry: 97 } : {}), status: "open", openedAt: iso(now()), ...x } as never));
      await tick();
      const after = (await doc()).decisions.find((y) => y.id === id)!;
      if (id === "aside") expect(after.ticket).not.toBeNull();
      // Price is too far past where he got in: still not chased.
      else expect(after.why).toBe(id === "late" ? "price has left the entry" : "price has been to the target");
    }
  });
  it("does not join a coach whose post is read late once price has been to his stop or target since he got in", async () => {
    await begin();
    const said = now() - 5 * 3600_000;
    for (const [id, px, aside] of [["stopped", 94, true], ["stopped2", 94, false], ["paid", 116, false]] as const) {
      const plan = { id, source: `coach-${id}`, postedAt: iso(said) };
      bars.ABC = [{ t: said, c: 103 }, { t: now() - 3600_000, c: px }];
      // Seen past its stop and put aside while it waited, or never judged.
      mids.ABC = aside ? "94" : "140";
      await put(fresh(plan));
      await tick();
      if (aside) expect((await doc()).decisions.find((d) => d.id === id)).toMatchObject({ ticket: null, why: "price is past the stop" });
      mids.ABC = "100.5";
      // In two hours ago, before price went there. Told again as a plan and as in: the same.
      for (let i = 0; i < 2; i++) {
        await put(fresh({ ...plan, status: "open", openedAt: iso(now() - 2 * 3600_000) }));
        await tick();
        expect((await doc()).trades.map((t) => t.id)).not.toContain(id);
        await put(fresh({ ...plan, openedAt: iso(now() - 2 * 3600_000) }));
        mids.ABC = "140";
        await tick();
        mids.ABC = "100.5";
      }
    }
    // In a minute into a candle that then went to his stop: the candle counts.
    const quarter = Math.floor((now() - 2 * 3600_000) / 900_000) * 900_000;
    const inside = { id: "inside", source: "coach-inside", postedAt: iso(said) };
    bars.ABC = [{ t: said, c: 103 }, { t: quarter, c: 94 }];
    mids.ABC = "94";
    await put(fresh(inside));
    await tick();
    mids.ABC = "100.5";
    await put(fresh({ ...inside, status: "open", openedAt: iso(quarter + 60_000) }));
    await tick();
    expect((await doc()).decisions.find((d) => d.id === "inside")).toMatchObject({ ticket: null, why: "price has been to the stop" });
    // Put aside, and the call does not say when he got in: the plan's own time in both, in one, only the day, a time to come,
    // one without its zone, days ago, or a price replay's. It stays aside.
    for (const [id, times] of [["same", { postedAt: iso(said), openedAt: iso(said) }], ["one", { postedAt: undefined, openedAt: iso(now() - 2 * 3600_000) }], ["none", { postedAt: iso(said) }], ["day", { postedAt: iso(said - 86_400_000), openedAt: iso(now()).slice(0, 10) }], ["ahead", { openedAt: iso(now() + 2 * 3600_000) }], ["zone", { openedAt: iso(now() - 1800_000).slice(0, 19) }], ["old", { postedAt: iso(now() - 6 * 86_400_000), openedAt: iso(now() - 5 * 86_400_000) }], ["replay", { openedAt: iso(now() - 1800_000), resolvedBy: "price" }]] as const) {
      const plan = { id, source: `coach-${id}`, postedAt: iso(said) };
      mids.ABC = "94";
      await put(fresh(id === "one" ? { ...plan, postedAt: undefined, openedAt: iso(said) } : plan));
      await tick();
      const why = { ticket: null, why: "price is past the stop" };
      expect((await doc()).decisions.find((d) => d.id === id)).toMatchObject(why);
      mids.ABC = "100.5";
      await put(fresh({ ...plan, status: "open", ...times }));
      await tick();
      expect((await doc()).decisions.find((d) => d.id === id)).toMatchObject(why);
    }
    expect(fake.entries).toEqual([]);
  });
  it("holds a plan it took up again to the coach's word for as long as it waits for room", async () => {
    await begin();
    const said = now() - 5 * 3600_000;
    const past = { ticket: null, why: "price is past the stop" };
    // A short of another coach's rests on the coin: nothing goes long there until it is gone.
    const short = { id: "sh", source: "coach-z", side: "short" as const, entry: 103, stop: 108, target: 80 };
    const waits = async (id: string) => {
      bars.ABC = [{ t: said, c: 103 }, { t: now() - 3600_000, c: 100.6 }];
      mids.ABC = "94";
      const plan = { id, source: `coach-${id}`, postedAt: iso(said), openedAt: undefined };
      await put(fresh(plan));
      await tick();
      expect((await doc()).decisions.find((d) => d.id === id)).toMatchObject(past);
      mids.ABC = "100.5";
      await put(fresh({ ...short, id: `sh-${id}` }));
      await tick();
      const inNow = { ...plan, status: "open", openedAt: iso(now() - 2 * 3600_000) };
      await put(fresh(inNow));
      await tick();
      expect((await doc()).waiting!.find((w) => w.id === id)?.cond).toBe("opposes the short on ABC");
      return { plan, inNow };
    };
    const room = async (id: string, at = 0) => {
      await put(fresh({ ...short, id: `sh-${id}`, status: "closed" }));
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 2000 + at + i * 1000);
    };
    // Nothing changed: it goes in once there is room.
    await waits("goes");
    await room("goes");
    expect((await doc()).trades.find((t) => t.id === "goes")).toMatchObject({ state: "resting", ticket: { market: true } });
    await put(fresh({ id: "goes", source: "coach-goes", status: "closed" }));
    for (let i = 0; i < 3; i++) await tick();
    // Told again with a later time for the plan, so that when he got in can no longer be told; not in after all; two days on.
    const a = await waits("told");
    bars.ABC.push({ t: now() - 3600_000, c: 94 });
    await put(fresh({ ...a.inNow, postedAt: iso(now() - 1800_000) }));
    await room("told");
    // Another time for his entry.
    const c = await waits("moved");
    bars.ABC.push({ t: now() - 900_000, c: 100.6 });
    await put(fresh({ ...c.inNow, openedAt: iso(now() - 1800_000) }));
    await room("moved");
    const b = await waits("not");
    await put(fresh(b.plan));
    await room("not");
    await waits("days");
    await room("days", 2 * 86_400_000);
    for (const id of ["told", "moved", "not", "days"]) {
      expect((await doc()).trades.map((t) => t.id)).not.toContain(id);
      expect((await doc()).decisions.filter((d) => d.id === id)).toMatchObject([past]);
    }
    expect((await doc()).taken).toEqual({});
  });
  it("takes a plan whose time had run out once the coach is in, not one the owner took back, nor one that had filled", async () => {
    await begin();
    const plan = { postedAt: iso(now() - 3 * 3600_000), expiresAt: iso(now() + 3600_000), target: 120 };
    bars.ABC = [{ t: now() - 3 * 3600_000, c: 103 }];
    mids.ABC = "104";
    await put(fresh(plan));
    await tick();
    const d = await doc();
    expect(d.trades[0]).toMatchObject({ id: "t1", state: "resting" });
    fake.orders = [];
    const over = { ...plan, expiresAt: iso(now() - 60_000) };
    mids.ABC = "101";
    // Told to go on Edgeline, taken off on Propr itself, or filled as it was taken back; the last only ran out of time.
    for (const stays of [{ quit: true }, { how: "cancelled" }, { filledAt: now() - 60_000 }, null]) {
      await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: [{ ...d.trades[0], state: "done", how: "not filled in time", closedAt: now(), sends: [], ...stays }] }), iso(now()));
      await put(fresh(over));
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: "done" });
      await put(fresh({ ...over, status: "open", openedAt: iso(now()) }));
      await tick();
      expect((await doc()).trades[0]).toMatchObject(stays ? { state: "done", ...stays } : { id: "t1", state: "resting", ticket: { market: true } });
      // Not taken back on the next pass for the plan's time, which was over before he got in.
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: stays ? "done" : "open" });
    }
  });
  it("does not join a trade the coach is in once price has been to its stop or target since", async () => {
    await begin();
    const said = now() - 30 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    // The candle he spoke in had been lower before he did.
    bars.ABC = [{ t: at(0), c: 90 }, { t: at(9), c: 101 }];
    bars.BTC = [{ t: at(0), c: 101 }, { t: at(9), c: 94 }, { t: at(20), c: 101 }];
    // At the stop before he got in, not after.
    bars.SOL = [{ t: at(9), c: 94 }, { t: at(20), c: 101 }];
    await put(fresh({ id: "SOL", instrument: "SOL", status: "open", entry: 100, stop: 95, target: 115, postedAt: iso(said), openedAt: iso(said + 10 * 3600_000) }));
    bars.ETH = [{ t: at(0), c: 101 }, { t: at(9), c: 116 }, { t: at(20), c: 101 }];
    // Shorts; one's candles are missing; one is out on a candle's close, so only his target counts.
    bars.XRP = [{ t: at(9), c: 106 }, { t: at(20), c: 99 }];
    await put(fresh({ id: "XRP", instrument: "XRP", side: "short", status: "open", entry: 101.5, stop: 105, target: 90, postedAt: iso(said) }));
    delete bars.DOGE;
    Object.assign(mids, { DOGE: "101" });
    await put(fresh({ id: "DOGE", instrument: "DOGE", status: "open", entry: 100, stop: 95, target: 115, postedAt: iso(said) }));
    for (const instrument of ["ABC", "BTC", "ETH"]) await put(fresh({ id: instrument, instrument, status: "open", entry: 100, stop: 95, target: 115, postedAt: iso(said) }));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id).sort()).toEqual(["ABC", "SOL"]);
    for (const id of ["BTC", "XRP"]) expect(d.decisions.find((x) => x.id === id)).toMatchObject({ ticket: null, why: "price has been to the stop" });
    expect(d.trades.concat(d.decisions as never).some((x) => x.id === "DOGE")).toBe(false);
    expect(d.decisions.find((x) => x.id === "ETH")).toMatchObject({ ticket: null, why: "price has been to the target" });
  });
  it("holds his close, the wider stop and the target, not a touch of his price, against a coach who is out on a candle's close", async () => {
    await begin();
    const said = now() - 30 * 3600_000;
    // The quarter hour that ends a 4h candle, and the one before it.
    const last = Math.floor((said + 12 * 3600_000) / 14_400_000) * 14_400_000 - 900_000;
    const call = (instrument: string) => fresh({ id: instrument, instrument, source: "haven-loma", status: "open", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92", postedAt: iso(said) } as never);
    Object.assign(mids, { BTC: "99", ETH: "99", SOL: "99", XRP: "99" });
    bars.BTC = [{ t: last - 900_000, c: 91 }, { t: last, c: 93 }, { t: now() - 3600_000, c: 99 }];
    bars.SOL = [{ t: last, c: 91 }, { t: now() - 3600_000, c: 99 }];
    bars.XRP = [{ t: last - 900_000, c: 80 }, { t: last, c: 93 }, { t: now() - 3600_000, c: 99 }];
    bars.ETH = [{ t: said + 3600_000, c: 116 }, { t: now() - 3600_000, c: 99 }];
    for (const k of ["BTC", "ETH", "SOL", "XRP"]) await put(call(k));
    await tick();
    await tick();
    const d = await doc();
    expect(d.trades.map((t) => t.id)).toEqual(["BTC"]);
    for (const id of ["SOL", "XRP"]) expect(d.decisions.find((x) => x.id === id)).toMatchObject({ ticket: null, why: "price has been to the stop" });
    expect(d.decisions.find((x) => x.id === "ETH")).toMatchObject({ ticket: null, why: "price has been to the target" });
  });
  it("holds a call back until the owner lets it go, and takes back an order resting for it", async () => {
    await begin();
    // Saved with a hold, and a new call of the coach who ladders his bids: neither goes out, waiting or with the coach in.
    await put(fresh({ id: "h1", entry: 100, stop: 95, hold: true } as never));
    await put(fresh({ id: "h2", instrument: "BTC", source: "haven-loma", entry: 100, stop: 95, status: "open" }));
    await tick();
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.map((w) => w.cond)).toEqual(["held for your plan", "held for your plan"]);
    expect((await doc()).decisions).toEqual([]);
    // He lets one go: it is sent as any call.
    await put(fresh({ id: "h1", entry: 100, stop: 95, hold: true, own: { hold: false } } as never));
    await tick();
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "limit")).toHaveLength(1);
    // And holds it again: the order is taken back.
    await put(fresh({ id: "h1", entry: 100, stop: 95, own: { hold: true } } as never));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on.filter((o) => o.base === "ABC")).toEqual([]);
  });
  it("works a zone in parts: the rest goes out once the first order is seen, one stop covers what is on, and nothing rests once it is over", async () => {
    await begin();
    const zone = (x: object = {}) => fresh({ id: "lz", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, ...x } as never);
    await put(zone());
    await tick();
    // Only the first until Propr lists it: refused, nothing else would be left behind.
    expect(fake.entries.map((o) => o.price)).toEqual(["100"]);
    await tick();
    await tick();
    expect(fake.entries.map((o) => o.price)).toEqual(["100", "99", "98", "97"]);
    const stops = () => fake.on.filter((o) => o.type === "stop_market");
    expect(stops()).toHaveLength(4);
    expect((await doc()).trades[0]).toMatchObject({ id: "lz", state: "resting" });
    // The coach getting in does not take it back to be sent again.
    await put(zone({ status: "open" }));
    await m.proprLiveTick(now() + 90_000);
    await m.proprLiveTick(now() + 110_000);
    expect(fake.entries.filter((o) => o.status === "open")).toHaveLength(4);
    // The first fills: its own stop covers it, and the ones that come with the resting parts are left alone.
    fake.fill(fake.entries[0]);
    await m.proprLiveTick(now() + 130_000);
    await m.proprLiveTick(now() + 150_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open" });
    expect(stops()).toHaveLength(4);
    expect(fake.posts).toBe(4);
    // A part fills: one stop for all that is on, the two it replaces cleared, the resting parts' own still there.
    fake.fill(fake.entries[1]);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 170_000 + i * 20_000);
    const qty = Number(fake.positions[0].quantity);
    expect(qty).toBeCloseTo(Number(fake.entries[0].quantity) + Number(fake.entries[1].quantity), 6);
    const mine = stops().filter((o) => Number(o.quantity) >= qty - 1e-9);
    expect(mine).toHaveLength(1);
    expect(mine[0].triggerPrice).toBe("92");
    expect(stops()).toHaveLength(3);
    const d = await doc();
    expect(d.trades[0].added).toBe(1);
    expect(d.trades[0].rest).toBeGreaterThan(0);
    // He is out: what rests is taken back, the position closed, and nothing of it stays on the book.
    await put(zone({ status: "win" }));
    for (let i = 0; i < 6; i++) await m.proprLiveTick(now() + 260_000 + i * 20_000);
    expect(fake.on).toEqual([]);
    expect(Number(fake.positions[0].quantity)).toBe(0);
    expect((await doc()).trades[0]).toMatchObject({ id: "lz", state: "done" });
  });
  it("sells half at the first of two targets and leaves the rest for the second, its stop where it got in", async () => {
    await begin();
    await put(fresh({ id: "tt", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, targets: [115, 140] } as never));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on.filter((o) => /take/.test(o.type)).every((o) => o.triggerPrice === "140")).toBe(true);
    expect((await doc()).trades[0].ticket).toMatchObject({ part: 115, target: 140 });
    fake.fill(fake.entries[0]);
    await m.proprLiveTick(now() + 130_000);
    await m.proprLiveTick(now() + 150_000);
    const had = Number(fake.positions[0].quantity);
    fake.positions[0].markPrice = "115.5";
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 170_000 + i * 60_000);
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(had / 2, 1);
    const d = await doc();
    const t = d.trades[0];
    expect(t).toMatchObject({ state: "open", took: ["first target"], stop: t.even });
    expect(t.even).toBeCloseTo(100, 0);
    // The parts of the zone still waiting are taken back.
    expect(fake.entries.filter((o) => o.status === "open")).toEqual([]);
  });
  it("tries the half at the first target again when Propr refuses it", async () => {
    await begin();
    await put(fresh({ id: "tr", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, targets: [115, 140] } as never));
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.entries[0]);
    await m.proprLiveTick(now() + 130_000);
    await m.proprLiveTick(now() + 150_000);
    const had = Number(fake.positions[0].quantity);
    let tries = 0;
    fake.refuse = (o) => o.type === "market" && ++tries <= 1;
    fake.positions[0].markPrice = "115.5";
    for (let i = 0; i < 12; i++) await m.proprLiveTick(now() + 170_000 + i * 60_000);
    expect(tries).toBe(2);
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(had / 2, 1);
    expect((await doc()).trades[0]).toMatchObject({ took: ["first target"], firstNo: 1 });
  });
  for (const [through, id] of [[true, "la"], [false, "lb"]] as const)
    it(through ? "does not sell a second half when the first went through and only its answer was lost" : "says none came off at the first target when none did", async () => {
      await begin();
      await put(fresh({ id, source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, targets: [115, 140] } as never));
      for (let i = 0; i < 3; i++) await tick();
      fake.fill(fake.entries[0]);
      await m.proprLiveTick(now() + 130_000);
      await m.proprLiveTick(now() + 150_000);
      const had = Number(fake.positions[0].quantity);
      let tries = 0;
      fake.refuse = (o) => {
        if (o.type !== "market") return false;
        // Gone through, not listed, and a no to the same order sent again.
        if (!tries++ && through) fake.positions[0].quantity = String(had / 2);
        return true;
      };
      fake.positions[0].markPrice = "115.5";
      for (let i = 0; i < 12; i++) await m.proprLiveTick(now() + 170_000 + i * 60_000);
      expect(tries).toBe(through ? 1 : 3);
      expect(Number(fake.positions[0].quantity)).toBeCloseTo(through ? had / 2 : had, 6);
      expect((await doc()).trades.find((x: any) => x.id === id)).toMatchObject({ state: "open", took: through ? ["first target"] : [] });
    });
  it("does not count the half as taken when Propr never answers for it nor shows it, and does not send it again", async () => {
    await begin();
    await put(fresh({ id: "ns", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, targets: [115, 140] } as never));
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.entries[0]);
    await m.proprLiveTick(now() + 130_000);
    await m.proprLiveTick(now() + 150_000);
    const ids = new Set<string>();
    fake.swallow = (o) => o.type === "market" && !!ids.add(o.intentId);
    fake.positions[0].markPrice = "115.5";
    for (let i = 0; i < 14; i++) await m.proprLiveTick(now() + 170_000 + i * 60_000);
    expect(ids.size).toBe(1);
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ took: [], firstNo: 3, stop: 92 });
    expect(t).not.toHaveProperty("even");
  });
  it("leaves all of it on, for the coach's own word, when Propr refuses the half three times", async () => {
    await begin();
    const his = (x: object = {}) => fresh({ id: "tn", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, targets: [115, 140], ...x } as never);
    await put(his());
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.entries[0]);
    await m.proprLiveTick(now() + 130_000);
    await m.proprLiveTick(now() + 150_000);
    const had = Number(fake.positions[0].quantity);
    let tries = 0;
    fake.refuse = (o) => o.type === "market" && ++tries > 0;
    fake.positions[0].markPrice = "115.5";
    for (let i = 0; i < 12; i++) await m.proprLiveTick(now() + 170_000 + i * 60_000);
    expect(tries).toBe(3);
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ state: "open", took: [], firstNo: 3 });
    expect(t).not.toHaveProperty("even");
    // He says he took half: that is then sold.
    fake.refuse = null;
    await put(his({ status: "open", events: [{ at: iso(now() + 900_000), kind: "tp", pct: 50, price: 115 }] }));
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 910_000 + i * 60_000);
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(had / 2, 1);
  });
  it("does not work a zone a second time for the plan told twice, but takes one posted after, or the owner's word", async () => {
    await begin();
    const zone = (x: object = {}) => fresh({ id: "z1", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, ...x } as never);
    const again = zone({ id: "z2", entry: 97, entryZone: [95, 99], stop: 91 });
    const sent = async () => (await doc()).trades.map((t) => [t.id, t.state]);
    await put(zone());
    await tick();
    await put(again);
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    expect(await sent()).toEqual([["z1", "open"]]);
    // He is out of the first: the one he had told again stays back.
    await put(zone({ status: "win" }));
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 60_000 + i * 20_000);
    expect(await sent()).toEqual([["z1", "done"]]);
    const d = await doc();
    expect(d.waiting?.map((w) => [w.id, w.cond])).toEqual([["z2", "held: this zone was worked already"]]);
    expect(d.decisions.map((x) => x.id)).toEqual(["z1"]);
    expect(fake.on).toEqual([]);
    // Another zone of his, and one posted after the first was over, are new plans.
    const ended = d.trades[0].closedAt!;
    const as = { id: "z2", source: "haven-loma", posted: ended - 1, coin: "ABC", side: "long", zone: { near: 99, far: 95 } };
    const on = () => true;
    expect(zoneWorked(d, as, on)).toBe(true);
    for (const x of [{ posted: ended + 1 }, { source: "coach-a" }, { id: "z1" }, { side: "short" }, { coin: "BTC" }, { zone: { near: 90, far: 88 } }]) expect(zoneWorked(d, { ...as, ...x }, on)).toBe(false);
    // One that never filled: over where the plan was, not where its order failed or its call was replaced.
    const not = (x: object) => ({ ...d, trades: [{ ...d.trades[0], filledAt: undefined, ...x }] });
    for (const x of [{ how: "the coach is out" }, { how: "not filled in time" }, { how: "cancelled", quit: true as const }, { state: "resting" as const, closedAt: undefined }]) expect(zoneWorked(not(x), as, on)).toBe(true);
    for (const how of ["refused: no margin", "never reached Propr", "cancelled"]) expect(zoneWorked(not({ how }), as, on)).toBe(false);
    expect(zoneWorked(not({ how: "the coach is out" }), as, () => false)).toBe(false);
    // The owner lets it go.
    await put({ ...again, own: { hold: false } } as never);
    await m.proprLiveTick(now() + 300_000);
    expect((await sent())[0]).toEqual(["z2", "resting"]);
  });
  it("works a zone whose call was replaced by another before anything filled", async () => {
    await begin();
    const zone = (id: string) => fresh({ id, source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115 } as never);
    await put(zone("z1"));
    await tick();
    await tick();
    await put(zone("z2"));
    await store.remove("trades", "z1");
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 20_000 + i * 20_000);
    expect((await doc()).trades.map((t) => [t.id, t.state])).toEqual([["z2", "resting"], ["z1", "done"]]);
  });
  it("keeps a part of a zone that fills while the first order is gone, and takes the rest back when the coach takes profit", async () => {
    await begin();
    const zone = (x: object = {}) => fresh({ id: "lz", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, ...x } as never);
    await put(zone());
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.entries).toHaveLength(4);
    // The first is cancelled by hand, a part beyond it fills, and one read of the positions misses it.
    fake.entries[0].status = "cancelled";
    fake.fill(fake.entries[1]);
    const held = fake.positions;
    fake.positions = [];
    await m.proprLiveTick(now() + 30_000);
    expect(fake.on.filter((o) => o.type === "stop_market").length).toBeGreaterThan(0);
    expect((await doc()).trades[0].state).not.toBe("done");
    fake.positions = held;
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 50_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ id: "lz", state: "open" });
    const qty = Number(fake.positions[0].quantity);
    expect(fake.on.some((o) => o.type === "stop_market" && Number(o.quantity) >= qty - 1e-9 && o.triggerPrice === "92")).toBe(true);
    // He takes some off: nothing more is added, and the stops and targets of what rested go with it.
    await put(zone({ status: "open", events: [{ at: iso(now() + 100_000), kind: "tp", pct: 50, price: 105 }] }));
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 120_000 + i * 20_000);
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
    expect(fake.on.filter((o) => o.type === "stop_market")).toHaveLength(1);
    // The filled part's own target, and the one left by the order cancelled by hand.
    expect(fake.on.filter((o) => o.type === "take_profit_limit")).toHaveLength(2);
    expect((await doc()).trades[0].rest).toBe(0);
  });
  it("does not let go of an order Propr has not listed yet when it is no longer wanted: it is taken back once it shows", async () => {
    await begin();
    await put(fresh({ id: "nl", entry: 100, stop: 95 }));
    await tick();
    expect(fake.entries).toHaveLength(1);
    // Propr has it, its list does not show it yet, and the call is held meanwhile.
    const there = fake.orders;
    fake.orders = [];
    await put(fresh({ id: "nl", entry: 100, stop: 95, own: { hold: true } } as never));
    await m.proprLiveTick(now() + 22_000);
    expect((await doc()).trades.find((t) => t.id === "nl")).toMatchObject({ state: "resting" });
    // Not sent a second time while it is waited for.
    expect(fake.orders).toEqual([]);
    fake.orders = there;
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 42_000 + i * 20_000);
    expect(fake.on.filter((o) => o.base === "ABC")).toEqual([]);
    expect((await doc()).trades.find((t) => t.id === "nl")).toBeUndefined();
    // One that never shows is let go of after a minute.
    await put(fresh({ id: "nv", instrument: "BTC", entry: 100, stop: 95 }));
    await m.proprLiveTick(now() + 120_000);
    fake.orders = fake.orders.filter((o) => o.base !== "BTC");
    await put(fresh({ id: "nv", instrument: "BTC", entry: 100, stop: 95, own: { hold: true } } as never));
    await m.proprLiveTick(now() + 140_000);
    expect((await doc()).trades.find((t) => t.id === "nv")).toBeDefined();
    await m.proprLiveTick(now() + 200_000);
    expect((await doc()).trades.find((t) => t.id === "nv")).toBeUndefined();
  });
  it("takes back an order of its own that no trade follows, and leaves alone anyone else's and a position's", async () => {
    await begin();
    await put(fresh({ id: "st", entry: 100, stop: 95, target: 115 }));
    await put(fresh({ id: "sp", instrument: "BTC", entry: 100, stop: 95 }));
    await tick();
    expect(fake.on.filter((o) => o.base === "ABC")).toHaveLength(3);
    // The record of both is lost, and both calls are held so that nothing is sent anew. One has filled meanwhile.
    fake.fill(fake.entries.find((o) => o.base === "BTC"));
    const d = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: [], decisions: [] }), iso(Date.now()));
    await put(fresh({ id: "st", entry: 100, stop: 95, target: 115, own: { hold: true } } as never));
    await put(fresh({ id: "sp", instrument: "BTC", entry: 100, stop: 95, own: { hold: true } } as never));
    // Somebody else's order on a coin of its own.
    fake.orders.push({ ...fake.orders[0], orderId: "X1", intentId: "01HZZZZZZZZZZZZZZZZZZZZZZZ", base: "SOL", status: "open" });
    // One just sent is left alone: at a deploy the other server may be the one that follows it.
    await tick();
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "limit")).toHaveLength(1);
    // Its three tries are three of the loop's passes: woken ones, a moment apart while cancels fail, use none of them.
    fake.fail = (method, path) => (method !== "GET" && /cancel$/.test(path) ? 500 : null);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 200_000, true);
    fake.fail = null;
    await m.proprLiveTick(now() + 200_000);
    // Only the entry is cancelled here: on Propr its stop and target go with it.
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "limit")).toEqual([]);
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "stop_market")).toHaveLength(1);
    expect(fake.on.filter((o) => o.base === "SOL")).toHaveLength(1);
    // The position keeps its stop.
    expect(fake.on.filter((o) => o.base === "BTC" && o.type === "stop_market")).toHaveLength(1);
  });
  it("sends nothing new in a server's first minutes, and follows what is on meanwhile", async () => {
    await begin();
    await put(fresh({ id: "s1", entry: 100, stop: 95 }));
    await tick();
    fake.fill(fake.entries[0]);
    m.setBegan(now());
    await put(fresh({ id: "s2", instrument: "BTC", entry: 100, stop: 95 }));
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 20_000 + i * 20_000);
    expect((await doc()).trades).toMatchObject([{ id: "s1", state: "open" }]);
    expect(fake.entries.some((o) => o.base === "BTC")).toBe(false);
    await m.proprLiveTick(now() + 200_000);
    expect(fake.entries.filter((o) => o.base === "BTC")).toHaveLength(1);
    m.setBegan(0);
  });
  it("counts what is left of an order that filled in part with what is on", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    const e = fake.entries[0];
    const all = Number(e.quantity);
    const whole = (await doc()).trades[0].ticket.risk;
    Object.assign(e, { status: "partially_filled", cumulativeQuantity: String(all / 4), positionId: "P1" });
    fake.positions.push(pos({ positionId: "P1", base: e.base, positionSide: e.positionSide, quantity: String(all / 4), entryPrice: e.price, unrealizedPnl: "0", markPrice: String(fake.mark) }));
    await tick();
    await tick();
    const t = (await doc()).trades[0];
    expect(t.state).toBe("open");
    // Three quarters of it still rest.
    expect(t.rest).toBeCloseTo(whole * 0.75, 1);
    const book = liveBook(await doc(), fake.positions, [], [], Date.now());
    expect(book.openRisk).toBeGreaterThan(whole * 0.97);
    expect(book.filled).toBeLessThan(whole * 0.26);
    // With the stop past its entry what is left has only its fees to lose.
    const d0 = await doc();
    expect((await press("edit", "a", { stop: d0.trades[0].ticket.entry + 0.5 })).status).toBe(200);
    await tick();
    await tick();
    expect((await doc()).trades[0].rest).toBeLessThan(whole * 0.05);
    // All of it on: nothing rests.
    Object.assign(e, { status: "filled", cumulativeQuantity: e.quantity });
    fake.positions[0].quantity = e.quantity;
    await tick();
    expect((await doc()).trades[0].rest).toBeUndefined();
  });
  it("keeps to a candle's close when the coach moves his stop to another one", async () => {
    await begin();
    const his = { id: "mc", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" };
    const c = fresh(his as never);
    await put(c);
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.on.find((o) => !o.reduceOnly && Number(o.price) === 100)!);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 30_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", stop: 87.2 });
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(3);
    const H4 = 14_400_000;
    const end = Math.floor((now() + 9 * 3_600_000) / H4) * H4;
    // The candle before his post closed below the new price: not the one he means.
    bars.ABC = [{ t: end - 4 * H4, c: 98 }, { t: end - 2 * H4, c: 95 }];
    const post = end - H4 + 60_000;
    await put({ ...c, status: "open", stop: 96, stopInitial: 92, events: [{ at: iso(post), kind: "stop", price: 96, text: "H4 close below 96" }] } as never);
    for (let i = 0; i < 6; i++) await m.proprLiveTick(post + 60_000 + i * 200_000);
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ state: "open", stop: 91.2, soft: { tf: "4h", price: 96, hard: 91.2, from: post } });
    expect(t.how).toBeUndefined();
    const qty = Number(fake.positions[0].quantity);
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => [o.triggerPrice, Number(o.quantity) >= qty - 1e-9])).toEqual([["91.2", true]]);
    // He has moved it: the parts of his zone still waiting are taken back.
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
    bars.ABC.push({ t: end - H4, c: 95.5 });
    for (let i = 0; i < 6; i++) await m.proprLiveTick(end + 60_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "4h close below 96" });
    delete bars.ABC;
  });
  it("keeps the parts of a zone when the coach only says his stop again", async () => {
    await begin();
    const c = fresh({ id: "mf", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never);
    await put(c);
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.on.find((o) => !o.reduceOnly && Number(o.price) === 100)!);
    await put({ ...c, status: "open", stopInitial: 92, events: [{ at: iso(now() - 1000), kind: "stop", price: 92, text: "H4 close below 92" }] } as never);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 30_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ state: "open", stop: 87.2 });
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(3);
  });
  it("puts the stop at the moved close when the fill and the coach's move come in one pass", async () => {
    await begin();
    const d = fresh({ id: "mg", instrument: "BTC", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never);
    await put(d);
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.on.find((o) => o.base === "BTC" && !o.reduceOnly && Number(o.price) === 100)!);
    await put({ ...d, status: "open", stop: 96, stopInitial: 92, events: [{ at: iso(now() - 1000), kind: "stop", price: 96, text: "H4 close below 96" }] } as never);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 30_000 + i * 200_000);
    expect((await doc()).trades.find((t) => t.id === "mg")).toMatchObject({ state: "open", stop: 91.2, soft: { price: 96, hard: 91.2 } });
  });
  it("sends the ladder a deploy took back once more, only once the older server is gone, and never twice", async () => {
    await begin();
    const id = "2026-12-25-loma-zec-1";
    await put(fresh({ id, source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never));
    await tick();
    const lose = async (at: number) => {
      const d = await doc();
      for (const o of fake.orders) o.status = "cancelled";
      await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: d.trades.map((t) => ({ ...t, state: "done", how: "cancelled", sends: [], at })) }), iso(Date.now()));
    };
    await lose(1798246185198);
    m.setBegan(now());
    await m.proprLiveTick(now() + 300_000);
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 400_000 + i * 20_000);
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(4);
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["87.2", "87.2", "87.2", "87.2"]);
    m.setBegan(0);
    // Cancelled again, by hand say: that one stays off.
    await lose((await doc()).trades[0].at);
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 600_000 + i * 20_000);
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
  });
  it("is out on the coach's candle close, with a wider stop on the book meanwhile, and keeps working his zone", async () => {
    await begin();
    await put(fresh({ id: "cs", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never));
    for (let i = 0; i < 3; i++) await tick();
    // Every part goes out with the wider stop (1.8 of his risk from his entry, to three figures), never his price.
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["87.2", "87.2", "87.2", "87.2"]);
    expect((await doc()).trades[0]).toMatchObject({ state: "resting", stop: 87.2, soft: { tf: "4h", price: 92, hard: 87.2 } });
    // One sent before this was built, still resting whole with his price as its stop, is taken back and sent again.
    const old = await doc();
    const was = fake.entries.map((o) => o.intentId);
    await store.set("meta", "proprLive", JSON.stringify({ ...old, trades: old.trades.map(({ soft: _s, ...t }) => ({ ...t, stop: 92, ticket: { ...t.ticket, risk: 20 } })) }), iso(Date.now()));
    for (let i = 0; i < 8; i++) await m.proprLiveTick(now() + 400_000 + i * 20_000);
    const again = fake.on.filter((o) => !o.reduceOnly);
    expect(again).toHaveLength(4);
    expect(again.some((o) => was.includes(o.intentId))).toBe(false);
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["87.2", "87.2", "87.2", "87.2"]);
    // What it may lose is counted to the wider stop from the start: every part filled, stopped at 87.2.
    const k = (await doc()).trades[0].ticket;
    expect(k.risk).toBeCloseTo([{ entry: k.entry, size: k.size }, ...k.rungs!].reduce((x, r) => x + r.size * (r.entry - 87.2 + r.entry * 0.0015), 0), 1);
    fake.fill(again.find((o) => Number(o.price) === k.entry)!);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 600_000 + i * 20_000);
    // On: the position's stop is the wider one, and the parts still resting stay.
    const d = await doc();
    expect(d.trades[0]).toMatchObject({ id: "cs", state: "open", stop: 87.2, soft: { tf: "4h", price: 92 } });
    const qty = Number(fake.positions[0].quantity);
    expect(fake.on.filter((o) => o.type === "stop_market" && Number(o.quantity) >= qty - 1e-9).map((o) => o.triggerPrice)).toEqual(["87.2"]);
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(3);
    // A candle that closed below his price before the fill is not the one; one that closes there after it is.
    const H4 = 14_400_000;
    const end = Math.floor((now() + 5 * 3_600_000) / H4) * H4;
    bars.ABC = [{ t: end - 4 * H4, c: 91 }, { t: end - 3 * H4, c: 91 }];
    await m.proprLiveTick(now() + 700_000);
    expect((await doc()).trades[0].how).toBeUndefined();
    bars.ABC.push({ t: end - H4, c: 91.5 });
    for (let i = 0; i < 6; i++) await m.proprLiveTick(end + 60_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ id: "cs", state: "done", how: "4h close below 92" });
    expect(fake.on).toEqual([]);
    expect(Number(fake.positions[0].quantity)).toBe(0);
    delete bars.ABC;
  });
  it("is out on the first pass after his candle closed, not on what was read of it up to a minute before", async () => {
    await begin();
    await put(fresh({ id: "cs", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never));
    for (let i = 0; i < 3; i++) await tick();
    const k = (await doc()).trades[0].ticket;
    fake.fill(fake.on.find((o) => !o.reduceOnly && Number(o.price) === k.entry)!);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 600_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ id: "cs", state: "open", soft: { tf: "4h", price: 92 } });
    const H4 = 14_400_000;
    const end = Math.floor((now() + 5 * 3_600_000) / H4) * H4;
    bars.ABC = [{ t: end - 3 * H4, c: 93 }, { t: end - 2 * H4, c: 93 }];
    // Ten seconds before the candle ends its close is not there to be read.
    await m.proprLiveTick(end - 10_000);
    expect((await doc()).trades[0].how).toBeUndefined();
    // It closes under his price. The next pass, ten seconds after, reads it and sells: it does not go by the read of twenty seconds ago.
    bars.ABC.push({ t: end - H4, c: 91.5 });
    const asked = () => fake.log.filter((r) => r.method === "POST" && r.path.endsWith("/orders")).length;
    const before = asked();
    await m.proprLiveTick(end + 10_000);
    expect((await doc()).trades[0].how).toBe("4h close below 92");
    expect(asked()).toBe(before + 1);
    expect(Number(fake.positions[0].quantity)).toBe(0);
    delete bars.ABC;
  });
  it("reads a candle again that was not in the list yet, or not final, just after it closed", async () => {
    await begin();
    await put(fresh({ id: "cs", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never));
    for (let i = 0; i < 3; i++) await tick();
    const k = (await doc()).trades[0].ticket;
    fake.fill(fake.on.find((o) => !o.reduceOnly && Number(o.price) === k.entry)!);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 600_000 + i * 20_000);
    const H4 = 14_400_000;
    const end = Math.floor((now() + 5 * 3_600_000) / H4) * H4;
    bars.ABC = [{ t: end - 3 * H4, c: 93 }, { t: end - 2 * H4, c: 93 }];
    try {
      // The moment it ends the list is still without it: that is not held for a minute.
      await m.proprLiveTick(end + 300);
      // A second later it is there, its last trade not yet in it: under his price, but not where it closes.
      bars.ABC.push({ t: end - H4, c: 91.5 });
      await m.proprLiveTick(end + 1_500, true);
      expect((await doc()).trades[0].how).toBeUndefined();
      bars.ABC[2].c = 92.5;
      await m.proprLiveTick(end + 5_000, true);
      expect((await doc()).trades[0].how).toBeUndefined();
      // The list may be without it for longer than a pass takes to come round: that is not held for a minute either.
      bars.ABC.pop();
      await m.proprLiveTick(end + 21_500);
      expect((await doc()).trades[0].how).toBeUndefined();
      bars.ABC.push({ t: end - H4, c: 91.5 });
      await m.proprLiveTick(end + 41_500);
      expect((await doc()).trades[0].how).toBe("4h close below 92");
      expect(Number(fake.positions[0].quantity)).toBe(0);
    } finally {
      delete bars.ABC;
    }
  });
  it("sends a new call once the server it replaces has said it left, not three minutes after its own start", async () => {
    await begin();
    // The server that is running has made its passes.
    await tick();
    const old = m;
    const server = async () => {
      vi.resetModules();
      const next = await import("../server/propr-live");
      next.setTestWait(1);
      next.setBegan(now());
      return next;
    };
    // A deploy: the new one starts beside it, and a call comes in.
    const next = await server();
    await put(fresh());
    await next.proprLiveTick(now() + 2000);
    await next.proprLiveTick(now() + 22_000);
    expect(fake.entries).toHaveLength(0);
    // Render stops the old one: it says so, and makes no more passes.
    await old.sayLeft();
    const passes = fake.passes;
    expect(await old.proprLiveTick(now() + 23_000)).toBe(true);
    expect(fake.passes).toBe(passes);
    // The new one's next pass sends the call: it is not three minutes since its start.
    await next.proprLiveTick(now() + 42_000);
    expect(fake.entries).toHaveLength(1);
    expect(next.oldGone(now() + 42_000)).toBe(true);

    // The next deploy, and its server is stopped again before the old one has gone (a deploy on the heels of another):
    // what it says of itself says nothing of the one before it, and the third waits its three minutes.
    const second = await server();
    await second.proprLiveTick(now() + 2000);
    const third = await server();
    await second.sayLeft(now() + 1000);
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await third.proprLiveTick(now() + 2000);
    await third.proprLiveTick(now() + 22_000);
    expect(fake.entries.some((o) => o.base === "ETH")).toBe(false);
    expect(third.oldGone(now() + 22_000)).toBe(false);
    await third.proprLiveTick(now() + 200_000);
    expect(fake.entries.some((o) => o.base === "ETH")).toBe(true);

    // A deploy that failed: its server made passes and was stopped, the one before it still runs. Its word is older than
    // the next one's start, and says nothing of who is about.
    const failed = await server();
    await failed.proprLiveTick(now() + 2000);
    failed.setBegan(0);
    await failed.sayLeft(now() - 1000);
    const fixed = await server();
    await fixed.proprLiveTick(now() + 2000);
    await fixed.proprLiveTick(now() + 22_000);
    expect(fixed.oldGone(now() + 22_000)).toBe(false);
    // And one that started on its heels has the name now: that the one before `fixed` left says nothing of it.
    const late = await server();
    await late.proprLiveTick(now() + 2000);
    failed.setBegan(0);
    await failed.sayLeft(now() + 60_000);
    await fixed.proprLiveTick(now() + 42_000);
    expect(fixed.oldGone(now() + 42_000)).toBe(false);

    // A server that died without a word: three minutes, as before.
    const fourth = await server();
    await put(fresh({ id: "t3", instrument: "SOL" }));
    await fourth.proprLiveTick(now() + 2000);
    await fourth.proprLiveTick(now() + 22_000);
    expect(fake.entries.some((o) => o.base === "SOL")).toBe(false);
    await fourth.proprLiveTick(now() + 200_000);
    expect(fake.entries.some((o) => o.base === "SOL")).toBe(true);
  });
  it("finishes the order it is sending before it leaves, and starts nothing new", async () => {
    await begin();
    await tick();
    const old = m;
    await put(fresh());
    const word = async () => (await store.get("server", "proprLeft", true))?.body;
    const before = await word();
    fake.held = 0;
    let free = () => {};
    fake.hold = new Promise<void>((r) => (free = r));
    fake.holdOnly = (method) => method === "POST";
    try {
      const pass = old.proprLiveTick(now());
      await vi.waitFor(() => expect(fake.held).toBeGreaterThan(0));
      // Render stops the server while Propr is still answering the order.
      let left = false;
      const leaving = old.sayLeft().then(() => void (left = true));
      await new Promise((r) => setTimeout(r, 100));
      expect(left).toBe(false);
      expect(await word()).toBe(before);
      // A press that comes now is not begun, to be cut off halfway.
      let begun = false;
      expect(await old.alone(async () => (begun = true))).toBeNull();
      expect(begun).toBe(false);
      // Work that will not end: nothing is said of having left.
      await old.sayLeft(now(), 20);
      expect(await word()).toBe(before);
      free();
      await leaving;
      await pass;
      // Nor once the lock is free.
      expect(await old.alone(async () => (begun = true))).toBeNull();
      expect(begun).toBe(false);
    } finally {
      fake.hold = null;
      fake.holdOnly = null;
      free();
    }
    // Sent once and written down as sent, so the next server has nothing to send again.
    expect(fake.entries).toHaveLength(1);
    expect((await doc()).trades[0].sends.every((s) => s.sent === 1)).toBe(true);
    expect(await word()).toMatch(/boot/);
    expect(await word()).not.toBe(before);
  });
  it("outlives a drop of the lock's connection, and lets the work under way end before other work begins", async () => {
    const { sql } = await import("../server/db");
    const crashed: unknown[] = [];
    const hear = (e: unknown) => void crashed.push(e);
    process.on("uncaughtExceptionMonitor", hear);
    const settle = () => new Promise((r) => setTimeout(r, 200));
    try {
      for (const fails of [false, true]) {
        let end = () => {};
        const held = new Promise<void>((r) => (end = r));
        let begun = false;
        const work = m.alone(async () => {
          begun = true;
          await held;
          if (fails) throw new Error("its own trouble");
        });
        const said = work.then(() => "ended", (e) => e.message);
        await vi.waitFor(() => expect(begun).toBe(true));
        await sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = 7205512 AND pid <> pg_backend_pid()`;
        await settle();
        // The lock is free now, and the work still under way.
        expect(await m.alone(async () => "beside it")).toBeNull();
        end();
        // What came of it is told, not that the connection dropped: an order may have gone out.
        expect(await said).toBe(fails ? "its own trouble" : "ended");
        await settle();
        expect(await m.alone(async () => "after it")).toBe("after it");
      }
    } finally {
      process.off("uncaughtExceptionMonitor", hear);
    }
    expect(crashed).toEqual([]);
  });
  it("does not begin what had asked before the work whose lock dropped was under way", async () => {
    const { sql } = await import("../server/db");
    // One connection left, so that the second waits for it past its first look.
    const kept = await Promise.all(Array.from({ length: sql.options.max - 1 }, () => sql.reserve()));
    let end = () => {};
    try {
      const held = new Promise<void>((r) => (end = r));
      let begun = false;
      const first = m.alone(async () => ((begun = true), await held, "first"));
      const second = m.alone(async () => "beside it");
      await vi.waitFor(() => expect(begun).toBe(true));
      await kept[0]`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = 7205512`;
      expect(await second).toBeNull();
      end();
      expect(await first).toBe("first");
    } finally {
      end();
      kept.forEach((c) => c.release());
    }
    expect(await m.alone(async () => "after it")).toBe("after it");
  });
  it("keeps a part that fills while an older ladder is taken back for its wider stop", async () => {
    await begin();
    await put(fresh({ id: "cs", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never));
    for (let i = 0; i < 3; i++) await tick();
    const old = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...old, trades: old.trades.map(({ soft: _s, ...t }) => ({ ...t, stop: 92 })) }), iso(Date.now()));
    fake.fill(fake.on.find((o) => !o.reduceOnly && Number(o.price) === old.trades[0].ticket.entry)!);
    for (let i = 0; i < 16; i++) await m.proprLiveTick(now() + 400_000 + i * 30_000);
    const t = (await doc()).trades.filter((x) => x.id === "cs");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ state: "open", stop: 87.2, soft: { price: 92 } });
    const qty = Number(fake.positions[0].quantity);
    expect(qty).toBeGreaterThan(0);
    expect(fake.on.some((o) => o.type === "stop_market" && o.triggerPrice === "87.2" && Number(o.quantity) >= qty - 1e-9)).toBe(true);
  });
  it("ends a breakout whose orders keep going unfilled", async () => {
    await begin();
    mids.ABC = "98";
    await put(fresh({ id: "bo", entry: 100, stop: 95, target: 115 }));
    await tick();
    mids.ABC = "100.4";
    fake.mark = 101;
    for (let i = 0; i < 40; i++) await m.proprLiveTick(now() + i * 45_000);
    const d = await doc();
    expect(d.decisions.find((x) => x.id === "bo")).toMatchObject({ ticket: null, why: "the breakout did not fill" });
    expect(d.unfilled?.bo).toBe(5);
    expect(fake.on).toEqual([]);
  });
  it("leaves an ordinary resting order alone after a minute, and keeps a breakout that filled while it was pulled", async () => {
    await begin();
    await put(fresh({ id: "w", instrument: "BTC", entry: 100, stop: 95 }));
    await tick();
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 90_000 + i * 20_000);
    expect((await doc()).trades[0]).toMatchObject({ id: "w", state: "resting" });
    expect(fake.on.filter((o) => o.base === "BTC" && o.type === "limit")).toHaveLength(1);
    // A breakout order that rests, then fills just as it is taken back: the position stays, with its stop.
    mids.ABC = "98";
    await put(fresh({ id: "bo", entry: 100, stop: 95, target: 115 }));
    await tick();
    mids.ABC = "100.4";
    fake.mark = 101;
    await tick();
    const order = fake.on.find((o) => o.base === "ABC" && o.type === "limit")!;
    fake.fill(order);
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 90_000 + i * 20_000);
    expect((await doc()).trades.find((t) => t.id === "bo")).toMatchObject({ state: "open" });
    expect(fake.on.filter((o) => o.base === "ABC" && o.type === "stop_market")).toHaveLength(1);
  });
  it("rests at the entry for the pullback once a condition beyond it is met", async () => {
    await begin();
    mids.ABC = "99";
    await put(fresh({ id: "pb", entry: 100, stop: 95, target: 115, trigger: "above 104", triggerPrice: 104, triggerDir: "above" }));
    await tick();
    expect(fake.entries).toEqual([]);
    mids.ABC = "104.5";
    fake.mark = 104.5;
    await tick();
    expect(fake.entries.at(-1)).toMatchObject({ type: "limit", price: "100", status: "open" });
    expect((await doc()).trades[0].ticket).not.toHaveProperty("market");
  });
  it("waits for a call's own condition, remembers it once met, and only then for the entry", async () => {
    await begin();
    await put(fresh({ id: "tr", entry: 100, stop: 95, triggerPrice: 115, triggerDir: "above" } as never));
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting).toEqual([{ id: "tr", source: "coach-a", instrument: "ABC", side: "long", entry: 100, cond: "above 115" }]);
    mids.ABC = "116";
    await tick();
    expect((await doc()).triggered).toHaveProperty("tr");
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "tr", off: 0.138 });
    mids.ABC = "101";
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "tr", state: "resting" });
  });
  it("takes a reclaim as a finished candle closing beyond the price, not a wick", async () => {
    await begin();
    const H4 = 14_400_000;
    const open = Math.floor(now() / H4) * H4;
    await put(fresh({ id: "rc", entry: 100, stop: 95, trigger: "must reclaim the H4 trend", tf: "H4", triggerPrice: 104, triggerDir: "above" } as never));
    // Price is through it, the last finished candle is not, and the one still forming does not count.
    mids.ABC = "105";
    bars.ABC = [{ t: open - H4, c: 103 }, { t: open, c: 105 }];
    await tick();
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "rc", cond: "4h close above 104" });
    expect((await doc()).triggered ?? {}).not.toHaveProperty("rc");
    bars.ABC = [{ t: open - H4, c: 104.5 }, { t: open, c: 105 }];
    // A finished candle is taken as read, and looked at once more after a quarter of an hour.
    await m.proprLiveTick(now() + 16 * 60_000);
    expect((await doc()).triggered).toHaveProperty("rc");
    expect((await doc()).trades[0]).toMatchObject({ id: "rc", state: "resting" });
  });
  it("takes two steps in order: price somewhere first, then through the entry", async () => {
    await begin();
    const said = now() - 3 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    const short = { side: "short" as const, entry: 97, stop: 104, target: 80, firstPrice: 103, firstDir: "above", postedAt: iso(said) };
    // The candle he spoke in was up there; that is not after it.
    bars.ABC = [{ t: at(0), c: 103.5 }, { t: at(1), c: 101 }];
    mids.ABC = "96.8";
    await put(fresh({ id: "sw", ...short } as never));
    await tick();
    await tick();
    expect(fake.entries).toEqual([]);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "sw", cond: "first above 103" });
    mids.ABC = "103.2";
    fake.mark = 103.2;
    await tick();
    expect((await doc()).first!.sw.at).toBeGreaterThan(0);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "sw", cond: "waits for a breakout" });
    expect(fake.entries).toEqual([]);
    mids.ABC = "96.8";
    fake.mark = 96.8;
    await tick();
    expect(fake.entries).toHaveLength(1);
    expect((await doc()).trades[0]).toMatchObject({ id: "sw", ticket: { side: "short", market: true } });
  });
  it("does not take a two-step call whose other price came first, until the coach is in or changes it", async () => {
    await begin();
    const said = now() - 3 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    const long = { side: "long" as const, entry: 100, stop: 95, target: 110, firstPrice: 99, firstDir: "below", trigger: "back above 100 after the dip to 99; only if it drops there before taking out 110", triggerPrice: 100, triggerDir: "above", postedAt: iso(said) };
    const go = async (px: number) => {
      mids.ABC = String(px);
      fake.mark = px;
      await tick();
    };
    // 110 was there in a candle nobody watched, and the dip came after.
    bars.ABC = [{ t: at(0), c: 104 }, { t: at(1), c: 110.5 }, { t: at(2), c: 98.5 }];
    await put(fresh({ id: "of", ...long } as never));
    await go(98.5);
    await go(98.5);
    await go(100.2);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "of", cond: "off: 110 came first" });
    expect(fake.entries).toEqual([]);
    // He gets in all the same: taken, near his entry.
    await put(fresh({ id: "of", ...long, status: "open", openedAt: iso(now()) } as never));
    await go(100.2);
    expect(fake.entries).toHaveLength(1);
  });
  it("takes a two-step call whose first price came before the one that ends it", async () => {
    await begin();
    const said = now() - 3 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    const long = { side: "long" as const, entry: 100, stop: 95, target: 115, firstPrice: 99, firstDir: "below", offPrice: 110, postedAt: iso(said) };
    // The candle he spoke in was above 110: not after it.
    bars.ABC = [{ t: at(0), c: 111 }, { t: at(1), c: 98.5 }, { t: at(2), c: 104 }];
    mids.ABC = "104";
    await put(fresh({ id: "ok", ...long } as never));
    await tick();
    await tick();
    expect((await doc()).first!.ok.off).toBeUndefined();
    expect((await doc()).first!.ok.at).toBeGreaterThan(0);
  });
  it("ends a two-step call whose two prices were in one candle, and decides nothing without candles", async () => {
    await begin();
    const said = now() - 3 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    const long = { side: "long" as const, entry: 100, stop: 95, target: 115, firstPrice: 99, firstDir: "below", offPrice: 110, postedAt: iso(said) };
    delete bars.ABC;
    for (const px of ["111", "98.5"]) {
      mids.ABC = px;
      await put(fresh({ id: "nc", ...long } as never));
      await tick();
      await tick();
      expect((await doc()).waiting?.[0]).toMatchObject({ id: "nc", cond: "no candles to check it by" });
      expect((await doc()).first!.nc).not.toHaveProperty("off");
    }
    bars.ABC = [{ t: at(1), c: 104, h: 110.5, l: 98.8 } as never];
    await m.proprLiveTick(now() + 70_000);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "nc", cond: "off: 110 came first" });
  });
  it("ends a two-step call by the price now, and keeps to it", async () => {
    await begin();
    const long = { side: "long" as const, entry: 100, stop: 95, target: 115, firstPrice: 99, firstDir: "below", offPrice: 110 };
    await put(fresh({ id: "nw", ...long } as never));
    for (const px of [104, 104, 110.2, 98.5, 100.2, 100.2]) {
      mids.ABC = String(px);
      fake.mark = px;
      await tick();
    }
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "nw", cond: "off: 110 came first" });
    expect(fake.entries).toEqual([]);
  });
  it("ends a two-step call at its stop once price has been through its entry, not before", async () => {
    await begin();
    const short = { side: "short" as const, entry: 97, stop: 104, target: 70, firstPrice: 103, firstDir: "above" };
    await put(fresh({ id: "sw", ...short } as never));
    const go = async (px: number) => {
      mids.ABC = String(px);
      fake.mark = px;
      await tick();
    };
    await go(103.5);
    // On its way up past the stop, before it broke: it still waits.
    await go(105);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "sw", cond: "waits for a breakout" });
    // Through the entry and too far to join, then back past the stop: over, whatever price does after.
    await go(94);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "sw", cond: "price is past the breakout" });
    await go(105);
    expect((await doc()).decisions[0]).toMatchObject({ id: "sw", ticket: null, why: "price is past the stop" });
    await go(96.8);
    expect(fake.entries).toEqual([]);
  });
  it("waits for the new entry where he moves it after the old one broke", async () => {
    await begin();
    const short = { side: "short" as const, entry: 97, stop: 102, target: 70, firstPrice: 101, firstDir: "above" };
    const go = async (px: number) => {
      mids.ABC = String(px);
      fake.mark = px;
      await tick();
    };
    await put(fresh({ id: "mv", ...short } as never));
    await go(101.5);
    await go(94.5);
    expect((await doc()).first!.mv.through).toBe("short 97");
    await put(fresh({ id: "mv", ...short, entry: 94 } as never));
    await go(102.5);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "mv", cond: "waits for a breakout" });
    await go(93.8);
    expect((await doc()).trades[0]).toMatchObject({ id: "mv", ticket: { side: "short", market: true } });
  });
  it("rests at the entry after a first step short of it, also when the call was waiting for a breakout before", async () => {
    await begin();
    const short = { side: "short" as const, entry: 100, stop: 110, target: 70 };
    const go = async (px: number) => {
      mids.ABC = String(px);
      fake.mark = px;
      await tick();
    };
    await put(fresh({ id: "nb", ...short }));
    await go(97);
    await store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), broke: { nb: { side: "short", entry: 100 } } }), iso(now()));
    await put(fresh({ id: "nb", ...short, firstPrice: 99, firstDir: "below" } as never));
    for (let i = 0; i < 3; i++) await go(99.5);
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(0);
    await go(98.7);
    await go(98.7);
    const on = fake.on.filter((o) => !o.reduceOnly);
    expect(on).toHaveLength(1);
    expect(Number(on[0].price)).toBe(100);
  });
  it("finds the first step in the candles between two looks, and rests no order until it is there", async () => {
    await begin();
    const said = now() - 3 * 3600_000;
    const at = (h: number) => Math.floor((said + h * 3600_000) / 900_000) * 900_000;
    // A pullback long, resting at once; then the coach adds that price has to go down there first.
    const long = { entry: 100, stop: 90, target: 130, postedAt: iso(said) };
    bars.ABC = [{ t: at(0), c: 101 }, { t: at(1), c: 101 }];
    await put(fresh({ id: "pb", ...long }));
    await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(1);
    await put(fresh({ id: "pb", ...long, firstPrice: 98, firstDir: "below" } as never));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(0);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "pb", cond: "first below 98" });
    // Price was down there before he added the step: that does not count.
    bars.ABC.push({ t: at(2), c: 97.5 });
    await m.proprLiveTick(now() + 70_000);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "pb", cond: "first below 98" });
    const d0 = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...d0, first: { pb: { ...d0.first!.pb, since: at(1) } } }), iso(now()));
    await m.proprLiveTick(now() + 140_000);
    // From there up through his entry: in at the price now.
    expect((await doc()).trades[0]).toMatchObject({ id: "pb", ticket: { market: true } });
    expect((await doc()).first?.pb.at).toBeGreaterThan(at(2));
  });
  it("asks a condition again that was met before a first step was added, whatever the paper pilot says", async () => {
    await begin();
    const call = { id: "ad", entry: 100, stop: 90, target: 130, trigger: "above 104", triggerPrice: 104, triggerDir: "above" };
    mids.ABC = "104.5";
    fake.mark = 104.5;
    await put(fresh(call as never));
    await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(1);
    await store.set("meta", "pilot", JSON.stringify({ positions: [{ id: "ad", state: "waiting", via: "limit" }] }), iso(now()));
    mids.ABC = "102";
    fake.mark = 102;
    await put(fresh({ ...call, firstPrice: 98, firstDir: "below" } as never));
    for (let i = 0; i < 3; i++) await tick();
    mids.ABC = "97.9";
    fake.mark = 97.9;
    for (let i = 0; i < 2; i++) await tick();
    expect((await doc()).first!.ad.at).toBeGreaterThan(0);
    mids.ABC = "101";
    fake.mark = 101;
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(0);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "ad", cond: "above 104" });
  });
  it("counts only a candle that closes after the first step for the second", async () => {
    await begin();
    const H1 = 3600_000;
    const open = Math.floor(now() / H1) * H1;
    const said = open - 3 * H1;
    mids.ABC = "101";
    bars.ABC = [{ t: open - 2 * H1, c: 103.5 }, { t: open - H1, c: 101 }];
    const call = { id: "bi", side: "short" as const, entry: 102, stop: 106, target: 90, firstPrice: 103, firstDir: "above", trigger: "1h close back below 102", tf: "H1", triggerPrice: 102, triggerDir: "below", postedAt: iso(said) };
    // Up there two hours ago, and the candle after it closed back inside.
    await put(fresh(call as never));
    await tick();
    expect((await doc()).triggered).toHaveProperty("bi");
    // Up there only now: no candle has closed since.
    bars.ETH = [{ t: open - 2 * H1, c: 101 }, { t: open - H1, c: 101 }];
    mids.ETH = "103.2";
    await put(fresh({ ...call, id: "no", instrument: "ETH" } as never));
    await tick();
    mids.ETH = "101";
    await tick();
    expect((await doc()).first!.no.at).toBeGreaterThan(0);
    expect((await doc()).triggered ?? {}).not.toHaveProperty("no");
    expect((await doc()).waiting?.find((w) => w.id === "no")?.cond).toBe("1h close below 102");
  });
  it("counts only candles that close after the owner set his condition", async () => {
    await begin();
    const H4 = 14_400_000;
    const open = Math.floor(now() / H4) * H4;
    const own = (at: number) => ({ cond: { said: "4h close above 104", price: 104, at: iso(at) }, editedAt: iso(at) });
    // The last finished candle closed above it before he said so: not the close he waits for.
    await put(fresh({ id: "oc", entry: 100, stop: 95, own: own(now()) } as never));
    mids.ABC = "105";
    bars.ABC = [{ t: open - 2 * H4, c: 103 }, { t: open - H4, c: 104.5 }, { t: open, c: 105 }];
    await tick();
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "oc", cond: "4h close above 104" });
    expect((await doc()).triggered ?? {}).not.toHaveProperty("oc");
    // Set before that candle closed, the same close counts.
    await put(fresh({ id: "oc", entry: 100, stop: 95, own: own(open - 60_000) } as never));
    await m.proprLiveTick(now() + 70_000);
    expect((await doc()).triggered).toHaveProperty("oc");
    // Words that do not read as a rule: it waits, and nothing is sent on the coach's word or on none.
    mids.BTC = "100.2";
    await put(fresh({ id: "bad", instrument: "BTC", entry: 100, stop: 95, own: { cond: { said: "reclaim 2.3 on the hourly", price: 2.3 }, editedAt: iso(now()) } } as never));
    await m.proprLiveTick(now() + 90_000);
    expect((await doc()).waiting?.find((w) => w.id === "bad")?.cond).toMatch(/does not read/);
    expect(fake.on.filter((o) => o.base === "BTC")).toEqual([]);
    // An order already resting when the words stop reading is taken back.
    mids.ETH = "100.2";
    await put(fresh({ id: "rb", instrument: "ETH", entry: 100, stop: 95 }));
    await m.proprLiveTick(now() + 110_000);
    expect(fake.on.filter((o) => o.base === "ETH" && o.type === "limit")).toHaveLength(1);
    await put(fresh({ id: "rb", instrument: "ETH", entry: 100, stop: 95, own: { cond: { said: "reclaim 2.3 on the hourly", price: 2.3 }, editedAt: iso(now()) } } as never));
    for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 130_000 + i * 20_000);
    expect(fake.on.filter((o) => o.base === "ETH")).toEqual([]);
  });
  it("reads a timeframe the feed has no candles of from the ones it is made of", async () => {
    await begin();
    const H4 = 14_400_000;
    const H12 = 3 * H4;
    const edge = Math.floor(now() / H12) * H12;
    await put(fresh({ id: "tw", entry: 100, stop: 95, trigger: "12h close above 104", triggerPrice: 104, triggerDir: "above" } as never));
    mids.ABC = "105";
    // The last twelve hours closed at 103. The four-hour candle after it is above, finished or not: it is not a twelve-hour close.
    bars.ABC = [{ t: edge - 2 * H4, c: 106 }, { t: edge - H4, c: 103 }, { t: edge, c: 105 }];
    await tick();
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "tw", cond: "12h close above 104" });
    expect((await doc()).triggered ?? {}).not.toHaveProperty("tw");
    bars.ABC = [{ t: edge - 2 * H4, c: 103 }, { t: edge - H4, c: 104.5 }, { t: edge, c: 105 }];
    // A finished candle is taken as read, and looked at once more after a quarter of an hour.
    await m.proprLiveTick(now() + 16 * 60_000);
    expect((await doc()).triggered).toHaveProperty("tw");
  });
  it("takes back an order that went out before its condition was met", async () => {
    await begin();
    await put(fresh({ id: "tr" }));
    await tick();
    expect(fake.on).toHaveLength(3);
    await put(fresh({ id: "tr", triggerPrice: 106, triggerDir: "above" } as never));
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on).toEqual([]);
    expect((await doc()).trades).toEqual([]);
    expect((await doc()).waiting?.[0]).toMatchObject({ id: "tr", cond: "above 106" });
  });
  it("closes a trade the owner does not want: the order cancelled or the position closed, and not taken again", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await put(fresh({ id: "b", instrument: "BTC", status: "open" }));
    await tick();
    await tick();
    expect((await doc()).trades.map((t) => [t.id, t.state])).toEqual([["b", "open"], ["a", "resting"]]);
    expect((await press("close", "a")).status).toBe(200);
    expect((await press("close", "b")).status).toBe(200);
    expect((await press("close", "nope")).body.message).toMatch(/not running/);
    for (let i = 0; i < 4; i++) await m.proprLiveTick(now() + 10_000);
    expect(fake.on).toEqual([]);
    expect(fake.positions.every((p) => p.quantity === "0")).toBe(true);
    expect((await doc()).trades.map((t) => [t.id, t.state, t.how])).toEqual([["b", "done", "closed by you"], ["a", "done", "closed by you"]]);
    for (let i = 0; i < 2; i++) await m.proprLiveTick(now() + 20_000);
    expect(fake.entries.filter((o) => o.status === "open")).toEqual([]);
    expect((await doc()).trades).toHaveLength(2);
  });
  it("moves the real stop and target to the owner's, and refuses a stop that raises the risk", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    expect((await press("edit", "a", { stop: 94 })).body.message).toMatch(/nearer/);
    expect((await press("edit", "a", { stop: 98, target: 108 })).status).toBe(200);
    for (let i = 0; i < 4; i++) await tick();
    expect(fake.on.map((o) => [o.type, o.triggerPrice]).sort()).toEqual([["stop_market", "98"], ["take_profit_limit", "108"]]);
    expect((await doc()).trades[0]).toMatchObject({ stop: 98, mine: { stop: 98, target: 108 } });
    await press("edit", "a", { stop: null, target: null });
    for (let i = 0; i < 4; i++) await tick();
    // The target on the book goes back too; the stop follows the coach's again.
    expect(fake.on.map((o) => [o.type, o.triggerPrice]).sort()).toEqual([["stop_market", "95"], ["take_profit_limit", "115"]]);
    expect((await doc()).trades[0].mine).toEqual({ target: 115 });
  });
  it("puts the owner's second stop on the book at the next pass, not three minutes after the first", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice).sort();
    expect((await press("edit", "a", { stop: 97 })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(stops()).toEqual(["97"]);
    // He thinks again a moment later: twenty seconds on it is there, and the one before is gone the pass after.
    expect((await press("edit", "a", { stop: 98 })).status).toBe(200);
    await m.proprLiveTick(now() + 20_000);
    expect(stops()).toContain("98");
    await m.proprLiveTick(now() + 40_000);
    await m.proprLiveTick(now() + 60_000);
    expect(stops()).toEqual(["98"]);
    expect((await doc()).trades[0]).toMatchObject({ stop: 98, mine: { stop: 98 } });
    // The same one pressed again is not another order.
    const posts = fake.posts;
    expect((await press("edit", "a", { stop: 98 })).status).toBe(200);
    await m.proprLiveTick(now() + 80_000);
    expect(fake.posts).toBe(posts);
    // Never without one on the way.
    expect(fake.orders.filter((o) => o.type === "stop_market").every((o) => o.status !== "open" || o.triggerPrice === "98")).toBe(true);
  });
  it("puts the coach's target back when he takes his own away after Propr refused some of his stops", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    expect((await press("edit", "a", { target: 118 })).status).toBe(200);
    await tick();
    await tick();
    await tick();
    const targets = () => fake.on.filter((o) => o.type === "take_profit_limit").map((o) => o.triggerPrice);
    expect(targets()).toEqual(["118"]);
    fake.refuse = (o) => o.type === "stop_market";
    for (const stop of [96, 97, 98, 96, 97]) {
      expect((await press("edit", "a", { stop })).status).toBe(200);
      await tick();
      await tick();
    }
    fake.told.length = 0;
    expect((await press("edit", "a", { target: null })).status).toBe(200);
    await tick();
    await tick();
    await tick();
    expect(targets()).toEqual(["115"]);
    expect(fake.told.filter((x) => /refused your target/.test(x))).toEqual([]);
  });
  it("still tries his target after Propr refused some of his stops", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries[0]);
    await tick();
    await tick();
    fake.refuse = (o) => o.type === "stop_market";
    for (const stop of [96, 97, 98, 96, 97]) {
      expect((await press("edit", "a", { stop })).status).toBe(200);
      await tick();
      await tick();
    }
    expect((await press("edit", "a", { target: 118 })).status).toBe(200);
    await tick();
    await tick();
    expect(fake.on.filter((o) => o.type === "take_profit_limit").map((o) => o.triggerPrice)).toEqual(["118"]);
    // The stop that was there all along still is.
    expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["95"]);
  });
  it("covers the rest of an order that fills after his stop was moved, on the next pass", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    // Half of it fills: the order stays, with the stop it came with for all of it.
    const e = fake.entries[0];
    const all = Number(e.quantity);
    Object.assign(e, { status: "partially_filled", cumulativeQuantity: String(all / 2), positionId: "P1" });
    fake.positions.push(pos({ positionId: "P1", base: e.base, positionSide: e.positionSide, quantity: String(all / 2), unrealizedPnl: "0", markPrice: String(fake.mark) }));
    await tick();
    await tick();
    expect((await press("edit", "a", { stop: 97 })).status).toBe(200);
    await tick();
    await tick();
    const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => [o.triggerPrice, Number(o.quantity)]);
    // His stop is for what is on; the one the order came with has gone.
    expect(stops()).toEqual([["97", all / 2]]);
    // The rest fills a moment later.
    Object.assign(e, { status: "filled", cumulativeQuantity: e.quantity });
    fake.positions[0].quantity = e.quantity;
    await tick();
    await tick();
    expect(stops().some(([at, q]) => at === "97" && q === all)).toBe(true);
    await tick();
    expect(stops()).toEqual([["97", all]]);
  });
  it("never leaves him without a stop when he goes back to the one before, however late Propr's list is", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    vi.useFakeTimers({ toFake: ["Date"], now: now() });
    const answer = fake.handle;
    try {
      const pass = (ms: number, woken = false) => {
        vi.setSystemTime(Date.now() + ms);
        return m.proprLiveTick(Date.now(), woken);
      };
      await pass(20_000);
      fake.fill(fake.entries[0]);
      for (const ms of [20_000, 20_000, 200_000]) await pass(ms);
      const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
      expect(stops()).toEqual(["95"]);
      for (const late of [10_000, 20_000, 40_000, 60_000]) {
        // From here its lists show the orders as they were a while ago.
        const was: { at: number; orders: typeof fake.orders }[] = [];
        const keep = () => was.push({ at: Date.now(), orders: structuredClone(fake.orders) });
        keep();
        fake.handle = function (this: typeof fake, url: string, method: string, body: unknown) {
          if (method === "GET" && /\/orders\?/.test(url)) {
            const real = this.orders;
            this.orders = (was.filter((w) => w.at <= Date.now() - late).at(-1) ?? was[0]).orders;
            try {
              return answer.call(this, url, method, body);
            } finally {
              this.orders = real;
            }
          }
          const got = answer.call(this, url, method, body);
          keep();
          return got;
        } as typeof fake.handle;
        for (const stop of [97, 95.5, 97, 95.5]) {
          expect((await press("edit", "a", { stop })).status).toBe(200);
          await pass(1_000, true);
          for (let i = 0; i < 4; i++) {
            await pass(20_000);
            expect(stops().length, `${late / 1000} s late, back to ${stop}`).toBeGreaterThan(0);
          }
        }
        for (let i = 0; i < 25; i++) {
          await pass(20_000);
          expect(stops().length).toBeGreaterThan(0);
        }
        expect(stops()).toEqual(["95.5"]);
        fake.handle = answer;
      }
    } finally {
      fake.handle = answer;
      vi.useRealTimers();
    }
  });
  /** A loss booked today, beside the trades here. */
  const lossOf = (usd: number) => fake.fills.push({ tradeId: `L${usd}`, positionId: "x", base: "ZZZ", realizedPnl: String(-usd), fee: "0", executedAt: iso(now()) } as never);
  /** The same of the day before: it counts for the account in all, not for today. */
  const lostBefore = (usd: number) => fake.fills.push({ tradeId: `B${usd}`, positionId: "x", base: "ZZZ", realizedPnl: String(-usd), fee: "0", executedAt: iso(now() - 86_400_000) } as never);
  it.each([true, false])("waits with a trade price is far on its way to the stop of, and lets it go once that was touched (touched: %s)", async (touched) => {
    await begin();
    const was = { mid: mids.ABC, bars: bars.ABC };
    try {
      mids.ABC = "98.5";
      await put(fresh({ status: "open", entry: 108, stop: 98, target: 130 }));
      await tick();
      expect((await doc()).waiting).toMatchObject([{ id: "t1", cond: "price is too near the stop" }]);
      expect(fake.entries).toEqual([]);
      const q = 900_000;
      bars.ABC = [{ t: Math.floor(now() / q) * q, c: 104, l: touched ? 97 : 98.2 } as never];
      mids.ABC = "104";
      await tick();
      expect(fake.orders.filter((o) => !o.reduceOnly)).toHaveLength(touched ? 0 : 1);
      if (touched) expect((await doc()).decisions[0]).toMatchObject({ id: "t1", why: "price has been to the stop" });
    } finally {
      mids.ABC = was.mid;
      if (was.bars) bars.ABC = was.bars;
      else delete bars.ABC;
    }
  });
  it("remembers since when a trade waited for its coin: the stop touched hours ago ends it, unless the coach got in anew since", async () => {
    await begin();
    const [h, q] = [3600_000, 900_000];
    const at = Math.floor(now() / q) * q;
    const was = { mid: mids.ABC, bars: bars.ABC };
    const save = async (x: object) => store.set("meta", "proprLive", JSON.stringify({ ...(await doc()), ...x }), iso(Date.now()));
    const day = { status: "open", entry: 100, stop: 95, target: 115, postedAt: undefined, date: iso(now()).slice(0, 10) } as const;
    try {
      mids.ABC = "100";
      await save({ from: Math.floor(now() / 1000) - 2 * 86_400 });
      // His own hand is on the coin.
      fake.positions.push(pos({ positionId: "H", base: "ABC", quantity: "1" }));
      await put(fresh(day));
      await tick();
      expect((await doc()).waiting).toMatchObject([{ id: "t1", cond: "already long ABC" }]);
      await save({ near: { t1: now() - 3 * h } });
      // A time still to come is no new entry.
      await put(fresh({ ...day, openedAt: iso(now() + h) }));
      await tick();
      bars.ABC = [{ t: at - 2 * h, c: 100, l: 94 }, { t: at - h, c: 100, l: 99 }, { t: at, c: 100, l: 99 }] as never;
      fake.positions = [];
      await tick();
      expect((await doc()).decisions[0]).toMatchObject({ id: "t1", why: "price has been to the stop" });
      // In anew an hour ago: the same wait does not count against it. Only the day of the plan is known here, or its time too.
      for (const [id, postedAt] of [["t2", undefined], ["t3", iso(now() - 4 * h)]] as const) {
        fake.orders = [];
        fake.positions = [];
        await save({ near: { [id]: now() - 3 * h }, trades: [] });
        await put(fresh({ ...day, id, postedAt, openedAt: iso(at - h + 60_000) }));
        await tick();
        expect(fake.entries, id).toHaveLength(1);
        // Over for the coach, the note goes.
        await put(fresh({ ...day, id, status: "win" }));
        await tick();
        expect((await doc()).near).toEqual({});
      }
    } finally {
      mids.ABC = was.mid;
      if (was.bars) bars.ABC = was.bars;
      else delete bars.ABC;
    }
  });
  it("goes on taking calls when the stops of all that is on would pass the day's limit together", async () => {
    await begin();
    const coins = ["ABC", "BTC", "ETH", "SOL", "XRP"];
    expect((await press("coach", "coach-a", { risk: 40 })).status).toBe(200);
    for (const coin of coins) {
      await put(fresh({ id: coin, instrument: coin }));
      for (let i = 0; i < 2; i++) await tick();
      for (const o of fake.on.filter((o) => !o.reduceOnly)) fake.fill(o);
      for (let i = 0; i < 2; i++) await tick();
    }
    const d = await doc();
    const on = d.trades.filter((t) => t.state === "open");
    // Propr's end of the day is 150 on this account.
    expect(on.reduce((x, t) => x + t.ticket.risk, 0)).toBeGreaterThan(150);
    expect(d.on).toBe(true);
  });
  it("wakes a pass as soon as prices take the open trades to the loss where everything closes", async () => {
    await begin();
    await put(fresh());
    await tick();
    fake.fill(fake.entries[0]);
    for (let i = 0; i < 2; i++) await tick();
    lossOf(100);
    await tick();
    expect(await doc()).toMatchObject({ on: true, positions: [{ coin: "ABC" }] });
    const p = (await doc()).positions![0];
    const was = mids.ABC;
    m.setWakeGap(0);
    m.startProprLive(600_000);
    try {
      // Nine more lost by the price: not there yet.
      const passes = fake.passAt.length;
      mids.ABC = p.mark - 9 / p.qty!;
      await m.lossWatch();
      await new Promise((r) => setTimeout(r, 300));
      expect(fake.passAt).toHaveLength(passes);
      // Eleven more.
      mids.ABC = p.mark - 11 / p.qty!;
      fake.positions[0].unrealizedPnl = "-11";
      await m.lossWatch();
      await vi.waitFor(async () => expect(await doc()).toMatchObject({ on: false, halted: expect.stringMatching(/loss limit/) }), 3000);
      await vi.waitFor(() => expect(fake.positions.filter((x) => Number(x.quantity) > 0)).toEqual([]), 3000);
    } finally {
      m.stopProprLive();
      mids.ABC = was;
    }
  });
  it("watches a market beside crypto by its own book's prices", async () => {
    await begin();
    lossOf(100);
    // Its book says 3000: eleven more lost than when the account was read.
    fake.positions.push(pos({ positionId: "G", base: "xyz:GOLD", positionSide: "short", quantity: "1", unrealizedPnl: "0", markPrice: "2989" }));
    await tick();
    expect((await doc()).on).toBe(true);
    m.setWakeGap(0);
    m.startProprLive(600_000);
    try {
      const passes = fake.passAt.length;
      await m.lossWatch();
      await vi.waitFor(() => expect(fake.passAt.length).toBeGreaterThan(passes), 3000);
    } finally {
      m.stopProprLive();
    }
  });
  describe("closing at the loss limit", () => {
    const left = () => fake.positions.filter((x) => Number(x.quantity) > 0);
    const woken = () => m.proprLiveTick(now() + 2000, true);
    const waits = () => fake.on.filter((o) => !o.reduceOnly);
    const isOut = (o: any) => o.type === "market" && o.reduceOnly;
    const hand = (x: object) => fake.orders.push({ orderId: "HO", intentId: "hand", positionId: null, type: "limit", side: "buy", positionSide: "long", status: "open", base: "XRP", quantity: "1", price: "90", triggerPrice: null, cumulativeQuantity: "0", reduceOnly: false, ...x } as never);
    const his = (x: object) => fake.positions.push(pos({ positionId: "H", base: "SOL", positionSide: "long", quantity: "2", unrealizedPnl: "0", markPrice: "101", ...x }));
    /** Trades on these coins, and the day at its limit. */
    const lost = async (...coins: string[]) => {
      await begin();
      for (const coin of coins) await put(fresh({ id: coin, instrument: coin }));
      for (let i = 0; i < 2; i++) await tick();
      for (const o of [...fake.entries]) fake.fill(o);
      for (let i = 0; i < 2; i++) await tick();
      expect((await doc()).trades.filter((t) => t.state === "open")).toHaveLength(coins.length);
      lossOf(130);
    };
    it("sends a refused close again on the very next woken pass", async () => {
      await lost("ABC", "BTC");
      let no = 2;
      fake.refuse = (o) => isOut(o) && no-- > 0;
      await woken();
      expect(left()).toHaveLength(2);
      await woken();
      expect(left()).toEqual([]);
    });
    it("sends a close whose answer was lost again under the same id", async () => {
      await lost("ABC");
      const ids: string[] = [];
      const answer = fake.handle.bind(fake);
      fake.handle = (url: string, method: string, body: any) => {
        const its = method === "POST" ? (body?.orders ?? []).filter(isOut) : [];
        ids.push(...its.map((o: any) => o.intentId));
        if (its.length && ids.length < 2) throw new TypeError("fetch failed");
        return answer(url, method, body);
      };
      try {
        await woken();
        expect(left()).toHaveLength(1);
        await woken();
      } finally {
        fake.handle = answer;
      }
      expect(left()).toEqual([]);
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
    });
    it("closes what is on before it takes back what rests", async () => {
      await lost("ABC", "BTC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      for (let i = 0; i < 2; i++) await tick();
      expect(waits()).toHaveLength(1);
      lossOf(130);
      fake.log.length = 0;
      await woken();
      expect(left()).toEqual([]);
      expect(waits()).toEqual([]);
      const posts = fake.log.filter((x) => x.method === "POST").map((x) => x.path);
      expect(posts.findIndex((x) => x.endsWith("/cancel"))).toBeGreaterThan(posts.filter((x) => !x.endsWith("/cancel")).length - 1);
    });
    it("closes an order that filled just as everything was being closed, also once the loss is less", async () => {
      await lost("ABC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      for (let i = 0; i < 2; i++) await tick();
      lossOf(130);
      // Taken back too late: it is filled instead.
      fake.onCancel = (o) => (o.base === "ETH" && !o.reduceOnly ? (fake.fill(o), true) : false);
      await woken();
      expect(left()).toHaveLength(1);
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      // The pass that sees it closes it.
      await woken();
      expect(left()).toEqual([]);
      expect((await doc()).on).toBe(false);
    });
    it("closes what the owner had on the account too, and nothing he puts there afterwards", async () => {
      await lost("ABC");
      fake.positions.push(pos({ positionId: "H", base: "SOL", positionSide: "short", quantity: "2", unrealizedPnl: "0", markPrice: "101" }));
      fake.orders.push({ orderId: "HO", intentId: "hand", positionId: null, type: "limit", side: "buy", positionSide: "long", status: "open", base: "XRP", quantity: "1", price: "90", triggerPrice: null, cumulativeQuantity: "0", reduceOnly: false } as never);
      await woken();
      expect(left()).toEqual([]);
      expect(fake.on.filter((o) => o.orderId === "HO")).toEqual([]);
      for (let i = 0; i < 5; i++) await tick();
      expect((await doc()).pull).toBeUndefined();
      fake.positions.push(pos({ positionId: "H2", base: "SOL", positionSide: "long", quantity: "1", unrealizedPnl: "0", markPrice: "101" }));
      for (let i = 0; i < 3; i++) await tick();
      expect(left().map((p) => p.positionId)).toEqual(["H2"]);
    });
    it("does not count a stop twice that was hit as the account was read", async () => {
      await lost("ABC", "BTC");
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      lossOf(80);
      const p = fake.positions.find((x) => x.base === "ABC")!;
      // 80 before and 20 by this stop, of 110. Propr still lists the position.
      p.unrealizedPnl = "-20";
      fake.fills.push({ tradeId: "S1", positionId: p.positionId, base: "ABC", realizedPnl: "-20", fee: "0", quantity: p.quantity, executedAt: iso(now()) } as never);
      await woken();
      expect((await doc()).on).toBe(true);
      expect(left()).toHaveLength(2);
    });
    it("counts the whole loss of what is left after a part was sold", async () => {
      await lost("ABC");
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      const p = fake.positions[0];
      const q = Number(p.quantity);
      p.quantity = String(q * 0.4);
      p.unrealizedPnl = "-140";
      fake.fills.push({ tradeId: "S1", positionId: p.positionId, base: "ABC", realizedPnl: "-5", fee: "0", quantity: String(q * 0.6), executedAt: iso(now()) } as never);
      await woken();
      expect((await doc()).on).toBe(false);
      expect(left()).toEqual([]);
    });
    it("closes though the list of orders cannot be read", async () => {
      await lost("ABC", "BTC");
      fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
      await woken();
      expect(left()).toEqual([]);
    });
    it("closes a trade whose entry Propr never listed", async () => {
      await begin();
      await put(fresh({ id: "ABC" }));
      await tick();
      fake.fill(fake.entries[0]);
      const entry = fake.orders.findIndex((o) => !o.reduceOnly);
      fake.orders.splice(entry, 1);
      const d = await doc();
      const t = d.trades[0];
      expect(t.state).toBe("resting");
      const out = m.idOf(d.account!, t.at, t.id, "entry");
      if (!t.sends.length) t.sends = [{ orders: [{ intentId: out, type: "limit" } as never], sent: 1, at: now() }];
      await m.saveLive(d);
      lossOf(130);
      for (let i = 0; i < 2; i++) await woken();
      expect(left()).toEqual([]);
    });
    it("tells once when closes are taken and nothing comes of them", async () => {
      await lost("ABC");
      his({});
      const log = vi.spyOn(await import("../server/telegram"), "sendTelegram").mockResolvedValue(true);
      fake.swallow = isOut;
      const at = now();
      try {
        for (let i = 1; i < 8; i++) await m.proprLiveTick(at + i * 20_000);
        expect(log.mock.calls.filter((c) => /does not close/.test(String(c[0])))).toHaveLength(2);
      } finally {
        log.mockRestore();
      }
    });
    it("keeps the stop of the owner's position on while Propr refuses to close it", async () => {
      await lost("ABC");
      his({});
      hand({ orderId: "HS", intentId: "h1", positionId: "H", type: "stop_market", side: "sell", base: "SOL", triggerPrice: "90", reduceOnly: true });
      fake.refuse = isOut;
      for (let i = 0; i < 3; i++) await tick();
      expect(fake.on.some((o) => o.orderId === "HS")).toBe(true);
    });
    it("leaves alone a position of the owner's where our order was only waiting, and an order he puts in later", async () => {
      await lost("ABC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      for (let i = 0; i < 2; i++) await tick();
      lossOf(130);
      // The whole list of orders is not to be had in the pass that closes.
      fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
      await woken();
      fake.fail = null;
      his({ positionId: "H4", base: "ETH" });
      hand({ orderId: "HL", intentId: ulidOf(now() + 60_000, Buffer.alloc(32, 7)) });
      for (let i = 0; i < 6; i++) await tick();
      expect(left().map((p) => p.positionId)).toEqual(["H4"]);
      expect(waits().map((o) => o.orderId)).toEqual(["HL"]);
    });
    it("reads the loss a second time before it closes everything", async () => {
      await lost("ABC");
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      fake.positions[0].unrealizedPnl = "-900";
      const answer = fake.handle.bind(fake);
      let reads = 0;
      fake.handle = (url: string, method: string, body: any) => {
        if (method === "GET" && url.includes("/positions") && !url.match(/offset=[1-9]/) && ++reads === 2) fake.positions[0].unrealizedPnl = "0";
        return answer(url, method, body);
      };
      try {
        await woken();
      } finally {
        fake.handle = answer;
      }
      expect((await doc()).on).toBe(true);
      expect(left()).toHaveLength(1);
    });
    it("closes a zone before its waiting parts, and though they cannot be cancelled", async () => {
      await begin();
      await put(fresh({ id: "zr", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115 } as never));
      for (let i = 0; i < 2; i++) await tick();
      fake.fill(fake.entries[0]);
      for (let i = 0; i < 3; i++) await tick();
      expect(waits().length).toBeGreaterThan(1);
      lossOf(130);
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/cancel") ? 429 : null);
      fake.log.length = 0;
      await woken();
      expect(left()).toEqual([]);
      const posts = fake.log.filter((x) => x.method === "POST").map((x) => x.path.endsWith("/cancel"));
      expect(posts[0]).toBe(false);
      expect(posts).toContain(true);
      fake.fail = null;
      for (let i = 0; i < 5; i++) await tick();
      expect(fake.on).toEqual([]);
      expect((await doc()).trades[0].state).toBe("done");
    });
    it.each([true, false])("closes what a waiting part of a zone got as it was taken back, though that is a new position (orders read: %s)", async (listed) => {
      await begin();
      await put(fresh({ id: "zr", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115 } as never));
      for (let i = 0; i < 2; i++) await tick();
      fake.fill(fake.entries[0]);
      for (let i = 0; i < 3; i++) await tick();
      lossOf(130);
      let late = 0;
      fake.onCancel = (o) => {
        if (o.reduceOnly || late++) return false;
        // The one that was closed is gone from Propr: what fills now opens another.
        fake.positions = left();
        fake.fill(o);
        return true;
      };
      if (!listed) fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
      await woken();
      fake.fail = null;
      for (let i = 0; i < 6; i++) await tick();
      expect(late).toBeGreaterThan(0);
      expect(left()).toEqual([]);
      expect(fake.on).toEqual([]);
    });
    it("closes an entry Propr never listed that fills after the limit", async () => {
      await lost("ABC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      let hid: any = null;
      fake.swallow = (o) => (!o.reduceOnly && o.base === "ETH" ? ((hid ??= o), true) : false);
      await tick();
      expect(hid).not.toBeNull();
      lossOf(130);
      await woken();
      his({ positionId: "N", base: "ETH" });
      for (let i = 0; i < 2; i++) await woken();
      expect(left()).toEqual([]);
    });
    it("closes the rest of an entry of ours that was never listed, though the owner sold some of it", async () => {
      await lost("ABC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      fake.swallow = (o) => !o.reduceOnly && o.base === "ETH";
      await tick();
      lossOf(130);
      await woken();
      his({ positionId: "N", base: "ETH", quantity: "1" });
      hand({ orderId: "HS", intentId: "h1", positionId: "N", type: "market", side: "sell", base: "ETH", status: "filled", cumulativeQuantity: "1", reduceOnly: true });
      fake.fills.push({ tradeId: "HF", orderId: "HS", positionId: "N", base: "ETH", realizedPnl: "1", fee: "0", quantity: "1", executedAt: iso(now()) } as never);
      for (let i = 0; i < 2; i++) await woken();
      expect(left()).toEqual([]);
    });
    it.each([true, false])("leaves alone what the owner opens where our entry never got through (refused: %s)", async (refused) => {
      await lost("ABC");
      await put(fresh({ id: "ETH", instrument: "ETH" }));
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      const mine = (o: any) => !o.reduceOnly && o.base === "ETH";
      if (refused) fake.refuse = mine;
      else fake.swallow = mine;
      await tick();
      lossOf(130);
      await woken();
      hand({ base: "ETH", price: "101" });
      fake.fill(fake.orders.find((o) => o.orderId === "HO"));
      for (let i = 0; i < 3; i++) await woken();
      expect(left().map((p) => p.base)).toEqual(["ETH"]);
      for (let i = 0; i < 5; i++) await tick();
      expect(left().map((p) => p.base)).toEqual(["ETH"]);
    });
    it("asks for the whole list of orders once when it cannot be read, however many are on", async () => {
      await lost("ABC", "BTC", "SOL");
      let asked = 0;
      fake.fail = (method, path, q) => (method === "GET" && path.endsWith("/orders") ? (q.get("base") || asked++, 500) : null);
      fake.log.length = 0;
      await woken();
      expect(left()).toEqual([]);
      const lists = () => fake.log.filter((x) => x.method === "GET" && x.path.endsWith("/orders") && x.q.get("base")).map((x) => x.q.get("base"));
      expect(new Set(lists()).size).toBe(1);
    });
    it("closes what the owner's own order got when it filled before it was taken back", async () => {
      await lost("ABC");
      hand({});
      fake.onCancel = (o) => (o.orderId === "HO" ? (fake.fill(o), true) : false);
      for (let i = 0; i < 3; i++) await woken();
      expect(left()).toEqual([]);
      for (let i = 0; i < 6; i++) await tick();
      expect((await doc()).pull).toBeUndefined();
    });
    it("takes back the stop of the owner's position once that is gone, and his stop order that would open one", async () => {
      await lost("ABC");
      his({});
      hand({ orderId: "HS", intentId: "h1", positionId: "H", type: "stop_market", side: "sell", base: "SOL", triggerPrice: "90", reduceOnly: true });
      hand({ orderId: "HE", intentId: "h2", type: "stop_market", triggerPrice: "120" });
      const seen: boolean[] = [];
      fake.onCancel = (o) => (o.orderId === "HS" && seen.push(left().some((p) => p.positionId === "H")), false);
      for (let i = 0; i < 6; i++) await tick();
      expect(fake.on).toEqual([]);
      expect(seen).toEqual([false]);
      expect((await doc()).pull).toBeUndefined();
    });
    it("leaves alone what the owner opens while it is still closing, on the same coin too", async () => {
      await lost("ABC", "BTC");
      fake.refuse = (o) => isOut(o) && o.base === "BTC";
      await woken();
      expect(left().map((p) => p.base)).toEqual(["BTC"]);
      his({ positionId: "H2" });
      // In place of ours, which was closed a moment ago.
      fake.positions = fake.positions.filter((p) => p.base !== "ABC");
      his({ positionId: "H3", base: "ABC" });
      for (let i = 0; i < 6; i++) await tick();
      fake.refuse = null;
      for (let i = 0; i < 6; i++) await tick();
      expect(left().map((p) => p.positionId).sort()).toEqual(["H2", "H3"]);
      expect((await doc()).trades.every((t) => t.state === "done")).toBe(true);
    });
    it("goes on after Stop, and does not start while it closes or the day is past the limit", async () => {
      await lost("ABC");
      his({});
      fake.refuse = isOut;
      await woken();
      expect((await press("stop")).status).toBe(200);
      expect((await press("start")).body.message).toMatch(/Still closing/);
      fake.refuse = null;
      await woken();
      expect(left()).toEqual([]);
      for (let i = 0; i < 6; i++) await tick();
      his({ positionId: "H2" });
      expect((await press("start")).body.message).toMatch(/after midnight UTC/);
      await tick();
      expect(left()).toHaveLength(1);
      fake.fills = [];
      expect((await press("start")).status).toBe(200);
      await tick();
      expect(left()).toHaveLength(1);
      expect((await doc()).on).toBe(true);
    });
    it("holds after Stop too, while its trades are on", async () => {
      await lost("ABC");
      fake.fills = fake.fills.filter((f: any) => f.base !== "ZZZ");
      expect((await press("stop")).status).toBe(200);
      await tick();
      expect(left()).toHaveLength(1);
      lossOf(130);
      await woken();
      expect(left()).toEqual([]);
      expect((await doc()).halted).toMatch(/loss limit/);
    });
    it("closes a position again a few seconds on when it is still listed, not on every pass", async () => {
      await lost("ABC");
      his({});
      const ids: Record<string, Set<string>> = {};
      // Taken in and listed as filled, the position untouched.
      const fill = fake.fill.bind(fake);
      let real = false;
      fake.fill = (o: any) => {
        if (!isOut(o)) return fill(o);
        (ids[o.base] ??= new Set()).add(o.intentId);
        if (real) fill(o);
        else Object.assign(o, { status: "filled", cumulativeQuantity: o.quantity });
      };
      const at = now();
      for (const s of [2, 3, 4]) await m.proprLiveTick(at + s * 1000, true);
      expect([ids.ABC.size, ids.SOL.size]).toEqual([1, 1]);
      real = true;
      await m.proprLiveTick(at + 8000, true);
      expect([ids.ABC.size, ids.SOL.size]).toEqual([2, 2]);
      expect(left()).toEqual([]);
    });
    it("sends another close when Propr neither lists nor refuses one", async () => {
      await lost("ABC");
      const ids = new Set<string>();
      fake.swallow = (o) => isOut(o) && ids.add(o.intentId).size < 2;
      const at = now();
      for (const s of [2, 4, 6, 20]) await m.proprLiveTick(at + s * 1000, true);
      expect(ids.size).toBe(2);
      expect(left()).toEqual([]);
    });
    it("leaves it to the loop after five minutes of refusals", async () => {
      await lost("ABC");
      his({});
      fake.refuse = isOut;
      for (let i = 0; i < 5; i++) await woken();
      m.setWakeGap(0);
      m.startProprLive(600_000);
      try {
        const before = fake.passAt.length;
        await m.lossWatch();
        await vi.waitFor(() => expect(fake.passAt.length).toBeGreaterThan(before), 3000);
        await new Promise((r) => setTimeout(r, 300));
        await m.proprLiveTick(now() + 6 * 60_000, true);
        const passes = fake.passAt.length;
        await m.lossWatch();
        await new Promise((r) => setTimeout(r, 300));
        expect(fake.passAt).toHaveLength(passes);
      } finally {
        m.stopProprLive();
      }
    });
    it("goes on by itself every two seconds until nothing is left", async () => {
      await lost("ABC", "BTC");
      let no = 3;
      fake.refuse = (o) => isOut(o) && no-- > 0;
      m.setWakeGap(0);
      m.startProprLive(600_000);
      try {
        // The pass the loop would make; from here on only its own clock wakes it.
        await tick();
        expect(left().length).toBeGreaterThan(0);
        await vi.waitFor(() => expect(left()).toEqual([]), { timeout: 9000, interval: 100 });
        const passes = fake.passAt.length;
        m.stopProprLive();
        await new Promise((r) => setTimeout(r, 2500));
        expect(fake.passAt.length).toBeLessThanOrEqual(passes + 1);
      } finally {
        m.stopProprLive();
      }
    }, 20_000);
  });
  it("lets more rest than the account may lose, and pulls the others once enough of it has filled", async () => {
    await begin();
    lostBefore(150);
    const coins = ["ABC", "BTC", "ETH", "SOL", "XRP", "ADA", "DOT", "LTC", "BNB"].filter((x) => mids[x] != null);
    // Two at twice the usual are 80 of the 125 it may still lose, the third 120.
    expect((await press("coach", "coach-a", { risk: 40 })).status).toBe(200);
    for (const coin of coins) await put(fresh({ id: coin, instrument: coin }));
    for (let i = 0; i < 2; i++) await tick();
    const risk = async (state: string) => (await doc()).trades.filter((t) => t.state === state).reduce((x, t) => x + t.ticket.risk, 0);
    expect(await risk("resting")).toBeGreaterThan(0.025 * (await doc()).size);
    const n = (await doc()).trades.length;
    for (const o of fake.entries.slice(0, 2)) fake.fill(o);
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).trades.filter((t) => t.state === "resting")).toHaveLength(n - 2);
    fake.fill(fake.entries[2]);
    // The pass that sees it filled, and the next.
    for (let i = 0; i < 2; i++) await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
    for (let i = 0; i < 2; i++) await tick();
    expect((await doc()).trades.filter((t) => t.state === "resting")).toEqual([]);
    expect(await risk("open")).toBeLessThanOrEqual(0.025 * (await doc()).size);
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
  });
  it("pulls nothing over a part that filled while Propr's list lacks its position", async () => {
    await begin();
    for (const coin of ["ABC", "BTC", "ETH", "SOL"]) await put(fresh({ id: coin, instrument: coin }));
    for (let i = 0; i < 2; i++) await tick();
    const n = fake.entries.length;
    for (const o of fake.entries.slice(0, 2)) fake.fill(o);
    for (let i = 0; i < 3; i++) await tick();
    // On 40, and 208 lost: 27 of room. A tenth of the third fills, and the list of positions is a pass late with it.
    lostBefore(150);
    lossOf(58);
    const third = fake.entries[2];
    third.cumulativeQuantity = String(Number(third.quantity) / 10);
    for (let i = 0; i < 2; i++) await tick();
    expect(fake.entries.slice(2).map((o) => o.status)).toEqual(Array(n - 2).fill("open"));
  });
  it("keeps what rests however much is filled, and pulls it once it could end the account past its limit", async () => {
    await begin();
    // Five calls of 20 each on an account of 5,000 with 125 of its 275 left.
    lostBefore(150);
    for (const [i, coin] of ["ABC", "BTC", "ETH", "SOL", "XRP"].entries()) await put(fresh({ id: `c${i}`, instrument: coin }));
    for (let i = 0; i < 2; i++) await tick();
    const resting = (await doc()).trades.filter((t) => t.state === "resting");
    expect(resting.length).toBeGreaterThan(3);
    for (const o of fake.entries.slice(0, 3)) fake.fill(o);
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).trades.filter((t) => t.state === "resting")).toHaveLength(resting.length - 3);
    // Booked since: with the three that are on, one more could take the account past it.
    lossOf(60);
    for (let i = 0; i < 4; i++) await tick();
    const d = await doc();
    expect(d.trades.filter((t) => t.state === "open")).toHaveLength(3);
    expect(d.trades.filter((t) => t.state === "resting")).toEqual([]);
    expect(fake.entries.filter((o) => o.status === "open")).toEqual([]);
    // Not put aside: they wait for room.
    expect(d.waiting?.filter((w) => w.cond === "could pass the loss limit").length).toBeGreaterThan(0);
    expect(d.decisions.filter((x) => x.why === "could pass the loss limit")).toEqual([]);
  });
  describe("a zone whose parts were taken back for want of room", () => {
    const zone = (x: object = {}) => fresh({ id: "zr", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, ...x } as never);
    const parts = () => fake.on.filter((o) => o.base === "ABC" && !o.reduceOnly).map((o) => o.price);
    let at = 0;
    const pass = async (n = 1) => {
      for (let i = 0; i < n; i++) await m.proprLiveTick(now() + (at += 20_000));
    };
    /** The zone's first order fills, others' trades fill beside it, and a loss leaves too little of the account's room for its parts. */
    const crowd = async () => {
      at = 0;
      await begin();
      lostBefore(150);
      await put(zone());
      await pass(3);
      expect(parts()).toEqual(["100", "99", "98", "97"]);
      fake.fill(fake.entries[0]);
      await pass(3);
      // On their own these hold; with the parts on top they do not.
      for (const coin of ["BTC", "ETH", "SOL"]) await put(fresh({ id: `o${coin}`, instrument: coin }));
      await pass(3);
      for (const o of fake.entries.filter((o) => o.base !== "ABC" && o.status === "open")) fake.fill(o);
      await pass(2);
      expect(parts()).toEqual(["99", "98", "97"]);
      lossOf(51);
      await pass(2);
    };
    const over = async () => {
      for (const coin of ["BTC", "ETH", "SOL"]) await put(fresh({ id: `o${coin}`, instrument: coin, status: "win" }));
      await pass(8);
    };
    it("sends them again once there is room, each with its stop, and only once", async () => {
      await crowd();
      const held = parts();
      expect(held.length).toBeLessThan(3);
      await over();
      expect(parts().sort()).toEqual(["97", "98", "99"]);
      const t = (await doc()).trades.find((x) => x.id === "zr")!;
      expect(t).toMatchObject({ state: "open", stop: 92 });
      expect(t.rest).toBeGreaterThan(0);
      expect(fake.on.filter((o) => o.base === "ABC" && o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["92", "92", "92", "92"]);
      const sent = fake.entries.length;
      await pass(5);
      expect(fake.entries).toHaveLength(sent);
      // One of them fills like any other part.
      fake.fill(fake.on.find((o) => o.base === "ABC" && !o.reduceOnly && o.price === "99")!);
      await pass(4);
      expect((await doc()).trades.find((x) => x.id === "zr")).toMatchObject({ added: 1, state: "open" });
    });
    it("leaves them off once the coach has taken profit", async () => {
      await crowd();
      const held = parts();
      await put(zone({ status: "open", events: [{ at: iso(now() + at), kind: "tp", pct: 50, price: 105 }] }));
      await over();
      expect(held.length).toBeLessThan(3);
      expect(parts()).toEqual([]);
    });
    const mine = async () => (await doc()).trades.find((x) => x.id === "zr")!;
    it("sends only as many as there is room for, and no more on a fill the position does not show yet", async () => {
      await crowd();
      await pass(5);
      expect(parts()).toEqual(["99"]);
      expect(await mine()).toMatchObject({ again: 1 });
      const p = fake.positions.find((x) => x.base === "ABC")!;
      const was = p.quantity;
      fake.fill(fake.on.find((o) => o.base === "ABC" && !o.reduceOnly)!);
      const is = p.quantity;
      p.quantity = was;
      const sent = fake.entries.length;
      await pass(3);
      expect(fake.entries).toHaveLength(sent);
      p.quantity = is;
      await pass(3);
      expect(fake.entries).toHaveLength(sent);
    });
    it("keeps to what the account may still lose", async () => {
      await crowd();
      await pass(3);
      fake.on.filter((o) => o.base === "ABC" && !o.reduceOnly).forEach((o) => (o.status = "cancelled"));
      // One other trade stays on, and most of the room is lost.
      for (const coin of ["ETH", "SOL"]) await put(fresh({ id: `o${coin}`, instrument: coin, status: "win" }));
      fake.fills = [{ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: "-99.5", fee: "0", executedAt: iso(now()) }] as never;
      lostBefore(155);
      await pass(6);
      expect((await doc()).on).toBe(true);
      expect(parts()).toEqual([]);
    });
    it("leaves them off when some was taken off on Propr itself", async () => {
      await crowd();
      const p = fake.positions.find((x) => x.base === "ABC")!;
      p.quantity = String(Number(p.quantity) / 2);
      const before = parts();
      await over();
      expect(parts()).toEqual(before);
    });
    it("sends none while switched off, nor ones taken back for that", async () => {
      at = 0;
      await begin();
      await put(zone());
      await pass(3);
      fake.fill(fake.entries[0]);
      await pass(2);
      await press("stop");
      await pass(3);
      expect(parts()).toEqual([]);
      expect((await mine()).room ?? []).toEqual([]);
      await press("start");
      await pass(4);
      expect(parts()).toEqual([]);
    });
    it("does not double one whose answer was lost, nor send again one that never left the book", async () => {
      await crowd();
      fake.loseNext = true;
      await over();
      expect(parts().sort()).toEqual(["97", "98", "99"]);
      // Marked as taken back while it still rests: the mark goes, so one cancelled by hand later stays off.
      const d = await doc();
      await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: d.trades.map((t) => (t.id === "zr" ? { ...t, room: t.rungs!.map((r) => r.id) } : t)) }), iso(Date.now()));
      await pass(2);
      expect((await mine()).room).toEqual([]);
      for (const o of fake.on.filter((o) => o.base === "ABC" && !o.reduceOnly)) o.status = "cancelled";
      await pass(3);
      expect(parts()).toEqual([]);
    });
    it("does the same for the zone this happened to before it was remembered, not while an older server may still run", async () => {
      at = 0;
      await begin();
      const id = "2026-12-25-loma-zec-1";
      await put(zone({ id }));
      await pass(3);
      fake.fill(fake.entries[0]);
      await pass(2);
      const gone = fake.entries.slice(1);
      for (const o of gone) o.status = "cancelled";
      await pass();
      expect(parts()).toEqual([]);
      const now2 = await doc();
      await store.set("meta", "proprLive", JSON.stringify({ ...now2, trades: now2.trades.map((t) => ({ ...t, at: 1798247408109 })) }), iso(Date.now()));
      m.setBegan(now() + at);
      await pass(3);
      expect(parts()).toEqual([]);
      m.setBegan(0);
      await pass(3);
      expect(parts()).toEqual(["99", "98", "97"]);
      // Taken off by hand after that, they stay off.
      for (const o of fake.on.filter((o) => !o.reduceOnly)) o.status = "cancelled";
      await pass(3);
      expect(parts()).toEqual([]);
    });
    it("leaves off a part taken back by hand", async () => {
      at = 0;
      await begin();
      await put(zone());
      await pass(3);
      fake.fill(fake.entries[0]);
      await pass(2);
      fake.entries[1].status = "cancelled";
      await pass(5);
      expect(parts()).toEqual(["98", "97"]);
    });
  });
  it("takes nothing back when a trade is stopped as planned, coach's or the owner's own", async () => {
    await begin();
    for (const coin of ["ABC", "BTC", "ETH", "SOL", "XRP"]) await put(fresh({ id: `s${coin}`, instrument: coin }));
    for (let i = 0; i < 3; i++) await tick();
    // Nearly all the day may lose is on or waiting: five at 24 on 125.
    const d = await doc();
    await store.set("meta", "proprLive", JSON.stringify({ ...d, trades: d.trades.map((t) => ({ ...t, ticket: { ...t.ticket, risk: 24 } })) }), iso(Date.now()));
    for (const o of fake.entries.filter((o) => o.base !== "XRP")) fake.fill(o);
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades.filter((t) => t.state === "resting")).toHaveLength(1);
    const p = fake.positions.find((x) => x.base === "ABC")!;
    fake.positions = fake.positions.filter((x) => x !== p);
    for (const o of fake.on.filter((o) => o.base === "ABC")) o.status = "cancelled";
    fake.fills.push({ tradeId: "S", positionId: p.positionId, base: "ABC", realizedPnl: "-24", fee: "0", executedAt: iso(now()) } as never);
    const before = fake.entries.length;
    for (let i = 0; i < 6; i++) await tick();
    expect((await doc()).trades.find((t) => t.id === "sABC")).toMatchObject({ state: "done" });
    expect((await doc()).trades.filter((t) => t.state === "resting").map((t) => t.ticket.coin)).toEqual(["XRP"]);
    expect(fake.entries).toHaveLength(before);
  });
  it("takes nothing back for a loss that is listed a pass before its position goes, but does when it stays", async () => {
    await begin();
    for (const coin of ["ABC", "BTC"]) await put(fresh({ id: `w${coin}`, instrument: coin }));
    for (let i = 0; i < 2; i++) await tick();
    fake.fill(fake.entries.find((o) => o.base === "ABC")!);
    for (let i = 0; i < 2; i++) await tick();
    const resting = () => fake.on.filter((o) => !o.reduceOnly).map((o) => o.base);
    const row = { tradeId: "W", positionId: "x", base: "ZZZ", realizedPnl: "-95", fee: "0", executedAt: iso(now()) };
    fake.fills.push(row as never);
    await tick();
    expect(resting()).toEqual(["BTC"]);
    fake.fills = fake.fills.filter((f) => (f as unknown) !== row);
    await tick();
    fake.fills.push(row as never);
    await tick();
    expect(resting()).toEqual(["BTC"]);
    await tick();
    expect(resting()).toEqual([]);
  });
  it("pulls what rests near the end of what the account may lose in all", async () => {
    await begin();
    await put(fresh({ id: "all" }));
    await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toHaveLength(1);
    // 260 of 275 lost, none of it today.
    fake.fills.push({ tradeId: "Y", positionId: "x", base: "ZZZ", realizedPnl: "-260", fee: "0", executedAt: iso(now() - 2 * 86_400_000) } as never);
    for (let i = 0; i < 3; i++) await tick();
    expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
    expect((await doc()).on).toBe(true);
    expect((await doc()).waiting).toMatchObject([{ id: "all", cond: "could pass the loss limit" }]);
  });
  it("scales one order's risk on the owner's word, and takes half of a filled trade off", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    const was = (await doc()).trades[0].ticket;
    expect((await press("scale", "a", { x: 2 })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    const now2 = (await doc()).trades[0];
    expect(now2).toMatchObject({ id: "a", state: "resting", scale: 2 });
    expect(now2.ticket.risk).toBeCloseTo(was.risk * 2, 0);
    expect(fake.entries.filter((o) => o.status === "open")).toHaveLength(1);
    expect((await press("scale", "a", { x: 3 })).status).toBe(400);
    fake.fill(fake.entries.find((o) => o.status === "open")!);
    await tick();
    await tick();
    expect((await press("scale", "a", { x: 0.5 })).body.message).toMatch(/filled/);
    const size = Number(fake.positions[0].quantity);
    expect((await press("cut", "a")).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
    // Pressed again within half a minute, though the first is done: what is left may not be listed yet.
    expect((await press("cut", "a")).body.message).toMatch(/already/);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
  });
  it("sizes a coach's next orders by the owner's dollars, and leaves alone what is out or on", async () => {
    await begin();
    for (const [id, instrument] of [["on", "ABC"], ["r1", "BTC"], ["r2", "XRP"]]) await put(fresh({ id, instrument }));
    await tick();
    fake.fill(fake.entries.find((o) => o.base === "ABC")!);
    for (let i = 0; i < 2; i++) await tick();
    const usual = (await doc()).size * PROPR_LIMITS.risk;
    const before = (await doc()).trades.map((t) => ({ id: t.id, at: t.at, ticket: t.ticket }));
    const sent = fake.entries.length;
    expect((await press("coach", "coach-a", { risk: usual * 3 })).status).toBe(409);
    expect((await press("coach", "coach-a", { risk: usual * 0.2 })).status).toBe(409);
    expect((await press("coach", "coach-a", { risk: usual * 2 })).status).toBe(200);
    expect((await page()).coach).toEqual({ "coach-a": usual * 2 });
    for (let i = 0; i < 4; i++) await tick();
    expect((await doc()).trades.map((t) => ({ id: t.id, at: t.at, ticket: t.ticket }))).toEqual(before);
    expect(fake.entries).toHaveLength(sent);
    // Halved by hand, it is half of what it was, not of what he is set to since.
    expect((await press("scale", "r1", { x: 0.5 })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades.find((t) => t.id === "r1")!.ticket.risk / before.find((t) => t.id === "r1")!.ticket.risk).toBeCloseTo(0.5, 1);
    // One of his called after it, and one of another coach's.
    await press("close", "r1");
    await press("close", "r2");
    for (let i = 0; i < 2; i++) await tick();
    await put(fresh({ id: "new", instrument: "BTC" }));
    await put(fresh({ id: "other", source: "coach-b", instrument: "XRP" }));
    for (let i = 0; i < 2; i++) await tick();
    const risk = async (id: string) => (await doc()).trades.find((t) => t.id === id)!.ticket.risk;
    expect((await risk("new")) / before.find((t) => t.id === "r1")!.ticket.risk).toBeCloseTo(2, 1);
    expect(await risk("other")).toBeCloseTo(before.find((t) => t.id === "r2")!.ticket.risk, 1);
    // Back to the usual size is nothing set.
    expect((await press("coach", "coach-a", { risk: usual })).status).toBe(200);
    expect((await page()).coach).toEqual({});
  });
  it("sends an order taken back out again at the size it had, and one that was off at the size of now", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    const usual = (await doc()).size * PROPR_LIMITS.risk;
    const risk = async () => (await doc()).trades.find((t) => t.id === "a" && t.state === "resting")?.ticket.risk;
    const was = (await risk())!;
    const away = async () => {
      mids.ABC = "130";
      await put(fresh({ id: "a", target: 160 }));
      for (let i = 0; i < 3; i++) await tick();
      expect(await risk()).toBeUndefined();
    };
    const back = async () => {
      mids.ABC = "101";
      for (let i = 0; i < 3; i++) await tick();
    };
    // Set while it was out: it keeps its size, also when price leaves and comes back.
    expect((await press("coach", "coach-a", { risk: usual * 2 })).status).toBe(200);
    await away();
    // Another coach set in between is nothing to it.
    expect((await press("coach", "coach-b", { risk: usual * 0.5 })).status).toBe(200);
    await back();
    expect(await risk()).toBeCloseTo(was, 1);
    // Cut while nothing of it was out: the cut counts.
    await away();
    expect((await press("coach", "coach-a", { risk: usual * 0.5 })).status).toBe(200);
    await back();
    expect((await risk())! / was).toBeCloseTo(0.5, 1);
    // Another coach set while it is out does not hold it to its size: his own cut after that counts.
    expect((await press("coach", "coach-b", { risk: usual })).status).toBe(200);
    expect((await doc()).sized ?? {}).toEqual({});
    // The call over, nothing of it is kept.
    expect((await press("coach", "coach-a", { risk: usual })).status).toBe(200);
    expect((await doc()).sized).toEqual({ a: { coach: "coach-a", share: 0.5 } });
    await put(fresh({ id: "a", status: "loss" } as Partial<CoachTrade>));
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).sized ?? {}).toEqual({});
  });
  it("halves the order that is out, also one that was sent again smaller for want of room", async () => {
    await begin();
    const usual = (await doc()).size * PROPR_LIMITS.risk;
    const risk = async () => (await doc()).trades.find((t) => t.id === "a" && t.state === "resting")?.ticket.risk;
    expect((await press("coach", "coach-a", { risk: usual * 2.5 })).status).toBe(200);
    await put(fresh({ id: "a" }));
    await tick();
    expect((await risk())! / usual).toBeCloseTo(2.5, 0);
    expect((await press("coach", "coach-a", { risk: usual * 2 })).status).toBe(200);
    mids.ABC = "130";
    await put(fresh({ id: "a", target: 160 }));
    for (let i = 0; i < 3; i++) await tick();
    expect(await risk()).toBeUndefined();
    fake.fills.push({ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: String(-usual * 4.4), fee: "0", executedAt: iso(now()) } as never);
    mids.ABC = "101";
    for (let i = 0; i < 3; i++) await tick();
    expect(await risk()).toBeLessThanOrEqual(usual);
    expect((await press("scale", "a", { x: 0.5 })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(await risk()).toBeLessThanOrEqual(usual * 0.5);
  });
  it("sends a coach's trade at the usual size where the day has no room for his larger one", async () => {
    await begin();
    const usual = (await doc()).size * PROPR_LIMITS.risk;
    // 4.4 times the usual risk lost today: room for one more at that, not for one at 2.5 times it.
    fake.fills.push({ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: String(-usual * 4.4), fee: "0", executedAt: iso(now()) } as never);
    expect((await press("coach", "coach-a", { risk: usual * 2.5 })).status).toBe(200);
    await put(fresh({ id: "a" }));
    for (let i = 0; i < 2; i++) await tick();
    const t = (await doc()).trades[0];
    expect(t).toMatchObject({ id: "a", state: "resting" });
    expect(t.ticket.risk).toBeLessThanOrEqual(usual);
    expect(t.ticket.risk).toBeGreaterThan(usual * 0.9);
  });
  /** Half a minute and more has gone by since a part of the first trade went out. */
  const later = async () => {
    const d = await doc();
    d.trades[0].tookAt = Date.now() - 31_000;
    await store.set("meta", "proprLive", JSON.stringify(d), iso(Date.now()));
  };
  it("does not take the owner's half off on what was on before the coach's part went", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    fake.fill(fake.entries.find((o) => o.status === "open")!);
    await tick();
    await tick();
    const size = Number(fake.positions[0].quantity);
    await put(fresh({ id: "a", status: "open", events: [{ at: iso(now() + 100_000), kind: "tp", price: 104, pct: 50, note: "" }] } as Partial<CoachTrade>));
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
    expect((await press("cut", "a")).status).toBe(409);
    await later();
    expect((await press("cut", "a")).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 4, 2);
  });
  it("takes one half off when the press is sent again after a lost answer, and tells the page what was pressed", async () => {
    await begin();
    await put(fresh({ id: "a" }));
    await tick();
    // The size he asked for is the page's at once, before the order has been sent again at it.
    expect((await press("scale", "a", { x: 2 })).status).toBe(200);
    expect((await page()).scale).toEqual({ a: 2 });
    expect((await page()).trades[0].scale).toBeUndefined();
    for (let i = 0; i < 3; i++) await tick();
    fake.fill(fake.entries.find((o) => o.status === "open")!);
    await tick();
    await tick();
    const size = Number(fake.positions[0].quantity);
    expect((await page()).positions[0].qty).toBeCloseTo(size, 6);
    const key = "press-0001-aaaa";
    expect((await press("cut", "a", { key })).status).toBe(200);
    // Its answer was lost and he presses again, before the sender got to it and after: the same half both times.
    expect((await press("cut", "a", { key })).status).toBe(200);
    expect((await doc()).trades[0].cuts).toHaveLength(1);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
    expect((await press("cut", "a", { key })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
    expect((await doc()).trades[0].cuts).toHaveLength(1);
    // What is on now is what the page counts the risk of.
    expect((await page()).positions[0].qty).toBeCloseTo(size / 2, 2);
    // A press of its own is another half, once Propr has had half a minute to list what is left.
    expect((await press("cut", "a", { key: "press-0002-bbbb" })).status).toBe(409);
    await later();
    expect((await press("cut", "a", { key: "press-0002-bbbb" })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 4, 2);
  });
  it("raises the leverage before an order, and counts with the old one when it may not", async () => {
    await begin();
    await put(fresh());
    await tick();
    expect(fake.leverage).toEqual({ ABC: 2 });
    expect((await doc()).trades[0].leverage).toBe(2);
    fake.leverage = {};
    fake.fixedLeverage = true;
    fake.orders = [];
    await put(fresh({ id: "t2", instrument: "BTC" }));
    await tick();
    expect((await doc()).trades[0]).toMatchObject({ id: "t2", leverage: 1 });
  });
  it("takes a key Propr knows, keeps it sealed, and uses it over the environment's", async () => {
    const { sql } = await import("../server/db");
    await sql`DELETE FROM server_secrets`;
    expect((await saveKey("hello")).status).toBe(400);
    expect((await saveKey("pk_live_wrong123")).body.message).toMatch(/refused the key/);
    fake.keys = ["pk_live_right123"];
    expect((await saveKey(" pk_live_right123 ")).status).toBe(200);
    const [row] = await sql<{ sealed: string }[]>`SELECT sealed FROM server_secrets`;
    expect(row.sealed).toMatch(/^v1\./);
    expect(row.sealed).not.toContain("right");
    expect((await press("test")).status).toBe(200);
    await sql`DELETE FROM server_secrets`;
  });
  it("is not a document a task may write", async () => {
    const { applyCallWrites } = await import("../server/call-sheet-api");
    await expect(applyCallWrites([{ op: "set", collection: "meta", id: "proprLive", data: { on: true } }] as never)).rejects.toThrow(/cannot be written/);
  });

  describe("the owner's hand on the account", () => {
    let desk: typeof import("../server/propr-desk");
    let n = 0;
    const nonce = () => `${Date.now()}-press${String(++n).padStart(4, "0")}`;
    beforeEach(async () => {
      desk = await import("../server/propr-desk");
    });
    /** An entry with its stop and target that no trade here follows, as one left behind. */
    const stray = (price: number, x: object = {}) => {
      const common = { base: "ABC", positionSide: "long", quantity: "2", orderGroupId: "g1", cumulativeQuantity: "0", positionId: null };
      fake.orders.push(
        { ...order(), ...common, orderId: "E", intentId: "e", type: "limit", side: "buy", price: String(price), reduceOnly: false, ...x },
        { ...order(), ...common, orderId: "S", intentId: "s", type: "stop_market", side: "sell", triggerPrice: "90", reduceOnly: true },
        { ...order(), ...common, orderId: "T", intentId: "t", type: "take_profit_limit", side: "sell", triggerPrice: "120", reduceOnly: true },
      );
    };
    const handPos = (x: object = {}) => fake.positions.push(pos({ positionId: "H", markPrice: "101", ...x }));

    it("shows every order and position, and which trade each belongs to", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      stray(99, { base: "ABC" });
      handPos({ base: "ETH" });
      const d = await desk.readDesk();
      const entries = d.orders.filter((o) => o.kind === "entry");
      expect(entries).toEqual([expect.objectContaining({ trade: "t1", price: 100 }), expect.objectContaining({ id: "E", trade: null, price: 99 })]);
      expect(d.positions).toEqual([expect.objectContaining({ id: "H", coin: "ETH", stop: null, trade: null })]);
    });

    it("cancels an order nobody follows, with the stop and target that came with it, and nothing else", async () => {
      await begin();
      stray(99);
      fake.orders.push({ ...order(), orderId: "X", intentId: "x", base: "ETH", type: "limit", price: "50" } as never);
      expect(await desk.deskCheck({ do: "cancel", order: "E" })).toEqual({ line: "Cancel ABC long 2 @ 99", button: "Cancel order" });
      expect(fake.on).toHaveLength(4);
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toBe("Cancelled.");
      expect(fake.on.map((o) => o.orderId)).toEqual(["X"]);
      await expect(desk.deskDo({ do: "cancel", order: "E" }, nonce())).rejects.toThrow(/no longer on Propr/);
    });

    it("leaves the stop on when the order filled before the cancel arrived", async () => {
      await begin();
      stray(99);
      const handle = fake.handle.bind(fake);
      fake.handle = (url, method, body) => {
        if (/orders\/E\/cancel$/.test(url)) fake.fill(fake.orders.find((o) => o.orderId === "E"));
        return handle(url, method, body);
      };
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/filled first.*with its stop/);
      expect(fake.on.map((o) => o.orderId)).toEqual(["S", "T"]);
    });

    it("never takes the only stop off a position", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      await expect(desk.deskDo({ do: "cancel", order: "s95" }, nonce())).rejects.toThrow(/only stop/);
      // One that covers a part of it is no replacement.
      fake.orders.push(stopAt(96, { positionId: "H", quantity: "1" }));
      await expect(desk.deskDo({ do: "cancel", order: "s95" }, nonce())).rejects.toThrow(/only stop/);
      expect(await desk.deskDo({ do: "cancel", order: "s96" }, nonce())).toBe("Cancelled.");
    });

    it("moves the stop of a position nobody follows: the old one goes only once the new one is on", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 102 }, nonce())).rejects.toThrow(/past the price/);
      fake.swallow = (o) => o.type === "stop_market";
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 98 }, nonce())).rejects.toThrow(/old one stays/);
      expect(fake.on.map((o) => o.orderId)).toEqual(["s95"]);
      fake.swallow = null;
      expect(await desk.deskDo({ do: "protect", position: "H", stop: 98 }, nonce())).toBe("Set.");
      expect(fake.on.map((o) => o.triggerPrice)).toEqual(["98"]);
      // Farther is his to choose, but not past what the day may lose.
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 1 }, nonce())).rejects.toThrow(/a loss limit/);
    });

    it("closes a position nobody follows when Hyperliquid's list of markets cannot be read", async () => {
      await begin();
      // A market whose details this server has not read yet (as any is just after a start), and Hyperliquid says "too many requests".
      handPos({ base: "xyz:GOLD", markPrice: "3000" });
      fake.orders.push(stopAt(2900, { positionId: "H", base: "xyz:GOLD" }));
      venueDown.markets = true;
      expect(await desk.deskDo({ do: "close", position: "H" }, nonce())).toBe("Closed.");
      expect(fake.positions[0].quantity).toBe("0");
      expect(fake.on).toEqual([]);
    });
    it("closes a position nobody follows, or a part of it, and the same press twice is one order", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      const press1 = nonce();
      expect(await desk.deskDo({ do: "close", position: "H", pct: 50 }, press1)).toBe("Taken off.");
      expect(fake.positions[0].quantity).toBe("1");
      const sent = fake.orders.length;
      await desk.deskDo({ do: "close", position: "H", pct: 50 }, press1).catch(() => null);
      expect(fake.positions[0].quantity).toBe("1");
      expect(fake.orders).toHaveLength(sent);
      expect(await desk.deskDo({ do: "close", position: "H" }, nonce())).toBe("Closed.");
      expect(fake.on).toEqual([]);
    });

    it("points at the trade's own control for what is followed", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      const e = fake.entries[0];
      expect(await desk.deskCheck({ do: "cancel", order: e.orderId })).toMatchObject({ button: "Cancel order", live: { do: "close", id: "t1" } });
      await expect(desk.deskDo({ do: "cancel", order: e.orderId }, nonce())).rejects.toThrow(/follows that trade/);
      fake.fill(e);
      await tick();
      const p = (await desk.readDesk()).positions[0];
      expect(p).toMatchObject({ trade: "t1", stop: 95 });
      expect(await desk.deskCheck({ do: "close", position: p.id })).toMatchObject({ live: { do: "close", id: "t1" } });
      expect(await desk.deskCheck({ do: "protect", position: p.id, stop: 98 })).toMatchObject({ live: { do: "edit", id: "t1", stop: 98 } });
      await expect(desk.deskCheck({ do: "protect", position: p.id, stop: 90 })).rejects.toThrow(/nearer/);
      // A coach's size: named and bounded, and sent by the page's own press.
      await store.set("meta", "sources", JSON.stringify({ sources: { "coach-a": { name: "Coach A" } } }), iso(Date.now()));
      const usual = (await doc()).size * PROPR_LIMITS.risk;
      expect(await desk.deskCheck({ do: "coach", id: "coach-a", risk: usual * 2 })).toMatchObject({ line: expect.stringContaining("Coach A"), live: { do: "coach", id: "coach-a", risk: usual * 2 } });
      await expect(desk.deskCheck({ do: "coach", id: "coach-a", risk: usual * 5 })).rejects.toThrow(/can be/);
      await expect(desk.deskCheck({ do: "coach", id: "nobody", risk: usual })).rejects.toThrow(/No coach/);
      const stop = fake.on.find((o) => o.type === "stop_market")!;
      await expect(desk.deskCheck({ do: "cancel", order: stop.orderId })).rejects.toThrow(/belongs to/);
    });

    it("opens the owner's trade within the limits, follows it, and does not send a press twice", async () => {
      await begin();
      const act = { do: "open", market: "abc", side: "long", entry: 99, stop: 95, target: 110 } as const;
      expect((await desk.deskCheck(act)).line).toMatch(/^ABC long [\d.]+ @ 99 · stop 95 · target 110 · risk \$(19\.\d\d|20\.00)$/);
      expect(fake.orders).toEqual([]);
      const one = nonce();
      expect(await desk.deskDo(act, one)).toBe("Sent.");
      expect(await desk.deskDo(act, one)).toBe("Already sent.");
      expect(fake.entries).toHaveLength(1);
      await expect(desk.deskDo(act, nonce())).rejects.toThrow(/already long ABC/);
      // Price runs far off: a coach's order would be taken back, his waits where he put it.
      mids.ABC = "130";
      await tick();
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ id: `me:${one}`, state: "resting" });
      expect(fake.on).toHaveLength(3);
      fake.fill(fake.entries[0]);
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: "open", stop: 95 });
      expect((await press("edit", `me:${one}`, { stop: 97 })).status).toBe(200);
      await tick();
      await tick();
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["97"]);
      expect((await press("close", `me:${one}`)).status).toBe(200);
      await tick();
      for (let i = 0; i < 4; i++) await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "closed by you" });
      expect(fake.on).toEqual([]);
    });

    it("pushes a skipped call through at the owner's dollars, once, and follows the coach from there", async () => {
      await begin();
      // Price has left the coach's entry: skipped.
      mids.ABC = "101.2";
      await put(fresh({ status: "open", entry: 100.5, stop: 100, target: 115 }));
      await tick();
      expect((await doc()).decisions[0]).toMatchObject({ id: "t1", ticket: null, why: "price has left the entry" });
      const act = { do: "take", id: "t1", risk: 25 } as const;
      expect((await desk.deskCheck(act)).line).toMatch(/^ABC long [\d.]+ at the market · stop 100 · target 115 · risk \$(24\.\d\d|25\.00)$/);
      expect(fake.orders).toEqual([]);
      await expect(desk.deskCheck({ ...act, risk: 5 })).rejects.toThrow(/risk can be/);
      await expect(desk.deskCheck({ ...act, id: "nope" })).rejects.toThrow(/not a coach's call/);
      const one = nonce();
      expect(await desk.deskDo(act, one)).toBe("Sent.");
      expect(await desk.deskDo(act, one)).toBe("Already sent.");
      await expect(desk.deskDo(act, nonce())).rejects.toThrow(/on already|out already/);
      expect(fake.entries).toHaveLength(1);
      await tick();
      await tick();
      const t = (await doc()).trades[0];
      expect(t).toMatchObject({ id: "t1", source: "coach-a", state: "open", stop: 100 });
      expect(t.ticket.risk).toBeLessThanOrEqual(25);
      expect((await doc()).trades).toHaveLength(1);
      // The coach is out, and so is it.
      await put(fresh({ status: "closed", entry: 100.5, stop: 100, target: 115 }));
      for (let i = 0; i < 5; i++) await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "the coach is out" });
      await expect(desk.deskDo(act, nonce())).rejects.toThrow(/traded already/);
    });

    it("pushes a call through whose condition is not met or that is held, and keeps it on", async () => {
      await begin();
      await put(fresh({ entry: 99, triggerPrice: 110, triggerDir: "above", hold: true } as never));
      await tick();
      expect((await doc()).waiting).toHaveLength(1);
      expect(await desk.deskDo({ do: "take", id: "t1", risk: 25 }, nonce())).toBe("Sent.");
      for (let i = 0; i < 4; i++) await tick();
      expect((await doc()).trades[0]).toMatchObject({ id: "t1", state: "open", stop: 95 });
      expect((await doc()).trades[0].how).toBeUndefined();
      expect(fake.positions).toHaveLength(1);
    });

    it("refuses a push where price is past the stop or target, there is no stop, or the coin is taken the other way", async () => {
      await begin();
      const take = async (x: object) => {
        await put(fresh({ hold: true, ...x } as never));
        return desk.deskDo({ do: "take", id: "t1", risk: 25 }, nonce());
      };
      await expect(take({ entry: 110, stop: 105, target: 120 })).rejects.toThrow(/past the stop/);
      await expect(take({ entry: 95, stop: 90, target: 100 })).rejects.toThrow(/past the target/);
      await expect(take({ stop: undefined })).rejects.toThrow(/no usable entry and stop/);
      await expect(take({ status: "closed" })).rejects.toThrow(/coach is out/);
      // His stop, moved past the price since, would close it at once.
      await expect(take({ status: "open", entry: 100, stop: 95, events: [{ at: iso(Date.now() - 1000), kind: "stop", price: 104 }] })).rejects.toThrow(/past the stop/);
      expect(fake.orders).toEqual([]);
      expect(await desk.deskDo({ do: "open", market: "ABC", side: "long", stop: 95 }, nonce())).toBe("Sent.");
      await tick();
      await expect(take({ side: "short", entry: 102, stop: 110, target: 80 })).rejects.toThrow(/opposes the long/);
      await press("stop");
      await expect(take({})).rejects.toThrow(/Propr is off/);
    });

    it("puts the call back as it was when a push does not fill in a minute", async () => {
      await begin();
      mids.ABC = "101.2";
      await put(fresh({ status: "open", entry: 100.5, stop: 100, target: 115 }));
      await tick();
      const why = (await doc()).decisions[0].why;
      // Nobody sells at that price.
      fake.mark = 200;
      expect(await desk.deskDo({ do: "take", id: "t1", risk: 25 }, nonce())).toBe("Sent.");
      await tick();
      expect(fake.on.length).toBeGreaterThan(0);
      await m.proprLiveTick(now() + 90_000);
      await m.proprLiveTick(now() + 110_000);
      expect((await doc()).trades).toEqual([]);
      expect((await doc()).decisions[0]).toMatchObject({ id: "t1", ticket: null, why });
      expect(fake.on).toEqual([]);
      expect((await doc() as any).spent).toEqual([{ key: expect.any(String), how: "did not fill" }]);
    });

    it("puts back what stood on a call when a push comes to nothing, and sends nothing of its own", async () => {
      await begin();
      // His order for the call rests, and the owner takes it off.
      await put(fresh({}));
      await tick();
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ id: "t1", state: "resting" });
      expect((await press("close", "t1", { was: "resting" })).status).toBe(200);
      for (let i = 0; i < 3; i++) await tick();
      const { trades, decisions } = await doc();
      expect(trades[0]).toMatchObject({ state: "done", how: "closed by you" });
      const sent = fake.orders.length;
      fake.mark = 200;
      const key = nonce();
      expect(await desk.deskDo({ do: "take", id: "t1", risk: 25 }, key)).toBe("Sent.");
      await tick();
      await m.proprLiveTick(now() + 90_000);
      await m.proprLiveTick(now() + 110_000);
      await m.proprLiveTick(now() + 130_000);
      expect((await doc()).trades).toEqual(trades);
      expect((await doc()).decisions).toEqual(decisions);
      expect(fake.on).toEqual([]);
      expect(fake.entries.length).toBe(2);
      expect(fake.orders.length).toBeGreaterThan(sent);
      // The same press once more sends nothing.
      await expect(desk.deskDo({ do: "take", id: "t1", risk: 25 }, key)).rejects.toThrow(/too old/);
      // Refused outright, the same.
      fake.mark = 101;
      fake.refuse = () => true;
      await expect(desk.deskDo({ do: "take", id: "t1", risk: 25 }, nonce())).rejects.toThrow(/refused/);
      fake.refuse = null;
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 150_000 + i * 20_000);
      expect((await doc()).trades).toEqual(trades);
      expect((await doc()).decisions).toEqual(decisions);
    });

    it.each([
      ["not triggered", { triggerPrice: 110, triggerDir: "above" }],
      ["open, and held", { status: "open", hold: true }],
      ["old and over its time", { postedAt: iso(Date.now() - 9 * 86_400_000), expiresAt: iso(Date.now() - 86_400_000) }],
    ])("leaves a pushed order out for its minute although the call is %s", async (_, x) => {
      await begin();
      fake.mark = 200;
      await put(fresh(x as never));
      expect(await desk.deskDo({ do: "take", id: "t1", risk: 25 }, nonce())).toBe("Sent.");
      for (let i = 0; i < 3; i++) await tick();
      const t = (await doc()).trades[0];
      expect(t).toMatchObject({ state: "resting" });
      expect(t.how).toBeUndefined();
      expect(fake.on.some((o) => o.type === "limit")).toBe(true);
    });

    it("goes in at the market with its stop, and refuses what the rules refuse", async () => {
      await begin();
      const at = (x: object) => desk.deskCheck({ do: "open", market: "ABC", side: "long", stop: 95, ...x } as never);
      expect((await at({ risk: 10 })).line).toMatch(/at the market · stop 95 · risk \$(9\.\d\d|10\.00)$/);
      await expect(at({ risk: 500 })).rejects.toThrow(/risk can be/);
      await expect(at({ stop: 105 })).rejects.toThrow(/wrong side/);
      await expect(at({ entry: 103 })).rejects.toThrow(/already past/);
      await expect(at({ market: "NOPE" })).rejects.toThrow(/does not list/);
      expect(fake.leverage.ABC).toBeUndefined();
      expect(await desk.deskDo({ do: "open", market: "ABC", side: "long", stop: 95 }, nonce())).toBe("Sent.");
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ source: "you", state: "open" });
      await press("stop");
      await expect(desk.deskDo({ do: "open", market: "ETH", side: "long", stop: 95 }, nonce())).rejects.toThrow(/Propr is off/);
    });

    it("keeps an order whose answer was lost, and one the switch-off takes back is not sent again", async () => {
      await begin();
      fake.loseNext = true;
      expect(await desk.deskDo({ do: "open", market: "ABC", side: "long", entry: 99, stop: 95 }, nonce())).toBe("Sent.");
      await tick();
      expect(fake.entries).toHaveLength(1);
      await press("stop");
      await tick();
      await tick();
      expect(fake.on).toEqual([]);
      expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "switched off" });
      await press("start");
      await tick();
      expect(fake.on).toEqual([]);
    });

    it("puts the stop back when Propr took it off with an order that had partly filled", async () => {
      await begin();
      stray(99);
      const handle = fake.handle.bind(fake);
      fake.handle = (url, method, body) => {
        const out = handle(url, method, body);
        if (/orders\/E\/cancel$/.test(url)) {
          fake.orders.find((o) => o.orderId === "E").cumulativeQuantity = "1";
          for (const o of fake.orders) if (o.orderId !== "E") o.status = "cancelled";
          handPos({ quantity: "1" });
        }
        return out;
      };
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/stop put back at 90/);
      expect(fake.on).toEqual([expect.objectContaining({ type: "stop_market", triggerPrice: "90", quantity: "1" })]);
    });
    it("believes the position, not the list, when a filled order is no longer listed", async () => {
      await begin();
      stray(99);
      const handle = fake.handle.bind(fake);
      fake.handle = (url, method, body) => {
        if (/orders\/E\/cancel$/.test(url)) {
          fake.fill(fake.orders.find((o) => o.orderId === "E"));
          fake.orders = fake.orders.filter((o) => o.orderId !== "E");
          return { status: 400, json: { code: 13053, message: "already done" } };
        }
        return handle(url, method, body);
      };
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/with its stop/);
      expect(fake.on.map((o) => o.orderId)).toEqual(["S", "T"]);
    });
    it("keeps the stop of an order that still waits", async () => {
      await begin();
      stray(99);
      await expect(desk.deskDo({ do: "cancel", order: "S" }, nonce())).rejects.toThrow(/still waits \(ABC long 2 @ 99\)/);
      expect(await desk.deskDo({ do: "cancel", order: "T" }, nonce())).toBe("Cancelled.");
    });
    it("knows a short's stop when Propr leaves the position side out", async () => {
      await begin();
      handPos({ positionSide: "short" });
      fake.orders.push(stopAt(110, { side: "buy", positionSide: "" }));
      expect((await desk.readDesk()).positions[0]).toMatchObject({ side: "short", stop: 110 });
      await expect(desk.deskDo({ do: "cancel", order: "s110" }, nonce())).rejects.toThrow(/only stop/);
    });
    it("gives another act under the same press an order of its own", async () => {
      await begin();
      handPos();
      const one = nonce();
      await desk.deskDo({ do: "close", position: "H", pct: 50 }, one);
      expect(await desk.deskDo({ do: "close", position: "H" }, one)).toBe("Closed.");
    });
    it("does not sell a trade for the cancel of an order that has filled since, nor take a part off twice for one press", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "close" });
      fake.fill(fake.entries[0]);
      await tick();
      expect((await press("close", "t1", card.live)).body.message).toMatch(/filled since/);
      expect((await doc()).trades[0].quit).toBeUndefined();
      const cut = { pct: 50, nonce: nonce() };
      expect((await press("cut", "t1", cut)).status).toBe(200);
      await tick();
      await tick();
      const left = fake.positions[0].quantity;
      expect((await press("cut", "t1", cut)).status).toBe(200);
      await tick();
      await tick();
      expect(fake.positions[0].quantity).toBe(left);
    });
    it("counts what is on by hand, and opens nothing beside a position without a stop", async () => {
      await begin();
      const act = { do: "open", market: "ABC", side: "long", stop: 95 } as const;
      handPos({ base: "ETH" });
      await expect(desk.deskCheck(act)).rejects.toThrow(/ETH long on the account has no stop/);
      fake.orders.push(stopAt(45, { base: "ETH" }));
      lostBefore(200);
      await expect(desk.deskCheck(act)).rejects.toThrow(/could pass the loss limit/);
    });
    it("sends nothing of his own that could take the day past its limit", async () => {
      await begin();
      const lost = (usd: number) => (fake.fills = [{ tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: String(-usd), fee: "0", executedAt: iso(now()) }] as never);
      const act = { do: "open", market: "ABC", side: "long", stop: 95, risk: 40 } as const;
      lost(69);
      await expect(desk.deskCheck(act)).resolves.toBeTruthy();
      lost(71);
      await expect(desk.deskCheck(act)).rejects.toThrow(/pass the loss limit/);
    });
    it("takes a trade at the market back when it did not fill, and one worked out at another price is asked anew", async () => {
      await begin();
      fake.mark = 200;
      const act = { do: "open", market: "ABC", side: "short", stop: 106 } as const;
      await expect(desk.deskDo(act, nonce(), 90)).rejects.toThrow(/moved since/);
      const { at } = await desk.deskCheck(act);
      // Sent as a sell that nobody takes.
      const handle = fake.handle.bind(fake);
      vi.spyOn(fake, "fill").mockImplementation(() => undefined);
      fake.handle = handle;
      expect(await desk.deskDo(act, nonce(), at)).toBe("Sent.");
      await tick();
      expect(fake.on.length).toBeGreaterThan(0);
      await m.proprLiveTick(now() + 90_000);
      await m.proprLiveTick(now() + 110_000);
      expect(fake.on).toEqual([]);
      expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "did not fill" });
    });

    /** Half of an order nobody follows is on, the other half waits on the same stop. */
    const half = () => {
      stray(99, { cumulativeQuantity: "1", status: "partially_filled" });
      handPos({ quantity: "1" });
      for (const o of fake.orders) o.positionId = "H";
      const handle = fake.handle.bind(fake);
      // The stand-in cancels only what is "open".
      fake.handle = (url, method, body) => {
        if (/orders\/E\/cancel$/.test(url)) fake.orders.find((o) => o.orderId === "E").status = "open";
        return handle(url, method, body);
      };
    };
    it("does not swap away the stop an order still waits on, and closes the position with that order", async () => {
      await begin();
      half();
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 95 }, nonce())).rejects.toThrow(/still waits on that stop/);
      expect(fake.on.map((o) => o.orderId)).toEqual(["S", "T"]);
      expect(await desk.deskDo({ do: "close", position: "H" }, nonce())).toBe("Closed.");
      expect(fake.orders.filter((o) => !["filled", "cancelled"].includes(o.status))).toEqual([]);
    });
    it("tells a stop order that gets in from the position's own stop", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }), { ...stopAt(110, { side: "buy" }), reduceOnly: false } as never);
      expect((await desk.readDesk()).positions[0].stop).toBe(95);
      await expect(desk.deskDo({ do: "cancel", order: "s95" }, nonce())).rejects.toThrow(/stop of an order|only stop/);
    });
    it("looks on when a read fails after a cancel, until the stop is back", async () => {
      await begin();
      stray(99);
      const handle = fake.handle.bind(fake);
      let bad = 0;
      fake.handle = (url, method, body) => {
        const out = handle(url, method, body);
        if (/orders\/E\/cancel$/.test(url)) {
          fake.orders.find((o) => o.orderId === "E").cumulativeQuantity = "1";
          for (const o of fake.orders) if (o.orderId !== "E") o.status = "cancelled";
          handPos({ quantity: "1" });
          bad = 6;
        }
        return out;
      };
      fake.fail = (method) => (method === "GET" && bad-- > 0 ? 500 : null);
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/stop put back at 90/);
    });
    it("keeps a trade that filled before its cancel was carried out", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "close" });
      // Pressed, and filled before the next pass.
      expect((await press("close", "t1", card.live)).status).toBe(200);
      fake.fill(fake.entries[0]);
      await tick();
      await tick();
      await tick();
      expect((await doc()).trades[0]).toMatchObject({ state: "open" });
      expect((await doc()).trades[0].quit).toBeUndefined();
      expect(fake.on.map((o) => o.type).sort()).toEqual(["stop_market", "take_profit_limit"]);
      // Asked for as a close, it is one.
      expect((await desk.deskCheck({ do: "trade", id: "t1", act: "close" })).button).toBe("Close");
      expect((await press("close", "t1", { was: "open" })).status).toBe(200);
      await tick();
      expect(fake.positions[0].quantity).toBe("0");
    });
    it("still cancels one that did not fill, and says Close for a fill the record has not seen", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      const c = await desk.deskCheck({ do: "trade", id: "t1", act: "close" });
      fake.fill(fake.entries[0]);
      expect((await desk.deskCheck({ do: "trade", id: "t1", act: "close" })).button).toBe("Close");
      fake.positions = [];
      Object.assign(fake.entries[0], { status: "open", cumulativeQuantity: "0" });
      await press("close", "t1", c.live);
      await tick();
      await tick();
      expect(fake.on).toEqual([]);
      expect((await doc()).trades[0]).toMatchObject({ state: "done", how: "closed by you" });
    });
    it("moves a stop and target back to the ones the trade began with", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await press("edit", "t1", { stop: 97, target: 120 });
      await tick();
      await tick();
      const c = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", stop: null, target: null });
      expect(c.line).toBe("ABC long: stop back to 95, target back to 115");
      expect((await press("edit", "t1", c.live)).status).toBe(200);
      for (let i = 0; i < 3; i++) await m.proprLiveTick(now() + 200_000 * (i + 1));
      expect(fake.on.map((o) => o.triggerPrice).sort()).toEqual(["115", "95"]);
    });
    it("does not call a refused close undone, and opens nothing beside a waiting order without a stop", async () => {
      await begin();
      handPos();
      fake.refuse = (o) => o.type === "market";
      const err = await desk.deskDo({ do: "close", position: "H", pct: 50 }, nonce()).catch((e) => e);
      expect(err.message).toMatch(/refused it.*Look at the account/);
      expect(err).not.toBeInstanceOf(desk.DeskNo);
      fake.positions = [];
      fake.orders = [{ ...order(), orderId: "Z", intentId: "z", base: "ETH", price: "90" } as never];
      await expect(desk.deskCheck({ do: "open", market: "ABC", side: "long", stop: 95 })).rejects.toThrow(/waiting ETH long 2 @ 90 .* no stop/);
    });

    it("goes back to the coach's stop as it stands, and follows him from there", async () => {
      await begin();
      const c = fresh({ entry: 100 });
      await put(c);
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      const first = { at: iso(now() + 3000), kind: "stop", price: 98 };
      const moved = (...more: object[]) => put({ ...c, status: "open", events: [first, ...more] as never });
      const later = (k: number) => m.proprLiveTick(now() + 200_000 * k);
      await press("edit", "t1", { stop: 99 });
      await later(1);
      await moved();
      // The coach's time is a moment ahead here: his stop counts once it has come.
      await new Promise((r) => setTimeout(r, 3100));
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", stop: null });
      expect(card.line).toBe("ABC long: stop back to 98");
      expect((await press("edit", "t1", card.live)).status).toBe(200);
      await later(2);
      await later(3);
      const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
      expect(stops()).toEqual(["98"]);
      await moved({ at: iso(now() + 100), kind: "stop", price: 100 });
      await later(4);
      await later(5);
      expect(stops()).toEqual(["100"]);
    });
    it("sends nothing more of a zone he cancelled as its first order filled, and takes back what rests", async () => {
      await begin();
      const zone = { ...fresh({ id: "z1", source: "haven-loma", entry: 99, stop: 95, target: 115, postedAt: iso(Math.max(now(), Date.UTC(2026, 11, 25, 1)) - 60_000) }), entryZone: [98, 100] } as CoachTrade;
      await put(zone);
      await tick();
      const t = (await doc()).trades[0];
      expect(t.ticket.rungs?.length).toBeGreaterThan(0);
      const sent = fake.entries.length;
      expect((await press("close", "z1", { was: "resting" })).status).toBe(200);
      fake.fill(fake.entries[0]);
      for (let i = 0; i < 4; i++) await tick();
      expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
      expect(fake.entries.length).toBe(sent);
      expect(fake.on.some((o) => o.type === "stop_market")).toBe(true);
      expect((await doc()).trades[0]).toMatchObject({ state: "open", noMore: true });
    });
    it("does not send again the parts of a cancelled zone that got no answer, and takes back one that shows late", async () => {
      await begin();
      await put({ ...fresh({ id: "z1", source: "haven-loma", entry: 99, stop: 95, target: 115, postedAt: iso(Math.max(now(), Date.UTC(2026, 11, 25, 1)) - 60_000) }), entryZone: [98, 100] } as CoachTrade);
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/orders") && fake.entries.length ? "cut" : null);
      await tick();
      await tick();
      expect((await doc()).trades[0].sends.length).toBeGreaterThan(1);
      expect(fake.entries).toHaveLength(1);
      fake.fail = null;
      expect((await press("close", "z1", { was: "resting" })).status).toBe(200);
      await tick();
      expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
      expect(fake.entries).toHaveLength(1);
      expect((await doc()).trades[0].state).toBe("resting");
      // Passes woken in between count nothing: what may still show is not given up sooner by the clock.
      const looked = (await doc()).trades[0].sends.map((s) => s.sent);
      for (let i = 0; i < 6; i++) await m.proprLiveTick(now() + 2000, true);
      expect((await doc()).trades[0].sends.map((s) => s.sent)).toEqual(looked);
      expect(fake.entries).toHaveLength(1);
      const late = (await doc()).trades[0].sends[0].orders[0];
      fake.orders.push({ ...order({ orderId: "late", intentId: late.intentId, quantity: late.quantity }), orderGroupId: null });
      for (let i = 0; i < 5; i++) await tick();
      expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
      expect(fake.entries.map((o) => o.orderId)).toHaveLength(2);
      expect((await doc()).trades[0].state).toBe("done");
    });
    it("does not send the parts of a zone again once it is being taken back, though the reason lasted one pass", async () => {
      await begin();
      await put({ ...fresh({ id: "z1", source: "haven-loma", entry: 99, stop: 95, target: 115, postedAt: iso(Math.max(now(), Date.UTC(2026, 11, 25, 1)) - 60_000) }), entryZone: [98, 100] } as CoachTrade);
      fake.fail = (method, path) => (method === "POST" && path.endsWith("/orders") && fake.entries.length ? "cut" : null);
      await tick();
      await tick();
      const loss = { tradeId: "L", positionId: "x", base: "ZZZ", realizedPnl: "-110", fee: "0", executedAt: iso(now()) };
      fake.fills.push(loss);
      await tick();
      expect(fake.on.filter((o) => !o.reduceOnly)).toEqual([]);
      fake.fills = fake.fills.filter((f) => f !== loss);
      fake.fail = null;
      const before = fake.posts;
      await tick();
      expect(fake.posts).toBe(before);
      expect(fake.entries).toHaveLength(1);
    });
    it("keeps the stop of an entry that is itself a stop order", async () => {
      await begin();
      stray(99, { type: "stop_limit", triggerPrice: "105" });
      fake.orders = fake.orders.filter((o) => o.orderId !== "T");
      fake.orders.find((o) => o.orderId === "S")!.orderGroupId = null;
      await expect(desk.deskCheck({ do: "cancel", order: "S" })).rejects.toThrow(/still waits/);
    });
    it("goes back to the wider stop of a coach who is out on a candle's close, never to a touch of his price", async () => {
      await begin();
      const c = fresh({ id: "cs", source: "haven-loma", entry: 98, entryZone: [96, 100], stop: 92, target: 115, invalidation: "H4 close below 92" } as never);
      await put(c);
      for (let i = 0; i < 3; i++) await tick();
      fake.fill(fake.entries[0]);
      for (let i = 0; i < 3; i++) await tick();
      expect((await press("edit", "cs", { stop: 95 })).status).toBe(200);
      for (let i = 0; i < 3; i++) await tick();
      const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
      expect(stops()).toEqual(["95"]);
      const card = await desk.deskCheck({ do: "trade", id: "cs", act: "edit", stop: null });
      expect(card.line).toMatch(/stop back to 87\.2/);
      expect((await press("edit", "cs", card.live)).status).toBe(200);
      const t = (await doc()).trades[0];
      expect(t).toMatchObject({ stop: 87.2, soft: { price: 92, hard: 87.2 } });
      // The same for one on since before the wider stop was kept with the trade, his own stop on it.
      expect(await m.stopWithout({ ...t, soft: undefined, stop: 95, mine: { stop: 95 } })).toBe(87.2);
      // Also when the call cannot be read.
      expect(await m.stopWithout({ ...t, id: "gone" })).toBe(87.2);
      for (let i = 0; i < 4; i++) await tick();
      expect(stops()).toEqual(["87.2"]);
    });
    it("opens nothing while the server it replaces may still run, nor over a record another server wrote since", async () => {
      await begin();
      const act = { do: "open", market: "ABC", side: "long", entry: 99, stop: 95 } as const;
      m.setBegan(now());
      await expect(desk.deskCheck(act)).rejects.toThrow(/just been updated/);
      await expect(desk.deskDo(act, nonce())).rejects.toThrow(/just been updated/);
      m.setBegan(0);
      expect(fake.entries).toEqual([]);
      const { sql } = await import("../server/db");
      const off = JSON.stringify({ ...(await doc()), on: false });
      await sql`UPDATE call_sheet_docs SET body = ${off}, version = version + 1 WHERE collection = 'meta' AND id = 'proprLive'`;
      await expect(desk.deskDo(act, nonce())).rejects.toThrow(/Propr is off/);
      expect(fake.entries).toEqual([]);
    });
    /** Propr's list still shows an order as open after it took the cancel. */
    const lateList = () => {
      const real = fake.handle.bind(fake);
      const open = new Set<string>();
      fake.handle = (url, method, body) => {
        const c = url.match(/orders\/([^/]+)\/cancel$/);
        const out = real(url, method, body);
        if (c && out.status < 300) open.add(decodeURIComponent(c[1]));
        if (method !== "GET" || !/\/orders\?/.test(url)) return out;
        const { data } = out.json as { data: PxOrder[] };
        return { ...out, json: { data: data.map((o) => (open.has(o.orderId) ? { ...o, status: "open" } : o)) } };
      };
    };
    for (const back of [null, 95])
      it(`never clears the real stop for one it has just cancelled, when the stop goes back to ${back ?? "the coach's"}`, async () => {
        await begin();
        await put(fresh({ entry: 100 }));
        await tick();
        fake.fill(fake.entries[0]);
        await tick();
        lateList();
        const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
        await press("edit", "t1", { stop: 97 });
        await m.proprLiveTick(now() + 2200, true);
        await m.proprLiveTick(now() + 22_000);
        expect(stops()).toEqual(["97"]);
        expect((await press("edit", "t1", { stop: back })).status).toBe(200);
        await m.proprLiveTick(now() + 22_800, true);
        expect(stops().length).toBeGreaterThan(0);
        for (let i = 0; i < 12; i++) {
          await m.proprLiveTick(now() + 42_000 + i * 20_000);
          expect(stops().length).toBeGreaterThan(0);
        }
        expect(stops()).toEqual(["95"]);
      });
    it("nor when the cancel was carried out and its answer lost", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      lateList();
      const real = fake.handle.bind(fake);
      let once = true;
      fake.handle = (url, method, body) => {
        const out = real(url, method, body);
        return once && /cancel$/.test(url) ? ((once = false), { status: 502, json: {} }) : out;
      };
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 97 }, nonce())).rejects.toThrow();
      await desk.deskDo({ do: "protect", position: "H", stop: 95 }, nonce());
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["95"]);
    });
    for (const [was, coach] of [[95, 96], [97, 95]])
      it(`ends on the coach's ${coach} when the owner's own was refused on its way over ${was} and then taken back`, async () => {
        await begin();
        await put(fresh({ entry: 100 }));
        await tick();
        fake.fill(fake.entries[0]);
        await tick();
        const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
        let at = 2200;
        if (coach === 96) await put(fresh({ entry: 100, status: "open", events: [{ at: iso(now() + 1), kind: "stop", price: 96 }] as never }));
        else {
          await press("edit", "t1", { stop: 97 });
          await m.proprLiveTick(now() + at, true);
          await m.proprLiveTick(now() + 22_000);
          at = 222_000;
        }
        fake.refuse = (o) => o.type === "stop_market" && Number(o.triggerPrice) === 98;
        await press("edit", "t1", { stop: 98 });
        await m.proprLiveTick(now() + at, true);
        expect((await doc()).trades[0].sends[0]).toMatchObject({ was });
        expect((await press("edit", "t1", { stop: null })).status).toBe(200);
        expect((await doc()).trades[0].sends[0].was).toBe(coach === 96 ? was : undefined);
        for (let i = 1; i < 14; i++) {
          await m.proprLiveTick(now() + at + i * 20_000);
          expect(stops().length).toBeGreaterThan(0);
        }
        expect(stops()).toEqual([String(coach)]);
      });
    /** Propr says yes to a cancel, and the order fills or stays all the same. */
    const cancelsFor = (then: (o: any) => void) => {
      const real = fake.handle.bind(fake);
      fake.handle = (url, method, body) => {
        const c = url.match(/orders\/([^/]+)\/cancel$/);
        const o = c && fake.orders.find((x) => x.orderId === decodeURIComponent(c[1]));
        if (!o || o.status !== "open") return real(url, method, body);
        then(o);
        return { status: 201, json: o };
      };
    };
    it("does not call an order cancelled on Propr's yes alone", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }), order({ orderId: "tp", intentId: "tp", type: "take_profit_limit", side: "sell", triggerPrice: "120" }));
      cancelsFor(() => {});
      await expect(desk.deskDo({ do: "cancel", order: "tp" }, nonce())).rejects.toThrow(/does not say what became/);
      // By now the list is believed again, and the order can be cancelled again.
      const real = Date.now;
      const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + 18_000);
      fake.handle = FakePropr.prototype.handle.bind(fake);
      cancelsFor((o) => void ((o.status = "filled"), (o.cumulativeQuantity = o.quantity)));
      expect(await desk.deskDo({ do: "cancel", order: "tp" }, nonce())).toBe("It had filled first.");
      spy.mockRestore();
    });
    it("does not pass the live test with an order left that Propr said it had cancelled", async () => {
      cancelsFor(() => {});
      await press("test");
      expect((await doc()).test).toMatchObject({ state: "failed" });
    });
    it("keeps the stop of a stop entry that fills after Propr took its cancel, also when Propr does not say that it opens", async () => {
      await begin();
      stray(105, { type: "stop_limit", triggerPrice: "105", reduceOnly: undefined });
      cancelsFor((o) => {
        if (o.orderId !== "E") return void (o.status = "cancelled");
        // Filled two looks later.
        const real = fake.handle.bind(fake);
        let looks = 0;
        fake.handle = (url, method, body) => {
          if (method === "GET" && /\/orders\?.*offset=0/.test(url) && ++looks === 3) {
            Object.assign(o, { status: "filled", cumulativeQuantity: "2" });
            handPos();
          }
          return real(url, method, body);
        };
      });
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/with its stop/);
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["90"]);
    });
    it("nor on a position it does not follow", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      lateList();
      const stops = () => fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice);
      expect(await desk.deskDo({ do: "protect", position: "H", stop: 97 }, nonce())).toBe("Set.");
      expect(await desk.deskDo({ do: "protect", position: "H", stop: 95 }, nonce())).toBe("Set.");
      expect(stops()).toEqual(["95"]);
    });
    it("lets half a minute pass between two parts by its own clock, whenever the first was pressed", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      // Pressed four minutes ago, its answer lost and the press sent again now.
      const old = `${now() - 240_000}-abcdef1234`;
      expect((await press("cut", "t1", { pct: 50, nonce: old })).status).toBe(200);
      await tick();
      await tick();
      expect((await doc()).trades[0].took).toHaveLength(1);
      expect((await press("cut", "t1", { pct: 50, nonce: nonce() })).body.message).toMatch(/being taken off already/);
      expect((await press("cut", "t1", { pct: 50, nonce: old })).status).toBe(200);
      expect((await doc()).trades[0].cuts).toHaveLength(1);
    });
    it("does not send his own trade twice when a pass comes a moment after it and its answer was lost", async () => {
      await begin();
      fake.loseNext = true;
      await desk.deskDo({ do: "open", market: "ABC", side: "long", entry: 99, stop: 95 }, nonce()).catch(() => {});
      const posts = fake.posts;
      fake.orders = [];
      await m.proprLiveTick(now());
      expect(fake.posts).toBe(posts);
      expect((await doc()).trades[0]).toMatchObject({ state: "resting", source: "you" });
      await m.proprLiveTick(now() + 25_000);
      expect(fake.entries).toHaveLength(1);
    });
    const targets = () => fake.on.filter((o) => o.type === "take_profit_limit").map((o) => o.triggerPrice);
    it("takes his target off the book where the coach has none, also while Propr lists it late, and puts on a new one", async () => {
      await begin();
      await put(fresh({ entry: 100, target: undefined }));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await expect(desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null })).rejects.toThrow(/no target of your own/);
      await press("edit", "t1", { target: 120 });
      await tick();
      await tick();
      expect(targets()).toEqual(["120"]);
      lateList();
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null });
      expect(card.line).toBe("ABC long: no target");
      expect((await press("edit", "t1", card.live)).status).toBe(200);
      for (let i = 0; i < 3; i++) await tick();
      expect(targets()).toEqual([]);
      expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["95"]);
      await press("edit", "t1", { target: 125 });
      for (let i = 0; i < 3; i++) await tick();
      expect(targets()).toEqual(["125"]);
      expect((await doc()).trades[0].noTarget).toBeUndefined();
    });
    for (const resting of [false, true])
      it(`goes back to the coach's target when it was sent with the owner's, taken away ${resting ? "before" : "after"} it filled`, async () => {
        await begin();
        await put(fresh({ entry: 100, target: 115, own: { target: 130, at: { target: iso(now()) } } } as never));
        await tick();
        expect((await doc()).trades[0]).toMatchObject({ ticket: { target: 130 }, mine: { target: 130 } });
        const fill = async () => {
          fake.fill(fake.entries[0]);
          await tick();
        };
        if (!resting) await fill();
        const card = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null });
        expect(card.line).toBe("ABC long: target back to 115");
        expect((await press("edit", "t1", card.live)).status).toBe(200);
        if (resting) await fill();
        for (let i = 0; i < 4; i++) await tick();
        expect(targets()).toEqual(["115"]);
      });
    it("stays without the target he took away when the order is sent again, until he gives a new one on the call", async () => {
      await begin();
      const c = fresh({ entry: 100, target: 115, own: { target: 130, at: { target: iso(now()) } } } as never);
      await put(c);
      await tick();
      expect((await press("edit", "t1", { target: null })).status).toBe(200);
      expect((await press("scale", "t1", { x: 0.5 })).status).toBe(200);
      for (let i = 0; i < 4; i++) await tick();
      const t = (await doc()).trades[0];
      expect(t).toMatchObject({ state: "resting", scale: 0.5, ticket: { target: 115 } });
      expect(t.mine?.target).toBeUndefined();
      expect(targets()).toEqual(["115"]);
      await put({ ...c, own: { target: 125, at: { target: iso(now() + 1000) } } } as never);
      expect((await press("scale", "t1", { x: 1 })).status).toBe(200);
      for (let i = 0; i < 4; i++) await tick();
      expect(targets()).toEqual(["125"]);
    });
    it("keeps the target he gave on the call when he takes it away and puts it back", async () => {
      await begin();
      await put(fresh({ entry: 100, target: 115, own: { target: 130, at: { target: iso(now()) } } } as never));
      await tick();
      await press("edit", "t1", { target: null });
      await press("edit", "t1", { target: 130 });
      expect((await press("scale", "t1", { x: 0.5 })).status).toBe(200);
      for (let i = 0; i < 4; i++) await tick();
      expect(targets()).toEqual(["130"]);
    });
    it("keeps his target through an order sent again where the card went back to his own", async () => {
      await begin();
      const at = iso(now());
      await put(fresh({ entry: 100, stop: undefined, target: undefined, own: { stop: 95, target: 130, at: { stop: at, target: at } } } as never));
      await tick();
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null });
      expect(card.line).toBe("ABC long: target back to 130");
      expect((await press("edit", "t1", card.live)).status).toBe(200);
      expect((await press("scale", "t1", { x: 0.5 })).status).toBe(200);
      for (let i = 0; i < 4; i++) await tick();
      expect(targets()).toEqual(["130"]);
    });
    for (const part of ["2", "1"])
      it(`leaves the stop of an order that fills (${part} of 2) while his own stop is being moved`, async () => {
        await begin();
        handPos();
        fake.orders.push(stopAt(95, { positionId: "H" }));
        stray(99);
        const real = fake.handle.bind(fake);
        fake.handle = (url, method, body) => {
          const out = real(url, method, body);
          if (method === "POST" && url.endsWith("/orders")) {
            Object.assign(fake.orders.find((o) => o.orderId === "E")!, { cumulativeQuantity: part, status: part === "2" ? "filled" : "open" });
            fake.positions[0].quantity = String(2 + Number(part));
          }
          return out;
        };
        expect(await desk.deskDo({ do: "protect", position: "H", stop: 97 }, nonce())).toBe("Set.");
        expect(fake.on.filter((o) => o.type === "stop_market").map((o) => o.triggerPrice).sort()).toEqual(["90", "97"]);
      });
    it("closes his own trade and gives a coach's its stop back while Hyperliquid cannot be read", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await press("edit", "t1", { stop: 97 });
      await tick();
      expect(await desk.deskDo({ do: "open", market: "ETH", side: "long", entry: 99, stop: 95 }, nonce())).toBe("Sent.");
      expect((await doc()).trades.map((t) => t.sz)).toEqual([3, 3]);
      await (await import("../server/db")).sql.end({ timeout: 2 });
      vi.resetModules();
      const again = await import("../server/propr-live");
      again.setBegan(0);
      Object.assign(venueDown, { markets: true, mids: true });
      const [mine, his] = (await again.readLive())!.trades;
      expect(await again.stopWithout(his)).toBe(95);
      expect(await again.targetWithout(his)).toBe(115);
      expect(mine.id).toMatch(/^me:/);
      await again.proprLiveTick(now() + 2000).catch(() => undefined);
      expect(fake.entries.filter((o) => o.base === "ETH" && o.status === "open")).toHaveLength(1);
      expect(fake.on.filter((o) => o.base === "ABC" && o.type === "stop_market").map((o) => o.triggerPrice)).toEqual(["97"]);
    });
    it("goes back only to what the card said", async () => {
      await begin();
      const c = fresh({ entry: 100, target: 115 });
      await put(c);
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await press("edit", "t1", { target: 130 });
      const card = await desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null });
      await put({ ...c, target: 110 });
      expect((await press("edit", "t1", card.live)).body.message).toMatch(/changed it since/);
      expect((await doc()).trades[0].mine).toEqual({ target: 130 });
    });
    it("says there is no target when a new one is refused after his was taken away", async () => {
      await begin();
      await put(fresh({ entry: 100, target: undefined, own: { target: 130, at: { target: iso(now()) } } } as never));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await press("edit", "t1", { target: null });
      for (let i = 0; i < 3; i++) await tick();
      expect(targets()).toEqual([]);
      fake.refuse = (o) => o.type === "take_profit_limit";
      await press("edit", "t1", { target: 125 });
      for (let i = 0; i < 10; i++) await m.proprLiveTick(now() + 200_000 * (i + 1));
      const t = (await doc()).trades[0];
      expect(t.mine?.target).toBeUndefined();
      expect(t.noTarget).toBe("none");
      // One he then puts on in Propr's own app is left alone.
      fake.orders.push(order({ orderId: "app", intentId: "app", type: "take_profit_limit", side: "sell", triggerPrice: "124" }));
      await m.proprLiveTick(now() + 200_000 * 12);
      expect(targets()).toEqual(["124"]);
    });
    it("leaves no spare stop behind on a position it does not follow when a cancel was not carried out", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      let once = true;
      fake.fail = (_method, path) => (once && path.endsWith("/cancel") ? ((once = false), 502) : null);
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 97 }, nonce())).rejects.toThrow();
      expect(await desk.deskDo({ do: "protect", position: "H", stop: 97 }, nonce())).toBe("Set.");
      expect(fake.on.map((o) => o.triggerPrice)).toEqual(["97"]);
    });
    it("does not go back to a target the price is already past", async () => {
      await begin();
      await put(fresh({ entry: 100 }));
      await tick();
      fake.fill(fake.entries[0]);
      await tick();
      await tick();
      expect((await press("edit", "t1", { target: 130 })).status).toBe(200);
      for (let i = 0; i < 3; i++) await tick();
      for (const p of fake.positions) p.markPrice = "120";
      await tick();
      await expect(desk.deskCheck({ do: "trade", id: "t1", act: "edit", target: null })).rejects.toThrow(/past the price/);
      expect((await press("edit", "t1", { target: null })).body.message).toMatch(/past the price/);
      for (let i = 0; i < 2; i++) await tick();
      expect(fake.on.filter((o) => /take/.test(o.type)).map((o) => o.triggerPrice)).toEqual(["130"]);
    });
    it("keeps a stop that names no group while an entry with only a target waits", async () => {
      await begin();
      stray(99);
      const s = fake.orders.find((o) => o.orderId === "S")!;
      s.orderGroupId = null;
      await expect(desk.deskCheck({ do: "cancel", order: "S" })).rejects.toThrow();
    });
    it("looks after an order whose cancel got no answer, and does not believe a stop that is about to go", async () => {
      await begin();
      stray(99);
      const handle = fake.handle.bind(fake);
      let reads = -1;
      fake.handle = (url, method, body) => {
        const out = handle(url, method, body);
        if (/orders\/E\/cancel$/.test(url)) {
          fake.orders.find((o) => o.orderId === "E").cumulativeQuantity = "1";
          handPos({ quantity: "1" });
          reads = 0;
          return { status: 504, json: {} };
        }
        // Its stop is still listed for a look or two.
        if (reads >= 0 && method === "GET" && /\/orders\?.*offset=0/.test(url) && ++reads === 2) for (const o of fake.orders) if (o.orderId === "S" || o.orderId === "T") o.status = "cancelled";
        return out;
      };
      expect(await desk.deskDo({ do: "cancel", order: "E" }, nonce())).toMatch(/stop put back at 90/);
      expect(fake.on).toEqual([expect.objectContaining({ type: "stop_market", triggerPrice: "90" })]);
    });
    it("leaves another order on the coin alone when a position is closed, and names the one that goes with it", async () => {
      await begin();
      handPos();
      fake.orders.push(stopAt(95, { positionId: "H" }));
      stray(97);
      expect((await desk.deskCheck({ do: "close", position: "H" })).line).toBe("Close ABC long 2 at the market");
      expect(await desk.deskDo({ do: "protect", position: "H", stop: 96 }, nonce())).toBe("Set.");
      expect(await desk.deskDo({ do: "close", position: "H" }, nonce())).toBe("Closed.");
      expect(fake.on.map((o) => o.orderId)).toEqual(["E", "S", "T"]);
      fake.orders = [];
      half();
      expect((await desk.deskCheck({ do: "close", position: "H" })).line).toBe("Close ABC long 1 at the market and cancel ABC long 1 @ 99");
    });

    it("takes no press whose time is far from now", async () => {
      await begin();
      await expect(desk.deskDo({ do: "open", market: "ABC", side: "long", stop: 95 }, `${Date.now() - 3600_000}-abcdefgh`)).rejects.toThrow(/too old/);
    });
  });
});
