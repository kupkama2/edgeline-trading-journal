import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachTrade } from "../shared/call-sheet-view";
import { dayHolds, fillCost, fillTally, liveCurve, liveSteps, mineProblem, results, stopRisk, wantedStop, type LiveTrade, type PxOrder, type PxPosition } from "../shared/propr-live";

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
  /** Take the next order in, then drop the line. */
  loseNext = false;
  /** Lists begun (their first page), by name: "orders", "positions", "trades". */
  reads: string[] = [];
  /** Drop the line on the next read of a list. */
  loseRead = false;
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
    const path = u.pathname.replace(/^\/v1/, "");
    // Pages of two, whatever is asked for: the reader must not trust the page size.
    const short = (x: any) => (this.shortNames && String(x.base).includes(":") ? { ...x, asset: x.base, base: x.base.split(":")[1] } : x);
    const page = (list: unknown[]) => {
      if (method === "GET" && !Number(u.searchParams.get("offset"))) this.reads.push(path.split("/").pop()!);
      return { status: 200, json: { data: list.map(short).slice(Number(u.searchParams.get("offset")), Number(u.searchParams.get("offset")) + 2) } };
    };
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
    if (method === "GET") return page(this.orders.filter((o) => !u.searchParams.get("base") || o.base === u.searchParams.get("base")));
    this.posts++;
    if (body.orders.length > 1 && !body.orderGroupId) return { status: 400, json: { code: 13059, message: "group id required" } };
    for (const o of body.orders) {
      if (this.refuse?.(o)) return { status: 400, json: { code: 1, message: "bad quantity" } };
      if (this.orders.some((x) => x.intentId === o.intentId)) continue;
      if (this.swallow?.(o)) continue;
      if (!this.attach && o.type === "stop_market" && body.orders.length > 1) continue;
      const row = { ...order(), triggerPrice: null, ...o, orderId: `O${++this.n}`, orderGroupId: body.orderGroupId ?? null, status: "open", cumulativeQuantity: "0" };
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
});

describe.skipIf(!process.env.DATABASE_URL)("propr live: against a stand-in for Propr", () => {
  let fake: FakePropr;
  let m: typeof import("../server/propr-live");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  let saveKey: (key: string) => Promise<{ status: number; body: any }>;
  let press: (what: string, id?: string, more?: object) => Promise<{ status: number; body: any }>;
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
    const answer = async (url: unknown, init?: any) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      let out: { status: number; json: unknown };
      if (String(url).includes("propr.xyz")) {
        const u = new URL(String(url));
        const asked = { method: String(init?.method ?? "GET"), path: u.pathname.replace(/^\/v1/, ""), q: u.searchParams };
        fake.log.push(asked);
        const bad = fake.fail?.(asked.method, asked.path, asked.q);
        if (bad === "cut") throw new TypeError("fetch failed");
        if (bad) return new Response(JSON.stringify({ message: "no" }), { status: bad, headers: { "content-type": "application/json" } });
        out = fake.keys.includes(init?.headers?.["X-API-Key"]) ? fake.handle(String(url), init?.method ?? "GET", body) : { status: 401, json: { message: "unknown key" } };
        if (fake.loseNext && init?.method === "POST") {
          fake.loseNext = false;
          throw new TypeError("fetch failed");
        }
        if (fake.loseRead && (init?.method ?? "GET") === "GET" && /\/(orders|positions|trades)\?/.test(String(url))) {
          fake.loseRead = false;
          throw new TypeError("fetch failed");
        }
      } else out = { status: 200, json: venue(body) };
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
    m.registerProprLiveRoutes({ get() {}, post: (p: string, h: (typeof posts)[string]) => (posts[p.split("/").pop()!] = h) } as never);
    const to = (path: string) => async (body: unknown) => {
      const out = { status: 200, body: null as any };
      const res = { status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res), setHeader() {} };
      await posts[path]({ body }, res);
      return out;
    };
    press = (what, id, more) => to("live")({ do: what, id, ...more });
    saveKey = (key) => to("key")({ key });
  });
  afterEach(async () => {
    // Every test loads the server anew, with a connection pool of its own: closed, or the database runs out of them.
    await (await import("../server/db")).sql.end({ timeout: 2 });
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
  it("still manages a coin's trade when the account's whole order list is too long to read", async () => {
    await begin();
    await put(fresh());
    await put(fresh({ id: "t2", instrument: "ETH" }));
    await tick();
    for (const o of fake.entries) fake.fill(o);
    await tick();
    expect((await doc()).trades.map((t) => t.state)).toEqual(["open", "open"]);
    // Ninety finished orders of another coin, two to a page: more than the forty pages the reader walks.
    for (let i = 0; i < 90; i++) fake.orders.push(order({ orderId: `old${i}`, intentId: `old${i}`, base: "XRP", status: "filled" }));
    expect((await press("close", "t1")).status).toBe(200);
    fake.log = [];
    await m.proprLiveTick(now() + 10_000);
    // The whole list is walked once in a pass, not once more for every trade: it is no shorter the second time.
    expect(fake.log.filter((r) => r.method === "GET" && r.path.endsWith("/orders") && !r.q.get("base")).length).toBeLessThanOrEqual(40);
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
    await expect(tick()).resolves.toBeUndefined();
    // None read: the pass failed, and nothing was touched.
    fake.fail = (method, path) => (method === "GET" && path.endsWith("/orders") ? 500 : null);
    await expect(tick()).rejects.toThrow(/orders could not be read/);
    expect(fake.on).toHaveLength(6);
    expect((await doc()).trades.map((t) => t.state)).toEqual(["resting", "resting"]);
    fake.fail = null;
    await expect(tick()).resolves.toBeUndefined();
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
    for (let i = 0; i < 4; i++) await tick();
    // The target on the book goes back too; the stop follows the coach's again.
    expect(fake.on.map((o) => [o.type, o.triggerPrice]).sort()).toEqual([["stop_market", "95"], ["take_profit_limit", "115"]]);
    expect((await doc()).trades[0].mine).toEqual({ target: 115 });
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
    for (let i = 0; i < 3; i++) await tick();
    expect(Number(fake.positions[0].quantity)).toBeCloseTo(size / 2, 2);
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
      await expect(desk.deskDo({ do: "protect", position: "H", stop: 1 }, nonce())).rejects.toThrow(/day's limit/);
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
      fake.orders.push(stopAt(60, { base: "ETH" }));
      await expect(desk.deskCheck(act)).rejects.toThrow(/too much is at risk/);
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
