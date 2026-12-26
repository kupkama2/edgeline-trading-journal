import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachTrade } from "../shared/call-sheet-view";
import { LIVE_POLL_MS, LIVE_SOON_FOR_MS, LIVE_SOON_MS, cutSeen, cutWaits, dayHolds, fillCost, fillTally, liveCurve, livePending, livePollMs, liveSteps, mineProblem, results, scaleWanted, stopRisk, wantedStop, type LiveTrade, type PxOrder, type PxPosition } from "../shared/propr-live";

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
  it("leaves a waiting order alone until the coach drops or changes it, or the sender is off", () => {
    const t = live({ state: "resting", filledAt: undefined });
    const o = order();
    expect(steps(t, call(), o, [o], null)).toEqual([]);
    expect(steps(t, call({ status: "closed" }), o, [o], null)).toEqual([{ do: "cancel", orders: ["o1"], why: "the coach is out" }]);
    expect(steps(t, call({ entry: 99 }), o, [o], null)[0]).toMatchObject({ do: "cancel", why: "the coach changed it" });
    expect(steps(t, call(), o, [o], null, "switched off")[0]).toMatchObject({ do: "cancel", why: "switched off" });
  });
  it("puts a missing stop back, and one that covers only part", () => {
    expect(steps(live(), call(), filled, [filled], pos())).toEqual([{ do: "stop", price: 95, positionId: "p1", qty: 2, bare: true }]);
    expect(steps(live(), call(), filled, [filled, stopAt(95, { quantity: "1" })], pos())[0]).toMatchObject({ do: "stop", bare: false });
    expect(steps(live(), call(), filled, [filled, stopAt(95)], pos())).toEqual([]);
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
  it("counts the day as Propr does, fees and open trades included", () => {
    const fill = (at: string, pnl: string) => ({ tradeId: at, positionId: "p", base: "ABC", realizedPnl: pnl, fee: "1", executedAt: at });
    expect(results([fill("2026-03-01T23:00:00Z", "-50"), fill("2026-03-02T01:00:00Z", "-20")], [pos({ unrealizedPnl: "-5" })], NOW)).toEqual({ day: -26, total: -77 });
    const book = { openRisk: 60, margin: 0, day: -50, sides: new Map() };
    expect(dayHolds(5000, book, 12)).toBe(true);
    expect(dayHolds(5000, book, 16)).toBe(false);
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
    if (!o.reduceOnly) {
      if (!p) this.positions.push((p = pos({ positionId: `P${++this.n}`, base: o.base, positionSide: o.positionSide, quantity: "0", unrealizedPnl: "0", markPrice: String(this.mark) })));
      p.quantity = String(Number(p.quantity) + q);
    } else if (p) p.quantity = String(o.closePosition ? 0 : Math.max(0, Number(p.quantity) - q));
    o.positionId = p?.positionId ?? null;
    this.fills.push({ tradeId: `T${++this.n}`, positionId: o.positionId, base: o.base, realizedPnl: o.reduceOnly ? "3" : "0", fee: "0.1", executedAt: iso(Date.now()) });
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
    if (path.endsWith("/trades")) return page(this.fills);
    const cancel = path.match(/orders\/(.+)\/cancel$/);
    if (cancel) {
      const o = this.orders.find((x) => x.orderId === decodeURIComponent(cancel[1]))!;
      if (o.status !== "open") return { status: 400, json: { code: 13053, message: "already done" } };
      o.status = "cancelled";
      return { status: 201, json: o };
    }
    if (method === "GET") return page(this.orders.filter((o) => !(o.listedFrom > Date.now()) && (!u.searchParams.get("base") || o.base === u.searchParams.get("base"))));
    this.posts++;
    if (body.orders.length > 1 && !body.orderGroupId) return { status: 400, json: { code: 13059, message: "group id required" } };
    for (const o of body.orders) {
      if (this.refuse?.(o)) return { status: 400, json: { code: 1, message: "bad quantity" } };
      if (this.orders.some((x) => x.intentId === o.intentId)) continue;
      if (this.swallow?.(o)) continue;
      if (!this.attach && o.type === "stop_market" && body.orders.length > 1) continue;
      const row = { ...order(), triggerPrice: null, ...o, orderId: `O${++this.n}`, status: "open", cumulativeQuantity: "0", ...(this.late ? { listedFrom: Date.now() + this.late } : {}) };
      this.orders.push(row);
      if (o.type === "market" || (o.type === "limit" && Number(o.price) >= this.mark)) this.fill(row);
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
/** Candles by coin, as Hyperliquid sends them. */
const bars: Record<string, { t: number; c: number }[]> = {};
/** Hyperliquid, its own book and the one with stocks, metals and indices. */
const venue = (body: any) => {
  const coins = body.dex === "xyz" ? { "xyz:GOLD": "3000", "xyz:SP500": "7000" } : { ...mids };
  if (body.type === "allMids") return coins;
  if (body.type === "perpDexs") return [null, { name: "xyz" }];
  if (body.type === "candleSnapshot") return (bars[body.req.coin] ?? []).map((b) => ({ t: b.t, T: b.t + 14_399_999, s: body.req.coin, i: body.req.interval, o: String(b.c), h: String(b.c), l: String(b.c), c: String(b.c), v: "1", n: 1 }));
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
      } else out = (body.type === "allMids" ? venueDown.mids : venueDown.markets && body.type !== "candleSnapshot") ? { status: 429, json: null } : { status: 200, json: venue(body) };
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
    await put(fresh());
    await put(fresh({ id: "t2", instrument: "ETH" }));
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
    const asked = () => fake.log.filter((r) => r.path.endsWith("/trades")).length;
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
    const asked = () => fake.log.filter((r) => r.path.endsWith("/trades")).length;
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
  it("sends other markets only after their own test, small, under their whole name", async () => {
    await begin();
    const gold = (id: string) => fresh({ id, instrument: "XAU", entry: 2990, stop: 2960, target: 3100 });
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
  });
  it("sends a futures call and a coach's level at the index's own price", async () => {
    await begin();
    fake.mark = 7000;
    const at = Math.floor(now() / 300_000) * 300;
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
  it("takes what the coaches already have on or waiting, when price is near, and gives it back when price leaves", async () => {
    await begin();
    const days = (n: number) => iso(now() - n * 86_400_000);
    await put(fresh({ id: "far", postedAt: days(3), entry: 90, stop: 85 }));
    await put(fresh({ id: "old", postedAt: days(8) }));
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
    await m.proprLiveTick(now() + 70_000);
    expect((await doc()).triggered).toHaveProperty("rc");
    expect((await doc()).trades[0]).toMatchObject({ id: "rc", state: "resting" });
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
    await m.proprLiveTick(now() + 70_000);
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
    expect((await doc()).trades[0].mine).toBeUndefined();
  });
  it("rests more orders than the cap on filled risk allows, and pulls the rest once fills take it there", async () => {
    await begin();
    // Five calls of 20 each on an account of 5,000: its cap on filled risk is 75, the day's worst 125.
    for (const [i, coin] of ["ABC", "BTC", "ETH", "SOL", "XRP"].entries()) await put(fresh({ id: `c${i}`, instrument: coin }));
    for (let i = 0; i < 2; i++) await tick();
    const resting = (await doc()).trades.filter((t) => t.state === "resting");
    expect(resting.length).toBeGreaterThan(3);
    // Everything resting and filled going wrong at once still holds the day.
    expect(resting.reduce((s, t) => s + t.ticket.risk, 0)).toBeLessThanOrEqual(0.025 * (await doc()).size);
    for (const o of fake.entries.slice(0, 3)) fake.fill(o);
    for (let i = 0; i < 4; i++) await tick();
    const d = await doc();
    expect(d.trades.filter((t) => t.state === "open")).toHaveLength(3);
    expect(d.trades.filter((t) => t.state === "resting")).toEqual([]);
    expect(fake.entries.filter((o) => o.status === "open")).toEqual([]);
    // Not put aside: they wait for room.
    expect(d.waiting?.filter((w) => w.cond === "too much is at risk already").length).toBeGreaterThan(0);
    expect(d.decisions.filter((x) => x.why === "too much is at risk already")).toEqual([]);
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
});
