import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachTrade } from "../shared/call-sheet-view";
import { boardOf, hlView } from "../shared/accounts";
import { heldPast, hlFits, hlLeverage, hlMissing, hlTarget, type HlTrade } from "../shared/coach-hl";
import { hlAddressOf, signHlAction } from "../server/hl-sign";

// The venue's own SDK test key, made-up addresses, coins and prices.
const KEY = "0x0123456789012345678901234567890123456789012345678901234567890123";
const MAIN = `0x${"1".repeat(40)}`;
const SUB = `0x${"2".repeat(40)}`;
const iso = (ms: number) => new Date(ms).toISOString();
const call = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "haven-mayne", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: iso(Date.now() + 1500), ...x });

/** A zone of the coach who works one: 100 down to 96, his stop at 90. */
const loma = (x: Partial<CoachTrade> = {}) => call({ source: "haven-loma", entry: 98, stop: 90, target: 115, entryZone: [96, 100], tf: "4h", ...x } as never);

describe("coach trades on Hyperliquid: the sums", () => {
  it("never sets a market so high that the position is closed before its stop", () => {
    expect(hlLeverage(50, 0.01)).toBe(20);
    expect(hlLeverage(10, 0.01)).toBe(10);
    expect(hlLeverage(50, 0.05)).toBe(13);
    // A short is closed at (1/L - 1/2M) / (1 + 1/2M): past its stop, whatever the market gives.
    for (const max of [3, 5, 10, 20, 50]) for (const away of [0.01, 0.049, 0.099, 0.166, 0.3]) {
      const k = 1 / (2 * max);
      expect((1 / hlLeverage(max, away) - k) / (1 + k)).toBeGreaterThan(1.2 * away);
    }
    expect(hlLeverage(50, 0.9)).toBe(1);
  });
  it("says how much is missing for one trade more beside those on", () => {
    const t = { coin: "ABC", notional: 30_000, risk: 500, leverage: 10, max: 10 };
    expect(hlMissing(5_000, [], t)).toBe(0);
    // Two of them take 6,667 to open.
    expect(hlMissing(5_000, [t], t)).toBe(1_667);
    // Little margin but every stop hit: the losses and what is still held decide.
    expect(hlMissing(400, [], { ...t, notional: 2_000, leverage: 10 })).toBe(250);
    // On a margin of its own, all of that is locked away beside what the others may lose.
    expect(hlMissing(4_000, [{ ...t, own: true }], { ...t, notional: 10_000, risk: 500 })).toBe(445);
  });
  it("says how much of a trade the money covers, down to half of it", () => {
    // Three times at the most, as a small coin gives: 18,000 takes 6,667 to open.
    const t = { coin: "ABC", notional: 18_000, risk: 500, leverage: 3, max: 3 };
    expect(hlFits(7_000, [], t)).toBe(1);
    expect(hlFits(5_000, [], t)).toBe(0.75);
    expect(hlFits(3_334, [], t)).toBe(0.5);
    expect(hlFits(3_333, [], t)).toBe(0);
    expect(hlFits(5_000, [t], t)).toBe(0);
  });
  it("follows the coach's target, the owner's own over it, never one behind the entry", () => {
    const t = { ticket: { side: "long", entry: 100, target: 115 } } as HlTrade;
    expect([hlTarget(t, 120), hlTarget(t, 90), hlTarget(t, null), hlTarget({ ...t, mine: { target: 105 } }, 120)]).toEqual([120, 115, 115, 105]);
  });
});

describe("a coach who holds past his target", () => {
  const c = (x: object) => ({ id: "t", source: "rp-tims", instrument: "ABC", side: "short", status: "win", entry: 100, stop: 105, target: 90, resolvedBy: "price", exit: 90, events: [{ at: iso(1e12), kind: "close", price: 90, text: "target hit (price replay)" }], ...x }) as never as CoachTrade;
  const status = (x: object) => heldPast(c(x)).status;
  it("reads a target the scan saw touched as open still, and any other end as it is", () => {
    expect(status({})).toBe("open");
    expect(status({ exit: undefined })).toBe("open");
    expect(status({ source: "haven-mayne" })).toBe("win");
    expect(status({ resolvedBy: undefined })).toBe("win");
    expect(status({ status: "loss", exit: 105, events: [{ at: iso(1e12), kind: "close", price: 105, text: "stop hit (price replay)" }] })).toBe("loss");
    // Stopped in profit, short of the target.
    expect(status({ exit: 95, events: [{ at: iso(1e12), kind: "close", price: 95, text: "stop hit (price replay)" }] })).toBe("win");
    const at = (text: string, price = 90) => ({ events: [{ at: iso(1e12), kind: "close", price, text }] });
    // Ended by price with no event, or no price either.
    expect([status({ events: [] }), status({ events: [], exit: undefined }), status({ events: [], exit: undefined, status: "loss" })]).toEqual(["open", "open", "loss"]);
    // A stop trailed past the first target is a stop.
    expect(status({ targets: [90, 80], exit: 88, ...at("stop hit (price replay)", 88) })).toBe("win");
    // He moved his target on after the scan had ended it.
    expect(status({ target: 80 })).toBe("open");
    // Prices of another feed: the exit alone is not shifted.
    expect(status({ target: 92, exit: 94.5, ...at("hit (price replay)", 92) })).toBe("open");
    // His own word, alone, beside the scan's mark, or written into it.
    expect(status(at("closed everything here"))).toBe("win");
    expect(status(at("target hit (price replay; he confirmed he is out)"))).toBe("win");
    expect(status(at("target hit (price replay), not confirmed by the coach"))).toBe("open");
    for (const text of ["target 90 hit (price replay); stop at entry not touched", "target 90 hit (price replay, not posted or confirmed by Tims)", "target 90 hit (price replay), not yet confirmed"]) expect(status(at(text))).toBe("open");
    expect(status({ events: [...at("target hit (price replay)").events, ...at("out", 80).events] })).toBe("win");
  });
  it("takes no part off for a price the scan alone saw", () => {
    const tp = (text: string) => ({ at: iso(1e12), kind: "tp", price: 95, pct: 50, text });
    expect(heldPast(c({ status: "open", resolvedBy: undefined, events: [tp("TP1 hit (price replay)"), tp("50% off")] })).events).toMatchObject([{ text: "50% off" }]);
  });
});

interface Row {
  oid: number;
  cloid?: string;
  coin: string;
  buy: boolean;
  px: number;
  sz: number;
  left: number;
  reduce: boolean;
  trig: number | null;
  tp: boolean;
  status: string;
  /** Held until its parent has filled whole. */
  parent?: number;
}
const COINS = ["BTC", "ABC", "DEF", "BIG"];
const OTHER = ["xyz:GOLD", "xyz:SP500"];
class FakeHl {
  rows: Row[] = [];
  pos: Record<string, { q: number; px: number }> = {};
  fills: any[] = [];
  marks: Record<string, number> = { BTC: 100_000, ABC: 101, DEF: 50, BIG: 50, "xyz:GOLD": 3000, "xyz:SP500": 7000 };
  money = { main: 20_000, xyz: 5_000, spot: 0 };
  mode = "default";
  sub: string | null = SUB;
  subName = "Coaches";
  agent = hlAddressOf(KEY);
  oid = 100;
  sent: any[] = [];
  told: string[] = [];
  asked: string[] = [];
  bars: Record<string, { t: number; h?: number; l?: number; c: number }[]> = {};
  /** The share of a limit order that fills when it can. */
  part: number | null = null;
  /** Lose the answer of the next order of this kind: after it was taken, or before. */
  lose: ((a: any) => "after" | "before" | null) | null = null;
  refuse: ((o: any, a: any) => string | null) | null = null;
  fail: string | null = null;
  leverRefused = 0;
  /** Too many requests, for actions like this. */
  busy: ((a: any) => boolean) | null = null;
  /** List a stop and target that wait for their order to fill. */
  kids = false;
  /** Run as something is asked. */
  onInfo: ((type: string) => Promise<void> | void) | null = null;

  coin(a: number) {
    return a >= 100_000 ? OTHER[a - 110_000] : COINS[a];
  }
  fill(r: Row, q: number, px: number) {
    const p = this.pos[r.coin] ?? { q: 0, px: 0 };
    const dir = r.buy ? 1 : -1;
    if (r.reduce) q = Math.min(q, Math.max(0, -dir * p.q));
    if (!(q > 0)) return void (r.status = "canceled");
    const closing = p.q * dir < 0;
    this.fills.push({ coin: r.coin, px: String(px), sz: String(q), side: r.buy ? "B" : "A", time: Date.now(), oid: r.oid, tid: this.fills.length + 1, dir: "", closedPnl: String(closing ? -dir * (px - p.px) * q : 0), fee: "0.1", hash: "0x", startPosition: "0", crossed: true });
    const is = Number((p.q + dir * q).toFixed(6));
    if (is === 0) delete this.pos[r.coin];
    else this.pos[r.coin] = { q: is, px: closing ? p.px : (Math.abs(p.q) * p.px + q * px) / Math.abs(is) };
    r.left = Number((r.left - q).toFixed(6));
    if (r.left <= 0 || r.reduce) r.status = "filled";
    if (r.status === "filled") for (const c of this.rows) if (c.parent === r.oid) delete c.parent;
  }
  crosses(r: Row) {
    const m = this.marks[r.coin];
    return r.buy ? r.px >= m : r.px <= m;
  }
  /** Price goes there: resting orders fill, triggers go off. */
  move(coin: string, px: number) {
    this.marks[coin] = px;
    for (const r of this.rows) {
      if (r.coin !== coin || r.status !== "open" || r.parent) continue;
      if (r.trig == null) {
        if (this.crosses(r)) this.fill(r, this.part == null ? r.left : r.sz * this.part, r.px);
      } else if (r.buy === r.tp ? px <= r.trig : px >= r.trig) this.fill(r, r.left, px);
    }
  }
  exchange(a: any): any {
    const ok = (data: any) => ({ status: "ok", response: { type: a.type, data } });
    if (a.type === "updateLeverage") return this.leverRefused && a.isCross ? (this.leverRefused--, { status: "err", response: "Cross margin is not allowed" }) : { status: "ok", response: { type: "default" } };
    if (a.type === "cancel") {
      return ok({
        statuses: a.cancels.map((c: any) => {
          const r = this.rows.find((x) => x.oid === c.o && x.status === "open");
          if (!r) return { error: "Order was never placed, already canceled, or filled." };
          r.status = "canceled";
          for (const k of this.rows) if (k.parent === r.oid) k.status = "canceled";
          return "success";
        }),
      });
    }
    let parent = 0;
    const statuses = a.orders.map((o: any, i: number) => {
      const coin = this.coin(o.a);
      const no = this.refuse?.(o, a) ?? null;
      const t = o.t.trigger;
      const r: Row = { oid: ++this.oid, cloid: o.c, coin, buy: o.b, px: Number(o.p), sz: Number(o.s), left: Number(o.s), reduce: o.r, trig: t ? Number(t.triggerPx) : null, tp: t?.tpsl === "tp", status: "open" };
      if (no || (i && a.grouping === "normalTpsl" && !parent)) return { error: no ?? "parent refused" };
      if (!r.reduce && r.sz * r.px < 10) return { error: "Order must have minimum value of $10." };
      if (t) {
        if (a.grouping === "normalTpsl") {
          const p = this.rows.find((x) => x.oid === parent)!;
          if (p.status !== "filled") r.parent = parent;
        }
        this.rows.push(r);
        return r.parent ? "waitingForFill" : { resting: { oid: r.oid } };
      }
      const ioc = o.t.limit.tif === "Ioc";
      if (ioc && (!this.crosses(r) || this.part === 0)) return { error: "Order could not immediately match against any resting orders. asset=1" };
      if (r.reduce && !this.pos[coin]) return { error: "Reduce only order would increase position." };
      this.rows.push(r);
      if (!r.reduce) parent = r.oid;
      if (this.crosses(r)) this.fill(r, this.part == null || r.reduce ? r.left : r.sz * this.part, this.marks[coin]);
      if (ioc && r.status === "open") r.status = "canceled";
      return r.left < r.sz ? { filled: { totalSz: String(r.sz - r.left), avgPx: String(this.marks[coin]), oid: r.oid } } : { resting: { oid: r.oid } };
    });
    return ok({ statuses });
  }
  listed(r: Row) {
    return { coin: r.coin, side: r.buy ? "B" : "A", limitPx: String(r.px), sz: String(r.left), origSz: String(r.sz), oid: r.oid, cloid: r.cloid ?? null, timestamp: Date.now(), isTrigger: r.trig != null, triggerPx: String(r.trig ?? 0), triggerCondition: "", orderType: r.trig == null ? "Limit" : r.tp ? "Take Profit Market" : "Stop Market", reduceOnly: r.reduce, isPositionTpsl: false, children: [], tif: "Gtc" };
  }
  info(b: any): any {
    if (b.type === "allMids") return Object.fromEntries((b.dex ? OTHER : COINS).map((c) => [c, String(this.marks[c])]));
    if (b.type === "perpDexs") return [null, { name: "xyz" }];
    if (b.type === "meta" || b.type === "metaAndAssetCtxs") {
      const universe = (b.dex ? OTHER : COINS).map((name) => ({ name, szDecimals: name === "BTC" ? 5 : name === "BIG" ? 0 : 3, maxLeverage: 20 }));
      return b.type === "meta" ? { universe } : [{ universe }, universe.map((u) => ({ markPx: String(this.marks[u.name]) }))];
    }
    if (b.type === "candleSnapshot") return (this.bars[b.req.coin] ?? []).map((k) => ({ t: k.t, T: k.t + 899_999, s: b.req.coin, i: b.req.interval, o: String(k.c), h: String(k.h ?? k.c), l: String(k.l ?? k.c), c: String(k.c), v: "1", n: 1 }));
    if (b.type === "extraAgents") return [{ address: this.agent, name: "x", validUntil: Date.now() + 1e9 }];
    if (b.type === "subAccounts") return this.sub ? [{ name: "Other", subAccountUser: `0x${"3".repeat(40)}` }, { name: this.subName, subAccountUser: this.sub }] : null;
    // Everything of an account's is only ever asked of the sub-account.
    if (b.user && String(b.user).toLowerCase() !== SUB) throw new Error(`asked about ${b.user}`);
    if (b.type === "userAbstraction") return this.mode;
    if (b.type === "spotClearinghouseState") return { balances: [{ coin: "USDC", total: String(this.money.spot), hold: "0" }] };
    const mine = (c: string) => c.includes(":") === !!b.dex;
    if (b.type === "frontendOpenOrders") return this.rows.filter((r) => r.status === "open" && (this.kids || !r.parent) && mine(r.coin)).map((r) => this.listed(r));
    if (b.type === "clearinghouseState") {
      const list = Object.entries(this.pos).filter(([c]) => mine(c));
      return { marginSummary: { accountValue: String(b.dex ? this.money.xyz : this.money.main) }, assetPositions: list.map(([coin, p]) => ({ type: "oneWay", position: { coin, szi: String(p.q), entryPx: String(p.px), positionValue: String(Math.abs(p.q) * this.marks[coin]), unrealizedPnl: String(p.q * (this.marks[coin] - p.px)), marginUsed: "1", leverage: { type: "cross", value: 10 }, liquidationPx: null } })) };
    }
    if (b.type === "userFillsByTime") return this.fills;
    if (b.type === "orderStatus") {
      const r = this.rows.find((x) => x.cloid === b.oid);
      return r ? { status: "order", order: { order: this.listed(r), status: r.status, statusTimestamp: Date.now() } } : { status: "unknownOid" };
    }
    throw new Error(`not asked for here: ${b.type}`);
  }
  get on() {
    return this.rows.filter((r) => r.status === "open" && !r.parent);
  }
  get stops() {
    return this.on.filter((r) => r.trig != null && !r.tp).map((r) => r.trig);
  }
  get targets() {
    return this.on.filter((r) => r.tp).map((r) => r.trig);
  }
}

describe.skipIf(!process.env.DATABASE_URL)("coach trades on Hyperliquid: against a stand-in for it", () => {
  let hl: FakeHl;
  let m: typeof import("../server/coach-hl");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  let press: (what: string, more?: object) => Promise<{ status: number; body: any }>;
  let page: () => Promise<any>;
  let ahead = 0;
  const put = (t: CoachTrade) => store.set("trades", t.id, JSON.stringify(t), iso(Date.now()));
  /** A pass, each a while after the one before. */
  const tick = () => m.coachHlTick(Date.now() + 2000 + (ahead += 11_000));
  const doc = async () => (await m.readHl())!;
  const trade = async (id = "t1") => (await doc()).trades.find((t) => t.id === id)!;
  /** Drop the connection the lock hangs on. The database ends it in its own time, and until then the lock is held: waited for. */
  const cutLock = async () => {
    const { sql } = await import("../server/db");
    const cut = await sql<{ pid: number }[]>`SELECT pid, pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = 7205513 AND pid <> pg_backend_pid()`;
    expect(cut).toHaveLength(1);
    await vi.waitFor(async () => expect(await sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = ${cut[0].pid}`).toHaveLength(0), { timeout: 3_000, interval: 20 });
  };
  const why = async (id = "t1") => (await doc()).decisions.find((d) => d.id === id)?.why;

  beforeEach(async () => {
    ahead = 0;
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    vi.stubEnv("SESSION_SECRET", "a-made-up-secret-that-is-long-enough");
    vi.stubEnv("HYPERLIQUID_BASE", "https://hl.test");
    hl = new FakeHl();
    const answer = async (url: unknown, init?: any) => {
      const u = String(url);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const say = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
      if (u.startsWith("https://hl.test/info")) {
        hl.asked.push(body.type);
        await hl.onInfo?.(body.type);
        if (hl.fail === body.type) return say({ error: "down" }, 500);
        return say(hl.info(body));
      }
      if (!u.startsWith("https://hl.test/exchange")) return say({}, 404);
      // Signed for the sub-account and good for a while, every time.
      expect(body.vaultAddress).toBe(SUB);
      expect(body.expiresAfter).toBeGreaterThan(Date.now());
      expect(body.signature).toEqual(await signHlAction(KEY, body.action, body.nonce, true, SUB, body.expiresAfter));
      if (hl.busy?.(body.action)) return say(null, 429);
      const lost = hl.lose?.(body.action) ?? null;
      if (lost) hl.lose = null;
      if (lost === "before") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      hl.sent.push(body.action);
      const out = hl.exchange(body.action);
      if (lost === "after") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      return say(out);
    };
    vi.resetModules();
    vi.stubGlobal("fetch", answer);
    vi.doMock("undici", async (actual) => ({ ...(await actual<typeof import("undici")>()), fetch: answer }));
    vi.doMock("../server/telegram", async (actual) => ({ ...(await actual<object>()), sendTelegram: async (t: string) => (hl.told.push(t), true) }));
    const { seal } = await import("../server/secrets");
    const sealed = seal(KEY);
    vi.doMock("../server/storage", async (actual) => {
      const real = await actual<typeof import("../server/storage")>();
      return { ...real, accounts: { owner: async () => ({ id: 1 }) }, storageFor: () => ({ listAccountSettings: async () => [{ name: "Paper", wallet: null, hlAgentKey: null }, { name: "Main", wallet: MAIN, hlAgentKey: sealed }] }) };
    });
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    m = await import("../server/coach-hl");
    m.setTestWait(1);
    m.setGoneEvery(10_000);
    const routes: Record<string, (req: unknown, res: unknown) => Promise<void>> = {};
    m.registerCoachHlRoutes({ get: (_: string, h: any) => (routes.get = h), post: (_: string, h: any) => (routes.post = h) } as never);
    const to = async (how: string, body?: unknown) => {
      const out = { status: 200, body: null as any };
      const res = { status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res), setHeader() {} };
      await routes[how]({ body }, res);
      return out;
    };
    press = (what, more) => to("post", { do: what, ...more });
    page = async () => (await to("get")).body;
  });
  afterEach(async () => {
    await (await import("../server/db")).sql.end({ timeout: 1 });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const x of ["undici", "../server/telegram", "../server/storage"]) vi.doUnmock(x);
    vi.resetModules();
  });
  const begin = async () => {
    expect((await press("test")).body).toEqual({ ok: true });
    expect((await press("start")).status).toBe(200);
    Object.assign(hl, { rows: [], fills: [], sent: [], told: [], pos: {} });
  };
  /** In at the market: he is in and has just said so. */
  const inNow = async (x: Partial<CoachTrade> = {}) => {
    await put(call({ status: "open", entry: 101, stop: 96, target: 115, ...x }));
    await tick();
    await tick();
  };

  it("does not start before its test passed, and the test leaves nothing behind", async () => {
    expect((await press("start")).body.message).toMatch(/test has to pass/);
    expect((await press("test")).body).toEqual({ ok: true });
    const d = await doc();
    expect(d.test).toMatchObject({ state: "passed" });
    expect([d.sub, d.account, d.other, d.on]).toEqual([SUB, "Main", true, false]);
    expect(hl.on).toEqual([]);
    expect(hl.pos).toEqual({});
    // The smallest there is, never more.
    for (const a of hl.sent) for (const o of a.orders ?? []) expect(Number(o.s) * hl.marks[hl.coin(o.a)]).toBeLessThan(20);
  });
  it("says what is missing for the test: the sub-account, the money in it, the key", async () => {
    hl.sub = null;
    expect((await press("test")).body.message).toMatch(/Sub-account Coaches/);
    hl.sub = SUB;
    Object.assign(hl.money, { main: 0, spot: 900 });
    expect((await press("test")).body.message).toMatch(/Money in Coaches \(\$900.00 is in its spot balance/);
    hl.agent = `0x${"9".repeat(40)}`;
    expect((await press("test")).body.message).toMatch(/Key approved/);
    // Never the account itself, whatever is said to be its sub-account.
    hl.agent = hlAddressOf(KEY);
    hl.sub = MAIN;
    expect((await press("test")).body.message).toMatch(/Sub-account Coaches/);
    expect(hl.sent).toEqual([]);
  });
  it("trades crypto alone when there is nothing for stocks and metals, and takes one balance for both", async () => {
    hl.money.xyz = 0;
    expect((await press("test")).body).toEqual({ ok: true });
    expect((await doc()).other).toBe(false);
    Object.assign(hl, { mode: "unifiedAccount", money: { main: 0, xyz: 0, spot: 5000 } });
    expect((await press("test")).body).toEqual({ ok: true });
    expect(await doc()).toMatchObject({ other: true, equity: { crypto: 5000, other: 5000 } });
  });
  it("cleans up after a test that failed half way, and after a server that died in one", async () => {
    hl.refuse = (o, a) => (a.grouping === "na" && o.t.trigger ? "bad price" : null);
    expect((await press("test")).body.message).toMatch(/BTC stop moved \(bad price\)/);
    expect([hl.on, hl.pos]).toEqual([[], {}]);
    hl.refuse = null;
    await press("test");
    const d = await doc();
    hl.pos = { BTC: { q: 0.0002, px: 100_000 } };
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, test: { ...d.test, state: "running", coin: "BTC" } }), iso(Date.now()));
    await tick();
    expect(hl.pos).toEqual({});
    expect((await doc()).test!.state).toBe("failed");
  });

  it("sends a waiting call as a limit with its stop and target, for what the coach is set to", async () => {
    await begin();
    await put(call());
    await tick();
    const sent = hl.sent.filter((a) => a.type === "order");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ grouping: "normalTpsl", orders: [{ b: true, p: "100", r: false, t: { limit: { tif: "Gtc" } } }, { r: true, t: { trigger: { triggerPx: "115", tpsl: "tp" } } }, { r: true, t: { trigger: { triggerPx: "95", tpsl: "sl" } } }] });
    const t = await trade();
    expect(t.ticket.risk).toBeGreaterThan(490);
    expect(t.ticket.risk).toBeLessThanOrEqual(500);
    // Looked at again: the same order, not another.
    await tick();
    expect(hl.sent.filter((a) => a.type === "order")).toHaveLength(1);
    hl.move("ABC", 100);
    await tick();
    expect((await trade()).state).toBe("open");
    expect([hl.stops, hl.targets]).toEqual([[95], [115]]);
    hl.move("ABC", 115);
    for (let i = 0; i < 4; i++) await tick();
    expect(await trade()).toMatchObject({ state: "done", how: "stop or target" });
    expect((await trade()).pnl).toBeGreaterThan(1300);
    expect(hl.on).toEqual([]);
    expect(hl.told.filter((x) => /filled|closed/.test(x))).toHaveLength(2);
  });
  it("leaves other coaches, calls from before it was on, and calls without a stop", async () => {
    await begin();
    await put(call({ id: "a", source: "rp-wolf" }));
    await put(call({ id: "b", postedAt: iso(Date.now() - 3600_000) }));
    await put(call({ id: "c", stop: undefined }));
    await tick();
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
    expect((await doc()).decisions).toMatchObject([{ id: "c", ticket: null }]);
  });
  it("trades Tims at his own risk, and half where a price was worked out", async () => {
    await begin();
    await put(call({ source: "rp-tims", instrument: "DEF", entry: 49, stop: 48, target: 55, inferred: ["stop"] } as never));
    await tick();
    const { risk } = (await trade()).ticket;
    expect(risk).toBeGreaterThan(120);
    expect(risk).toBeLessThanOrEqual(125);
  });

  /** Tims is in at 101, stop 96, target 115, and the scan ends the call as price touches that. */
  const replayed = (x: object = {}) => call({ source: "rp-tims", status: "win", entry: 101, stop: 96, target: 115, resolvedBy: "price", exit: 115, closedAt: iso(Date.now() + 60_000), events: [{ at: iso(Date.now() + 60_000), kind: "close", price: 115, text: "target 115 hit (price replay, not posted by Tims)" }], ...x } as never);
  const held = () => hl.pos.ABC?.q ?? 0;
  it("holds all of a Tims trade past his target, with its stop, until he is out", async () => {
    await begin();
    await inNow({ source: "rp-tims" });
    const sent = hl.sent.filter((a) => a.type === "order");
    expect(sent[0].orders).toHaveLength(2);
    const all = held();
    expect(all).toBeGreaterThan(0);
    expect((await trade()).ticket.target).toBeNull();
    hl.move("ABC", 118);
    await put(replayed());
    for (let i = 0; i < 3; i++) await tick();
    expect([held(), hl.stops, hl.targets, (await trade()).state]).toEqual([all, [96], [], "open"]);
    // What he does after counts: some off, and the stop moved up.
    const { events } = replayed() as unknown as { events: object[] };
    const since = [...events, { at: iso(Date.now() + 50_000), kind: "tp", price: 118, pct: 20, text: "20% off" }, { at: iso(Date.now() + 50_000), kind: "stop", price: 110, text: "stop to 110" }];
    await put(replayed({ events: since }));
    for (let i = 0; i < 4; i++) await tick();
    expect(held()).toBeCloseTo(all * 0.8, 1);
    expect(hl.stops).toEqual([110]);
    // Out by his own word.
    await put(replayed({ resolvedBy: undefined, exit: 119, events: [...since, { at: iso(Date.now() + 90_000), kind: "close", price: 119, text: "closed the rest" }] }));
    for (let i = 0; i < 5; i++) await tick();
    expect([held(), (await trade()).state, (await trade()).how]).toEqual([0, "done", "the coach is out"]);
  });
  it("still takes the target the owner sets on a Tims trade, and lets go of it again", async () => {
    await begin();
    await inNow({ source: "rp-tims" });
    expect((await press("edit", { id: "t1", target: 125 })).body).toEqual({ ok: true });
    await tick();
    expect(hl.targets).toEqual([125]);
    await press("edit", { id: "t1", target: null });
    await tick();
    expect([hl.targets, hl.stops, (await trade()).state]).toEqual([[], [96], "open"]);
  });
  it("holds a Tims trade whose target he moves on after the scan ended it, and ends it on his word alone", async () => {
    await begin();
    await inNow({ source: "rp-tims" });
    const all = held();
    hl.move("ABC", 118);
    await put(replayed({ target: 130 }));
    for (let i = 0; i < 3; i++) await tick();
    expect([held(), hl.stops, hl.targets]).toEqual([all, [96], []]);
    await put(replayed({ target: 130, exit: 118, events: [{ at: iso(Date.now() + 60_000), kind: "close", price: 118, text: "closed it all" }] }));
    for (let i = 0; i < 5; i++) await tick();
    expect([held(), (await trade()).how]).toEqual([0, "the coach is out"]);
  });
  it("sends the target the owner set on a Tims call, and says what Take now sends", async () => {
    await begin();
    const c = call({ source: "rp-tims" });
    const desk = await import("../server/propr-desk");
    await put(c);
    const line = ((await desk.deskCheck({ do: "hl", act: "take", id: "t1" })) as { line: string }).line;
    expect(line).toMatch(/stop 95/);
    expect(line).not.toMatch(/target/);
    await put({ ...c, own: { target: 120, at: { target: iso(Date.now()) } } } as never);
    await tick();
    expect((await trade()).mine).toEqual({ target: 120 });
    hl.move("ABC", 100);
    await tick();
    await tick();
    expect(hl.targets).toEqual([120]);
  });
  it("takes a target off a Tims trade that went out with one", async () => {
    await begin();
    await inNow();
    expect(hl.targets).toEqual([115]);
    const d = await doc();
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, trades: d.trades.map((t) => ({ ...t, source: "rp-tims" })) }), iso(Date.now()));
    await put(call({ source: "rp-tims", status: "open", entry: 101, stop: 96, target: 115 }));
    await tick();
    expect([hl.targets, hl.stops, (await trade()).state]).toEqual([[], [96], "open"]);
  });
  it("takes back what has not filled of a Tims trade once price was at his target", async () => {
    await begin();
    hl.part = 0.5;
    await put(call({ source: "rp-tims" }));
    await tick();
    hl.move("ABC", 100);
    await tick();
    const on = held();
    expect(on).toBeGreaterThan(0);
    hl.move("ABC", 116);
    await put(replayed({ entry: 100, stop: 95 }));
    for (let i = 0; i < 3; i++) await tick();
    expect([held(), hl.on.filter((r) => !r.reduce), hl.stops]).toEqual([on, [], [95]]);
  });
  it("gives a low-timeframe trade on an index the whole of the risk too", async () => {
    await begin();
    await put(call({ instrument: "SPX", entry: 6990, stop: 6950, target: 7100, tf: "15m" } as never));
    await tick();
    const t = await trade();
    expect(t.ticket.coin).toBe("xyz:SP500");
    expect(t.ticket.risk).toBeGreaterThan(480);
    expect(t.ticket.risk).toBeLessThanOrEqual(500);
  });

  it("takes a late call only while price is near its entry and has been to neither stop nor target since", async () => {
    await begin();
    const d = await doc();
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, from: d.from - 86_400 }), iso(Date.now()));
    const q = 900_000;
    const at = Math.floor(Date.now() / q) * q - 12 * q;
    const bars = (low: number) => Array.from({ length: 14 }, (_, i) => ({ t: at + i * q, c: 101, h: 102, l: i === 5 ? low : 100.5 }));
    const late = (x: Partial<CoachTrade>) => call({ status: "open", entry: 101, stop: 96, target: 115, tf: "4h", postedAt: iso(at + 60_000), openedAt: iso(at + 60_000), ...x } as never);
    hl.bars.ABC = bars(95.5);
    await put(late({ id: "stopped" }));
    await tick();
    expect(await why("stopped")).toBe("price has been to the stop");
    await put(late({ id: "far", instrument: "DEF", entry: 46, stop: 44, target: 60 }));
    await tick();
    expect(await why("far")).toBe("price has left the entry");
    await put(late({ id: "none", instrument: "DEF", entry: 50, stop: 49, target: 60 }));
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "none", cond: "no live price" }]);
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
    hl.bars.DEF = bars(95.5).map((b) => ({ t: b.t, c: 50 }));
    await store.remove("trades", "none");
    await put(late({ id: "good", instrument: "DEF", entry: 50, stop: 48, target: 60, openedAt: iso(at + 120_000) }));
    await tick();
    expect((await trade("good")).ticket.market).toBe(true);
  });

  it("sends an order once though the answer is lost, whether it arrived or not", async () => {
    await begin();
    hl.lose = (a) => (a.type === "order" ? "after" : null);
    await put(call());
    await tick();
    expect((await trade()).hl.op?.kind).toBe("entry");
    await tick();
    expect((await trade()).hl.op).toBeUndefined();
    expect(hl.rows.filter((r) => !r.reduce)).toHaveLength(1);
    // Never arrived: not sent again while it still could, and taken as refused after.
    m.setGood(60, 20);
    hl.lose = (a) => (a.type === "order" ? "before" : null);
    await put(call({ id: "t2", instrument: "DEF", entry: 49, stop: 47, target: 60 }));
    await tick();
    await tick();
    const n = hl.sent.length;
    expect((await trade("t2")).state).toBe("resting");
    expect(hl.sent.length).toBe(n);
    await new Promise((r) => setTimeout(r, 100));
    await tick();
    expect(await trade("t2")).toMatchObject({ state: "done", how: "refused: it never arrived" });
    expect(hl.rows.filter((r) => r.coin === "DEF")).toEqual([]);
  });
  it("gives a part that filled a stop of its own, then one for all of it", async () => {
    await begin();
    await put(call());
    await tick();
    hl.part = 0.4;
    hl.move("ABC", 100);
    const { size } = (await trade()).ticket;
    await tick();
    expect(hl.on.filter((r) => r.trig === 95).map((r) => r.sz)).toEqual([hl.pos.ABC.q]);
    expect(hl.pos.ABC.q).toBeLessThan(size);
    hl.part = null;
    hl.move("ABC", 100);
    expect(hl.pos.ABC.q).toBeCloseTo(size);
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.on.filter((r) => r.trig != null).map((r) => [r.trig, r.sz]).sort()).toEqual([[115, size], [95, size]].sort());
  });
  it("puts a stop and a target on what a market order filled in part", async () => {
    await begin();
    hl.part = 0.5;
    await inNow();
    await tick();
    const q = hl.pos.ABC.q;
    expect(hl.on.map((r) => [r.trig, r.sz])).toEqual([[96, q], [115, q]]);
    expect(hl.rows.filter((r) => r.trig == null)).toHaveLength(1);
  });
  it("tries a market order that found nobody again, at the price then, and gives it up in the end", async () => {
    await begin();
    hl.part = 0;
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    for (let i = 0; i < 9; i++) await tick();
    expect(await why()).toBe("did not fill");
    expect(hl.sent.filter((a) => a.type === "order")).toHaveLength(5);
    expect(hl.pos).toEqual({});
  });

  it("goes in for a quarter of the coach's dollars with price 70% of the way to his stop, and from 90% on not at all", async () => {
    await begin();
    await inNow({ entry: 108, stop: 98, target: 130 });
    expect((await trade()).ticket.risk).toBeGreaterThan(120);
    expect((await trade()).ticket.risk).toBeLessThan(130);
    await put(call({ id: "t2", instrument: "DEF", status: "open", entry: 59.5, stop: 49, target: 80 }));
    await tick();
    expect((await doc()).decisions.find((d) => d.id === "t2")).toMatchObject({ ticket: null, why: "price is too near the stop" });
    // Back at a third of the way: put aside, and it stays so.
    hl.marks.DEF = 56;
    hl.bars.DEF = [{ t: Math.floor(Date.now() / 900_000) * 900_000, c: 56, l: 50 }];
    await tick();
    expect(hl.pos.DEF).toBeUndefined();
    expect((await doc()).trades.find((x) => x.id === "t2")).toBeUndefined();
  });

  it("moves the stop with the coach, takes his parts off once, and is out when he is", async () => {
    await begin();
    await inNow();
    const size = hl.pos.ABC.q;
    const t = await trade();
    // The stop that came with the order holds it: none of its own was sent, and the board counts it so.
    expect(t.stopSent).toBeUndefined();
    expect(boardOf([hlView(await doc(), true, Date.now())]).accounts[0]).toMatchObject({ live: 1, unknown: 0 });
    const soon = (s: number) => iso(t.filledAt! + s * 1000);
    const on = call({ status: "open", entry: 101, stop: 96, target: 115, events: [{ at: soon(1), kind: "stop", price: 99 }, { at: soon(2), kind: "tp", price: 108, pct: 50 }] } as never);
    await put(on);
    hl.move("ABC", 108);
    for (let i = 0; i < 4; i++) await tick();
    expect(hl.stops).toEqual([99]);
    expect(hl.pos.ABC.q).toBeCloseTo(size / 2, 2);
    expect(hl.targets).toEqual([115]);
    await put({ ...on, status: "win" });
    await tick();
    expect(hl.pos).toEqual({});
    for (let i = 0; i < 4; i++) await tick();
    expect(await trade()).toMatchObject({ state: "done", how: "the coach is out" });
    expect(hl.on).toEqual([]);
  });
  it("follows the coach's target, and gets out at once when he sets one price has passed", async () => {
    await begin();
    await inNow();
    await put(call({ status: "open", entry: 101, stop: 96, target: 125 }));
    await tick();
    await tick();
    expect(hl.targets).toEqual([125]);
    await put(call({ status: "open", entry: 101, stop: 96, target: 104 }));
    hl.move("ABC", 106);
    await tick();
    expect(hl.pos).toEqual({});
  });
  it("takes a stop or target set in Hyperliquid's own app as the owner's", async () => {
    await begin();
    await inNow();
    const q = hl.pos.ABC.q;
    hl.rows.push({ oid: 9001, coin: "ABC", buy: false, px: 98, sz: q, left: q, reduce: true, trig: 98, tp: false, status: "open" });
    hl.rows.push({ oid: 9002, coin: "ABC", buy: false, px: 110, sz: q, left: q, reduce: true, trig: 110, tp: true, status: "open" });
    await tick();
    await tick();
    expect((await trade()).mine).toEqual({ stop: 98, target: 110 });
    expect([hl.stops, hl.targets]).toEqual([[98], [110]]);
  });
  it("closes a position that is refused a stop three times", async () => {
    await begin();
    hl.part = 0.5;
    hl.refuse = (o, a) => (a.grouping === "na" && o.t.trigger?.tpsl === "sl" ? "Invalid TP/SL price." : null);
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    for (let i = 0; i < 5; i++) await tick();
    expect(hl.pos).toEqual({});
    expect((await trade()).how).toBe("its stop was refused");
  });

  it("takes an order back when the coach drops it or price goes away, and sends it again when price is back", async () => {
    await begin();
    await put(call());
    await tick();
    hl.move("ABC", 120);
    await tick();
    expect(hl.on).toEqual([]);
    await tick();
    expect((await doc()).trades).toEqual([]);
    expect((await doc()).waiting).toMatchObject([{ id: "t1" }]);
    hl.move("ABC", 101);
    await tick();
    expect(hl.on.map((r) => r.px)).toEqual([100]);
    await put(call({ status: "closed" }));
    await tick();
    await tick();
    expect(hl.on).toEqual([]);
    expect(await trade()).toMatchObject({ state: "done", how: "the coach is out" });
  });
  it("sends one trade a coin, and only as many as the money carries", async () => {
    await begin();
    await put(call());
    await tick();
    await put(call({ id: "t2", source: "rp-tims", side: "short", entry: 105, stop: 108, target: 90 }));
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "t2" }]);
    hl.money.main = 600;
    await put(call({ id: "t3", source: "rp-tims", instrument: "DEF", entry: 49.8, stop: 49, target: 60 }));
    await tick();
    await tick();
    expect((await doc()).waiting!.find((w) => w.id === "t3")!.cond).toMatch(/^needs \$\d+ more in Coaches, \$\d+ for half$/);
    expect(hl.told.filter((x) => /needs/.test(x))).toHaveLength(1);
    expect(hl.sent.filter((a) => a.type === "order")).toHaveLength(1);
  });
  it("goes in at the size the money covers, says so once, and waits under half of it", async () => {
    await begin();
    // About 8,900 of it at the market's 20 times and a stop some 5% away: the losses decide, about 720 for all of it.
    hl.money.main = 550;
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    await tick();
    const t = await trade();
    expect(t.ticket.risk).toBeGreaterThan(300);
    expect(t.ticket.risk).toBeLessThan(450);
    expect(hl.pos.ABC.q).toBe(t.ticket.size);
    expect(hl.stops).toEqual([96]);
    expect(hlMissing(550, [], { coin: "ABC", notional: t.ticket.size * t.ticket.entry, risk: t.ticket.risk, leverage: 20, max: 20 })).toBe(0);
    await tick();
    expect(hl.told.filter((x) => /covers no more/.test(x))).toHaveLength(1);
    // What is on holds its money: nothing is left for another.
    await put(call({ id: "t2", instrument: "DEF", entry: 49, stop: 47, target: 60 }));
    await tick();
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "t2" }]);
    expect((await doc()).waiting![0].cond).toMatch(/^needs \$\d+ more in Coaches, \$\d+ for half$/);
    expect(hl.on.some((r) => r.coin === "DEF")).toBe(false);
  });
  it("takes a lot less where rounding puts the size that fits over the money", async () => {
    await begin();
    // Whole coins alone: at the share that fits, 43 of them, which 382 does not carry.
    hl.money.main = 382;
    await put(call({ instrument: "BIG", entry: 49, stop: 42, target: 90 }));
    await tick();
    expect((await trade()).ticket.size).toBe(42);
    expect(hl.on.map((r) => r.sz)).toEqual([42]);
  });
  it("tells of the wait, and then of the smaller trade, each once and only when it is so", async () => {
    await begin();
    const told = (what: RegExp) => hl.told.filter((x) => what.test(x));
    hl.money.main = 200;
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    await tick();
    await tick();
    expect(told(/ABC long waits: it needs \$\d+ more in the sub-account Coaches, or \$\d+ for half of it\.$/)).toHaveLength(1);
    // Enough now, but nobody is there to sell: nothing went out, and nothing is said.
    hl.money.main = 550;
    hl.part = 0;
    await tick();
    expect(told(/covers no more/)).toEqual([]);
    hl.part = null;
    await tick();
    await tick();
    await tick();
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
    expect(told(/covers no more/)).toHaveLength(1);
    expect(told(/ABC long waits/)).toHaveLength(1);
  });
  it("tells of the wait after a smaller order found nobody and the money went", async () => {
    await begin();
    hl.money.main = 550;
    hl.part = 0;
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    await tick();
    hl.money.main = 200;
    await tick();
    await tick();
    expect(hl.told.filter((x) => /ABC long waits/.test(x))).toHaveLength(1);
    expect(hl.told.filter((x) => /covers no more/.test(x))).toEqual([]);
  });
  it("tells of the smaller trade though the answer to its order was lost", async () => {
    await begin();
    hl.money.main = 550;
    hl.lose = (a) => (a.type === "order" ? "after" : null);
    await put(call({ status: "open", entry: 101, stop: 96, target: 115 }));
    await tick();
    expect(hl.told.filter((x) => /covers no more/.test(x))).toEqual([]);
    await tick();
    await tick();
    const t = await trade();
    expect(hl.told.filter((x) => /covers no more/.test(x))).toEqual([expect.stringContaining(`goes out at $${t.ticket.risk.toFixed(2)} risk, not $${t.hl.full!.toFixed(2)}:`)]);
    expect(t.hl.full).toBeGreaterThan(490);
  });
  it.each([42, 41.5, 41, 40.3, 39])("says how much is missing for all of it and for half, and that much is enough (stop %s)", async (stop) => {
    await begin();
    hl.money.main = 100;
    await put(call({ instrument: "BIG", entry: 49, stop, target: 90 }));
    await tick();
    const [, all, half] = /^needs \$(\d+) more in Coaches, \$(\d+) for half$/.exec((await doc()).waiting![0].cond!)!.map(Number);
    // 70 coins at 49, 495.15 to lose, and 1.5 times 3,430 / 40 to hold them: 623.78 for all.
    if (stop === 42) expect([all, half]).toEqual([524, 231]);
    expect(half).toBeLessThan(0.6 * all);
    expect(hl.told.some((x) => x.includes(`needs $${all} more in the sub-account Coaches, or $${half} for half of it.`))).toBe(true);
    hl.money.main += half;
    await tick();
    const t = await trade();
    expect(t.ticket.risk).toBeGreaterThanOrEqual(t.hl.full! / 2 - 0.01);
  });
  it("waits where whole lots alone would leave less than half", async () => {
    await begin();
    await press("size", { id: "haven-mayne", risk: 50 });
    // Seven coins for the 50, and 34 carries three of them.
    hl.money.main = 34;
    await put(call({ instrument: "BIG", entry: 49, stop: 42, target: 90 }));
    await tick();
    expect(hl.on).toEqual([]);
    expect((await doc()).waiting).toMatchObject([{ id: "t1" }]);
  });
  it("keeps the wider stop of a candle's close on a smaller trade", async () => {
    await begin();
    await put(loma({ invalidation: "H4 close below 90" } as never));
    await tick();
    const full = await trade();
    hl.exchange({ type: "cancel", cancels: hl.on.map((r) => ({ a: 1, o: r.oid })) });
    await store.set("meta", "hlCoach", JSON.stringify({ ...(await doc()), trades: [], decisions: [] }), iso(Date.now()));
    hl.money.main = 300;
    await tick();
    const t = await trade();
    expect(t.ticket.size).toBeLessThan(full.ticket.size);
    expect(t.ticket.size).toBeGreaterThan(full.ticket.size / 2 - 0.01);
    expect(t.stop).toBe(full.stop);
    expect(t.stop).toBeLessThan(90);
    expect(t.soft).toEqual(full.soft);
    expect(t.ticket.risk / t.ticket.size).toBeCloseTo(full.ticket.risk / full.ticket.size, 1);
    expect(hl.rows.filter((r) => r.trig != null && !r.tp).every((r) => r.trig === full.stop)).toBe(true);
  });
  it("makes every part of a zone smaller alike when the money covers no more", async () => {
    await begin();
    // All of it asks for some 284. At the full 200 it is 7.563, then three times 5.042, with the hard stop at 90.
    hl.money.main = 220;
    await put(loma());
    await tick();
    const t = await trade();
    expect(t.ticket.risk).toBeGreaterThan(140);
    expect(t.ticket.risk).toBeLessThan(160);
    const share = t.ticket.size / 7.563;
    expect(t.ticket.rungs!.map((r) => r.entry)).toEqual([99, 98, 97]);
    for (const r of t.ticket.rungs!) expect(r.size / 5.042).toBeCloseTo(share, 2);
    expect(t.stop).toBe(90);
  });
  it("sends nothing new after five full losses in a day", async () => {
    await begin();
    const d = await doc();
    const lost = { id: "x", source: "rp-tims", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 1, stop: 1, target: null, size: 1, risk: 500 }, state: "done", closedAt: Date.now() + 2000, filledAt: 1, pnl: -2500, took: [], sends: [], n: 0, hl: { asset: 1, max: 10 } };
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, trades: [lost] }), iso(Date.now()));
    await put(call());
    await m.coachHlTick(Date.now() + 2000);
    expect((await doc()).waiting![0].cond).toMatch(/nothing new until midnight/);
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
  });
  it("leaves the position with its stop when it is stopped, and takes back what waits", async () => {
    await begin();
    await inNow();
    await put(call({ id: "t2", instrument: "DEF", entry: 49, stop: 47, target: 60 }));
    await tick();
    expect(hl.on.some((r) => r.coin === "DEF")).toBe(true);
    expect((await press("stop")).status).toBe(200);
    await tick();
    await tick();
    expect(hl.on.some((r) => r.coin === "DEF")).toBe(false);
    expect([hl.stops, hl.targets]).toEqual([[96], [115]]);
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
  });
  it("does what the owner presses: his stop and target, half off, close", async () => {
    await begin();
    await inNow();
    const size = hl.pos.ABC.q;
    expect((await press("edit", { id: "t1", stop: 90 })).body.message).toMatch(/nearer/);
    expect((await press("edit", { id: "t1", stop: 99, target: 110 })).status).toBe(200);
    await tick();
    await tick();
    expect([hl.stops, hl.targets]).toEqual([[99], [110]]);
    expect((await press("edit", { id: "t1", stop: null, target: null })).status).toBe(200);
    await tick();
    await tick();
    expect([hl.stops, hl.targets]).toEqual([[96], [115]]);
    expect((await press("cut", { id: "t1", key: "press-one" })).status).toBe(200);
    expect((await press("cut", { id: "t1", key: "press-one" })).status).toBe(200);
    await tick();
    await tick();
    expect(hl.pos.ABC.q).toBeCloseTo(size / 2, 2);
    expect((await press("close", { id: "t1", was: "open" })).status).toBe(200);
    await tick();
    expect(hl.pos).toEqual({});
  });
  it("keeps an order that filled before its cancel got there, with its stop", async () => {
    await begin();
    await put(call());
    await tick();
    expect((await press("close", { id: "t1", was: "resting" })).status).toBe(200);
    hl.move("ABC", 100);
    await tick();
    await tick();
    expect((await trade()).state).toBe("open");
    expect(hl.stops).toEqual([95]);
    expect(hl.told.some((x) => /filled before it could be cancelled/.test(x))).toBe(true);
  });
  it("does not take a trade as closed, or change a thing, when the account cannot be read", async () => {
    await begin();
    await inNow();
    const [t, n] = [await trade(), hl.sent.length];
    hl.fail = "clearinghouseState";
    for (let i = 0; i < 4; i++) await expect(tick()).rejects.toThrow();
    expect(await trade()).toEqual(t);
    expect(hl.sent.length).toBe(n);
  });
  it("sets margin of its own where a market takes no shared one", async () => {
    await begin();
    hl.leverRefused = 1;
    await put(call({ stop: 90 }));
    await tick();
    expect(hl.on).toEqual([]);
    await tick();
    // Shared, all the market gives; on its own, no more than leaves room to the stop.
    expect(hl.sent.filter((a) => a.type === "updateLeverage").map((a) => [a.isCross, a.leverage])).toEqual([[true, 20], [false, 6]]);
    expect(hl.on).toHaveLength(1);
  });
  it("keeps a size for each coach, within bounds, and none for others", async () => {
    await begin();
    expect((await press("size", { id: "rp-tims", risk: 5000 })).status).toBe(409);
    expect((await press("size", { id: "rp-wolf", risk: 100 })).status).toBe(409);
    expect((await press("size", { id: "haven-mayne", risk: 0 })).status).toBe(200);
    expect((await page()).risk).toEqual({ "haven-mayne": 0, "rp-tims": 250, "crypto-ub": 500, "haven-cbs": 300, "haven-loma": 200, "tz-daniel": 200 });
    await put(call());
    await tick();
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
  });
  it("takes a call that has only the time he got in, and one read after it was over is put aside", async () => {
    await begin();
    await put(call({ source: "rp-tims", status: "open", entry: 101, stop: 102.7, side: "short", target: 90, postedAt: undefined, openedAt: iso(Date.now() + 1500) }));
    await put(call({ id: "t2", source: "rp-tims", instrument: "DEF", status: "loss", entry: 50, stop: 49, postedAt: undefined, openedAt: iso(Date.now() + 1500) }));
    await tick();
    expect(hl.pos.ABC.q).toBeLessThan(0);
    expect(hl.pos.DEF).toBeUndefined();
    expect(await why("t2")).toBe("over before it was seen");
  });
  it("shows what an act of the chat's would do, and does nothing until it is pressed", async () => {
    await begin();
    await inNow();
    const desk = await import("../server/propr-desk");
    const n = hl.sent.length;
    expect(await desk.deskCheck({ do: "hl", act: "size", id: "rp-tims", risk: 300 })).toMatchObject({ line: "rp-tims: $300.00 a trade on Hyperliquid, now $250.00", hl: { do: "size", id: "rp-tims", risk: 300 } });
    expect(await desk.deskCheck({ do: "hl", act: "close", id: "t1" })).toMatchObject({ button: "Close trade", hl: { do: "close", id: "t1", was: "open" } });
    await expect(desk.deskCheck({ do: "hl", act: "edit", id: "t1", stop: 90 })).rejects.toThrow(/nearer/);
    await expect(desk.deskCheck({ do: "hl", act: "size", id: "rp-wolf", risk: 250 })).rejects.toThrow(/Traded there/);
    expect(hl.sent.length).toBe(n);
    expect(await m.hlForChat()).toMatchObject({ on: true, running: [{ id: "t1", market: "ABC", stop: 96, target: 115 }] });
    // The key never leaves: not to the page, not to the chat.
    expect(JSON.stringify([await page(), await m.hlForChat(), await doc()])).not.toContain(KEY.slice(2, 40));
  });
  it("pushes a skipped call through at the owner's dollars, once, whoever the coach and whenever he said it", async () => {
    await begin();
    hl.marks.ABC = 97;
    // Seen before it was on, a coach not traded here, price far to the stop.
    await put(call({ status: "open", source: "coach-x", entry: 104, stop: 95, target: 115, postedAt: iso(Date.now() - 3 * 86_400_000) }));
    await tick();
    expect(await trade()).toBeUndefined();
    const key = "1798467978000-press0001";
    expect((await press("take", { id: "t1", key })).body.message).toMatch(/how many dollars/);
    expect((await press("take", { id: "t1", risk: 50, key })).status).toBe(200);
    // Its answer lost, the same press again.
    expect((await press("take", { id: "t1", risk: 50, key })).status).toBe(200);
    expect(hl.sent.filter((a) => a.grouping === "normalTpsl")).toHaveLength(1);
    for (let i = 0; i < 4; i++) await tick();
    const t = await trade();
    expect(t).toMatchObject({ state: "open", stop: 95, forced: { key } });
    expect(t.ticket.risk).toBeGreaterThan(45);
    expect(t.ticket.risk).toBeLessThanOrEqual(50);
    expect(hl.stops).toEqual([95]);
    expect(hl.targets).toEqual([115]);
    expect((await press("take", { id: "t1", risk: 50, key: `${key}b` })).body.message).toMatch(/on already/);
  });
  it("keeps a pushed-through call on whose condition is not met or that is held", async () => {
    await begin();
    await put(call({ entry: 99, triggerPrice: 110, triggerDir: "above", hold: true } as never));
    await tick();
    expect((await doc()).waiting).toHaveLength(1);
    expect((await press("take", { id: "t1", risk: 50, key: "press-0001-aaaa" })).status).toBe(200);
    for (let i = 0; i < 4; i++) await tick();
    expect(await trade()).toMatchObject({ state: "open", stop: 95 });
    expect((await doc()).waiting).toEqual([]);
    expect(hl.stops).toEqual([95]);
  });
  it("says why a push was not sent and leaves the call as it was", async () => {
    await begin();
    hl.marks.ABC = 99;
    await inNow({ entry: 97, stop: 95 });
    const was = (await doc()).decisions;
    expect(was[0]).toMatchObject({ ticket: null });
    let n = 0;
    const take = async (risk = 50) => (await press("take", { id: "t1", risk, key: `press-000${++n}-aaaa` })).body.message;
    expect(await take(5)).toMatch(/Between/);
    hl.marks.ABC = 94;
    expect(await take()).toMatch(/past the stop/);
    hl.marks.ABC = 116;
    expect(await take()).toMatch(/past the target/);
    hl.marks.ABC = 97;
    hl.money = { main: 20, xyz: 0, spot: 0 };
    expect(await take(500)).toMatch(/needs \$\d+ more/);
    hl.money = { main: 20_000, xyz: 5_000, spot: 0 };
    // Nobody at that price: the call is put back.
    hl.part = 0;
    expect(await take()).toMatch(/did not fill/);
    await tick();
    expect((await doc()).trades).toEqual([]);
    expect((await doc()).decisions).toEqual(was);
    hl.part = null;
    await press("stop");
    expect(await take()).toMatch(/is off/);
    expect(hl.pos).toEqual({});
  });
  it("puts back what stood on a call when a push comes to nothing, and sends nothing of its own", async () => {
    await begin();
    hl.marks.ABC = 101;
    await put(call({}));
    for (let i = 0; i < 2; i++) await tick();
    expect(await trade()).toMatchObject({ state: "resting" });
    await press("close", { id: "t1", was: "resting" });
    for (let i = 0; i < 2; i++) await tick();
    const { trades, decisions } = await doc();
    expect(trades[0]).toMatchObject({ state: "done" });
    const orders = () => hl.sent.filter((a: any) => a.grouping === "normalTpsl").length;
    expect(orders()).toBe(1);
    hl.part = 0;
    const key = "press-0001-back";
    expect((await press("take", { id: "t1", risk: 50, key })).body.message).toMatch(/did not fill/);
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades).toEqual(trades);
    expect((await doc()).decisions).toEqual(decisions);
    expect((await press("take", { id: "t1", risk: 50, key })).body.message).toMatch(/too old/);
    expect(orders()).toBe(2);
    hl.part = null;
    hl.refuse = () => "no";
    expect((await press("take", { id: "t1", risk: 50, key: `${key}2` })).body.message).toMatch(/refused/);
    hl.refuse = null;
    for (let i = 0; i < 3; i++) await tick();
    expect((await doc()).trades).toEqual(trades);
    expect((await doc()).decisions).toEqual(decisions);
    expect(orders()).toBe(3);
  });
  it("goes on waiting for a call whose push was refused, and takes it by the rules later", async () => {
    await begin();
    await put(call({ entry: 101, triggerPrice: 103, triggerDir: "above" } as never));
    await tick();
    hl.refuse = () => "no";
    expect((await press("take", { id: "t1", risk: 50, key: "press-0001-wait" })).body.message).toMatch(/refused/);
    hl.refuse = null;
    await tick();
    expect(await trade()).toBeUndefined();
    expect((await doc()).waiting).toHaveLength(1);
    hl.marks.ABC = 103.5;
    await tick();
    hl.marks.ABC = 102;
    for (let i = 0; i < 2; i++) await tick();
    expect(await trade()).toBeDefined();
    expect((await trade()).forced).toBeUndefined();
  });
  it("sends a push with every coach at nothing, and its line says what the money covers", async () => {
    await begin();
    for (const id of Object.keys((await doc()).risk)) await press("size", { id, risk: 0 });
    hl.marks.ABC = 97;
    await put(call({ status: "open", entry: 104, stop: 95 }));
    await tick();
    expect(await trade()).toBeUndefined();
    hl.money = { main: 0, xyz: 0, spot: 0 };
    expect(await m.hlCheck({ do: "hl", act: "take", id: "t1", risk: 500 })).toMatch(/needs \$\d+ more/);
    const risks: number[] = [];
    for (const main of [500, 750, 1000, 1500, 2500, 20_000]) {
      hl.money = { main, xyz: 0, spot: 0 };
      const c = await m.hlCheck({ do: "hl", act: "take", id: "t1", risk: 500 });
      if (typeof c !== "string") risks.push(Number(/risk \$([\d.]+)/.exec(c.line)![1]));
      if (risks.length === 1 && risks[0] < 490) break;
    }
    // Less than asked for, on the line and on the book alike.
    expect(risks[0]).toBeGreaterThan(245);
    expect(risks[0]).toBeLessThan(490);
    expect((await press("take", { id: "t1", risk: 500, key: "press-0001-zero" })).status).toBe(200);
    expect((await trade()).ticket.risk).toBeCloseTo(risks[0], 0);
  });
  it("shows a push before it is pressed", async () => {
    await begin();
    hl.marks.ABC = 97;
    await put(call({ status: "open", entry: 104, stop: 95 }));
    const c = await m.hlCheck({ do: "hl", act: "take", id: "t1", risk: 50 });
    expect(c).toMatchObject({ button: "Take now", hl: { do: "take", id: "t1", risk: 50 } });
    expect((c as any).line).toMatch(/^ABC long [\d.]+ at the market · stop 95 · target 115 · risk \$(49|50)\.\d\d$/);
    expect(hl.sent).toEqual([]);
  });
  it("does not take 'too many requests' for a no: not to a call, not to a stop", async () => {
    await begin();
    hl.busy = () => true;
    await put(call());
    await tick();
    expect(hl.on).toEqual([]);
    hl.busy = (a) => a.type === "order";
    await tick();
    await tick();
    expect((await trade()) ?? null).toMatchObject({ state: "done", how: "it could not be sent" });
    hl.busy = null;
    await tick();
    await tick();
    expect(hl.on.map((r) => r.px)).toEqual([100]);
    // In, with a part filled that has no stop yet: it is not sold for it, and gets one once there is an answer.
    hl.part = 0.4;
    hl.move("ABC", 100);
    hl.busy = (a) => a.type === "order";
    for (let i = 0; i < 6; i++) await tick();
    const q = hl.pos.ABC.q;
    expect(hl.stops).toEqual([]);
    const board = async () => boardOf([hlView(await doc(), true, Date.now())]).accounts[0];
    expect(await board()).toMatchObject({ live: 1, open: 0, unknown: 1 });
    hl.busy = null;
    await tick();
    expect(hl.pos.ABC.q).toBe(q);
    expect(hl.stops).toEqual([95]);
    expect((await board()).unknown).toBe(0);
    expect((await board()).open).toBeCloseTo(q * (5 + 100 * 0.0015), 0);
    expect((await trade()).how).toBeUndefined();
  });
  it("does nothing more once the lock's connection is gone", async () => {
    await begin();
    await put(call());
    hl.onInfo = async (type) => {
      if (type !== "clearinghouseState") return;
      hl.onInfo = null;
      await cutLock();
      await store.set("meta", "hlCoach", JSON.stringify({ ...(await doc()), account: "written meanwhile" }), iso(Date.now()));
    };
    await expect(tick()).rejects.toThrow();
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
    expect((await m.readHl(true))!.account).toBe("written meanwhile");
  });
  it("works a zone in parts, each with its own stop, and takes the rest back at the first sign it is over", async () => {
    await begin();
    await put(loma());
    await tick();
    await tick();
    // A third at the near edge, the rest on toward the far one, and nothing on yet.
    expect(hl.on.map((r) => r.px)).toEqual([100, 99, 98, 97]);
    expect(await trade()).toMatchObject({ state: "resting", rungs: [{}, {}, {}] });
    expect((await trade()).hl.left).toEqual(hl.on.map((r, n) => ({ n, price: r.px, size: r.sz })));
    const all = hl.on.reduce((x, r) => x + r.sz * (r.px - 90), 0);
    expect(all).toBeGreaterThan(190);
    expect(all).toBeLessThanOrEqual(200);
    hl.move("ABC", 100);
    hl.move("ABC", 98.5);
    await tick();
    await tick();
    await tick();
    const q = hl.pos.ABC.q;
    expect(hl.stops).toEqual([90]);
    expect(hl.on.filter((r) => r.trig === 90)[0].sz).toBe(q);
    expect(hl.on.filter((r) => r.trig == null).map((r) => r.px)).toEqual([98, 97]);
    expect(await trade()).toMatchObject({ state: "open", added: 1 });
    expect((await trade()).hl.left!.map((o) => [o.n, o.price])).toEqual([[2, 98], [3, 97]]);
    // At the target: sold whole, and what still waited goes with it.
    hl.move("ABC", 115);
    for (let i = 0; i < 5; i++) await tick();
    expect(hl.pos).toEqual({});
    expect(hl.on).toEqual([]);
    expect(await trade()).toMatchObject({ state: "done", how: "stop or target" });
    // Told again, the same zone is not worked a second time.
    await put(loma({ id: "t2", postedAt: iso(Date.now() - 1) }));
    hl.marks.ABC = 101;
    await store.set("meta", "hlCoach", JSON.stringify({ ...(await doc()), from: (await doc()).from - 60 }), iso(Date.now()));
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "t2", cond: "held: this zone was worked already" }]);
  });
  it("keeps the stop of a part that filled though the first order of its zone was taken off", async () => {
    await begin();
    hl.kids = true;
    await put(loma());
    await tick();
    await tick();
    hl.exchange({ type: "cancel", cancels: [{ a: 1, o: hl.on[0].oid }] });
    hl.move("ABC", 98.5);
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.pos.ABC.q).toBe(5.042);
    expect(hl.stops).toEqual([90]);
    expect(await trade()).toMatchObject({ state: "open" });
    expect(hl.told.filter((x) => /position is on in Coaches/.test(x))).toEqual([]);
  });
  it("does not let a zone wait on once its position is gone, and counts all of it until then", async () => {
    await begin();
    hl.kids = true;
    await put(loma());
    await tick();
    await tick();
    hl.move("ABC", 100);
    await tick();
    const t = await trade();
    expect(t.rest! + t.ticket.size * 10).toBeGreaterThan(190);
    // Sent with stops that wait for their own order: those hold nothing yet.
    expect(hl.on.find((r) => r.trig === 90 && r.sz === hl.pos.ABC.q)).toBeTruthy();
    // The zone is worth about 2,200 with some 200 to lose at its stop. This one asks for 500 and what it takes to hold it.
    Object.assign(hl.money, { main: 1_100 });
    await put(call({ id: "t2", instrument: "DEF", entry: 49, stop: 46.55, target: 60 }));
    await tick();
    // Short by 47 at the full 500: a little less goes out.
    expect((await trade("t2")).ticket.risk).toBeGreaterThan(440);
    expect((await trade("t2")).ticket.risk).toBeLessThan(480);
    hl.move("ABC", 115);
    await tick();
    expect(hl.on.filter((r) => r.trig == null && r.coin === "ABC")).toEqual([]);
  });
  it("counts what still waits of an order that filled in part, and no gain that is still open", async () => {
    await begin();
    await put(call());
    await tick();
    hl.part = 0.1;
    hl.move("ABC", 100);
    hl.part = null;
    Object.assign(hl.money, { main: 1_100 });
    await put(call({ id: "t2", instrument: "DEF", entry: 49, stop: 46.55, target: 60 }));
    await tick();
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "t2" }]);
    expect((await doc()).waiting![0].cond).toMatch(/needs \$\d+ more/);
    // Up a good deal, which the account's own sum has in it.
    hl.part = 0;
    hl.marks.ABC = 112;
    Object.assign(hl.money, { main: 1_100 + hl.pos.ABC.q * 12 });
    await tick();
    expect((await doc()).equity!.crypto).toBeCloseTo(1_100, 0);
  });
  it("closes what has no stop when the venue will not take one for it", async () => {
    await begin();
    await put(loma());
    await tick();
    await tick();
    hl.move("ABC", 100);
    hl.part = 0.5;
    hl.refuse = (o) => (o.t.trigger?.tpsl === "sl" ? "no" : null);
    hl.move("ABC", 99);
    hl.part = null;
    for (let i = 0; i < 30; i++) await tick();
    expect(hl.pos).toEqual({});
    expect((await trade()).how).toBe("its stop was refused");
  });
  it("does not send the rest of a zone when it is started again after a stop", async () => {
    await begin();
    await put(loma({ status: "open", openedAt: iso(Date.now() + 1500) }));
    hl.marks.ABC = 99.9;
    await tick();
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
    await press("stop");
    await tick();
    expect((await press("start")).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.on.filter((r) => r.trig == null)).toEqual([]);
    expect(hl.stops).toEqual([90]);
  });
  it("sends a part of a zone again when it never arrived, and leaves one out that is refused", async () => {
    await begin();
    await put(loma());
    await tick();
    m.setGood(100, 1);
    hl.lose = (a) => (a.orders?.[0]?.p === "99" ? "before" : null);
    await tick();
    expect(hl.on.map((r) => r.px)).toEqual([100]);
    hl.refuse = (o) => (o.p === "98" ? "no" : null);
    await new Promise((r) => setTimeout(r, 150));
    m.setGood(30_000, 1);
    for (let i = 0; i < 4; i++) await tick();
    expect(hl.on.map((r) => r.px)).toEqual([100, 99, 97]);
    expect(new Set(hl.rows.map((r) => r.cloid)).size).toBe(hl.rows.length);
    expect(hl.told.filter((x) => /one of the orders in the zone was refused/.test(x))).toHaveLength(1);
    await press("stop");
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.on).toEqual([]);
    expect(await trade()).toMatchObject({ state: "done", how: "switched off" });
  });
  it("is out when his candle closes beyond the price, not when price touches it", async () => {
    await begin();
    await put(loma({ invalidation: "H4 close below 90" } as never));
    await tick();
    await tick();
    // The stop on the book is the wider one, and what may be lost is told to there.
    expect(hl.rows.filter((r) => r.trig != null && !r.tp).every((r) => r.trig! < 90)).toBe(true);
    expect((await trade()).ticket.risk).toBeGreaterThan(250);
    hl.move("ABC", 100);
    for (let i = 0; i < 2; i++) await tick();
    hl.move("ABC", 89);
    await tick();
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
    const h4 = 4 * 3600_000;
    const end = (Math.floor(Date.now() / h4) + 1) * h4;
    hl.bars.ABC = [{ t: end - h4, c: 89 }];
    ahead = end + 60_000 - Date.now();
    await tick();
    for (let i = 0; i < 5; i++) await tick();
    expect(hl.pos).toEqual({});
    expect(await trade()).toMatchObject({ state: "done", how: "4h close below 90" });
  });
  it("takes half at the first of his two targets and leaves the rest for the last", async () => {
    await begin();
    await put(loma({ entryZone: [100, 99.9], targets: [110, 130], target: 110 } as never));
    await tick();
    await tick();
    hl.move("ABC", 99.8);
    for (let i = 0; i < 4; i++) await tick();
    const q = hl.pos.ABC.q;
    expect(hl.targets).toEqual([130]);
    hl.move("ABC", 111);
    for (let i = 0; i < 20; i++) await tick();
    expect(hl.pos.ABC.q).toBeCloseTo(q / 2, 2);
    expect(hl.targets).toEqual([130]);
    expect(hl.stops[0]).toBeGreaterThan(99);
  });
  it("keeps a Stop pressed while a pass whose lock is gone is still ending", async () => {
    await begin();
    await put(call());
    let pressed: Promise<{ status: number }> | null = null;
    hl.onInfo = async (type) => {
      if (type !== "clearinghouseState") return;
      hl.onInfo = null;
      await cutLock();
      m.setTestWait(50);
      pressed = press("stop");
      await new Promise((r) => setTimeout(r, 150));
    };
    await expect(tick()).rejects.toThrow();
    expect((await pressed!).status).toBe(200);
    expect(hl.sent.filter((a) => a.type === "order")).toEqual([]);
    expect((await doc()).on).toBe(false);
  });
  it("asks again for shared margin after a refusal that is not about it", async () => {
    await begin();
    const real = hl.exchange.bind(hl);
    let n = 0;
    hl.exchange = (a: any) => (a.type === "updateLeverage" && !n++ ? { status: "err", response: "Internal error, try again" } : real(a));
    await put(call());
    await tick();
    expect((await doc()).waiting).toMatchObject([{ id: "t1", cond: expect.stringMatching(/Internal error/) }]);
    await tick();
    expect(hl.sent.filter((a) => a.type === "updateLeverage").map((a) => a.isCross)).toEqual([true, true]);
    expect(hl.on).toHaveLength(1);
  });
  it("leaves a position the owner opened there by hand, and takes the coach's order back", async () => {
    await begin();
    await put(call());
    await tick();
    hl.pos.ABC = { q: 7, px: 101 };
    await tick();
    await tick();
    expect(hl.pos.ABC.q).toBe(7);
    expect(hl.on).toEqual([]);
    expect(await trade()).toMatchObject({ state: "done", how: "a position of yours is on" });
    await put(call({ status: "closed" }));
    await tick();
    expect(hl.pos.ABC.q).toBe(7);
  });
  it("leaves the stop and target of such a position too, beside one order or a zone", async () => {
    await begin();
    for (const [i, c] of [call(), loma({ id: "t2", postedAt: iso(Date.now() + 1500) })].entries()) {
      await put(c);
      await tick();
      if (i) await tick();
      hl.pos.ABC = { q: 7, px: 101 };
      const mine = (trig: number, tp: boolean) => ({ oid: 9000 + i * 10 + trig, coin: "ABC", buy: false, px: trig, sz: 7, left: 7, reduce: true, trig, tp, status: "open" });
      hl.rows.push(mine(97, false), mine(120, true));
      for (let k = 0; k < 4; k++) await tick();
      expect(hl.on.map((r) => r.trig)).toEqual([97, 120]);
      expect(await trade(c.id)).toMatchObject({ state: "done", how: "a position of yours is on" });
      delete hl.pos.ABC;
      for (const r of hl.rows) r.status = "canceled";
      await put({ ...c, status: "closed" });
    }
  });
  it("gives an order that filled in part a stop for what filled, whatever waits with the rest", async () => {
    await begin();
    hl.kids = true;
    await put(call());
    await tick();
    hl.part = 0.3;
    hl.move("ABC", 100);
    hl.part = null;
    hl.marks.ABC = 101;
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.stops).toEqual([95]);
    expect(hl.on.find((r) => r.trig === 95)!.sz).toBe(hl.pos.ABC.q);
    // The rest taken back: nothing of it stays behind.
    await press("stop");
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.on.filter((r) => r.trig === 95)).toHaveLength(1);
    expect(hl.on.filter((r) => r.trig == null)).toEqual([]);
  });
  it("asks for a part by name when it filled as the account was being read", async () => {
    await begin();
    await put(loma());
    await tick();
    await tick();
    hl.exchange({ type: "cancel", cancels: [{ a: 1, o: hl.on[0].oid }] });
    hl.onInfo = (type) => {
      if (type !== "clearinghouseState") return;
      hl.onInfo = null;
      hl.move("ABC", 98.5);
    };
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.stops).toEqual([90]);
    expect((await trade()).state).toBe("open");
  });
  it("puts the stop back where it stood when the coach's new one is refused with some of it held by nothing", async () => {
    await begin();
    await put(loma());
    await tick();
    await tick();
    hl.move("ABC", 100);
    await tick();
    hl.refuse = (o) => (o.t.trigger?.triggerPx === "94" ? "no" : null);
    hl.part = 0.5;
    hl.move("ABC", 99);
    hl.part = null;
    hl.marks.ABC = 99.5;
    await put(loma({ stops: [{ at: iso(Date.now() + 3000), price: 94 }], events: [{ kind: "stop", at: iso(Date.now() + 3000), price: 94, text: "stop to 94" }] } as never));
    for (let i = 0; i < 20; i++) await tick();
    expect(hl.sent.some((a) => a.orders?.[0]?.t.trigger?.triggerPx === "94")).toBe(true);
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
    expect(new Set(hl.stops)).toEqual(new Set([90]));
    expect(hl.on.some((r) => r.trig === 90 && r.sz === hl.pos.ABC.q)).toBe(true);
  });
  it("ends a two-step plan at its stop once price went through its entry, taken or not", async () => {
    await begin();
    hl.pos.ABC = { q: 1, px: 100 };
    hl.marks.ABC = 97;
    await put(call({ source: "tz-daniel", firstPrice: 98, firstDir: "below" } as never));
    await tick();
    hl.marks.ABC = 100.5;
    await tick();
    hl.marks.ABC = 94;
    await tick();
    expect(await why()).toBe("price is past the stop");
  });
  it("counts no open gain where all is one balance", async () => {
    hl.mode = "unifiedAccount";
    Object.assign(hl.money, { main: 0, xyz: 0, spot: 5_000 });
    await begin();
    await inNow();
    hl.marks.ABC = 108;
    await tick();
    const { equity } = await doc();
    expect(equity!.crypto).toBe(5_000);
    expect(equity!.total).toBeGreaterThan(5_100);
  });
  it("takes a stop set in Hyperliquid's app before the fill was seen here", async () => {
    await begin();
    await put(call());
    await tick();
    hl.move("ABC", 100);
    const q = hl.pos.ABC.q;
    hl.rows.push({ oid: 9001, coin: "ABC", buy: false, px: 98, sz: q, left: q, reduce: true, trig: 98, tp: false, status: "open" });
    await tick();
    await tick();
    expect(hl.stops).toEqual([98]);
    // A target of his alone may be set then, also where his stop stands farther than the trade's.
    expect((await press("edit", { id: "t1", target: 120 })).status).toBe(200);
  });
  it("forgets why an order was to go once that no longer holds", async () => {
    await begin();
    await put(call());
    await tick();
    await put(call({ entry: 99 }));
    hl.busy = (a) => a.type === "cancel";
    await tick();
    hl.busy = null;
    await put(call());
    await tick();
    hl.move("ABC", 100);
    for (let i = 0; i < 3; i++) await tick();
    expect(await trade()).toMatchObject({ state: "open" });
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
  });
  it("keeps what filled as it was stopped, with its stop", async () => {
    await begin();
    await put(call());
    await tick();
    hl.part = 0.5;
    await press("stop");
    hl.busy = (a) => (a.type === "cancel" ? (hl.move("ABC", 100), true) : false);
    await tick();
    hl.busy = null;
    for (let i = 0; i < 3; i++) await tick();
    expect(hl.pos.ABC.q).toBeGreaterThan(0);
    expect(hl.stops).toEqual([95]);
    expect(hl.on.filter((r) => r.trig == null)).toEqual([]);
  });
  it("gives up a stop the venue refuses while another holds, and says which one stands", async () => {
    await begin();
    await inNow();
    hl.refuse = (o) => (o.t.trigger?.triggerPx === "99" ? "bad price" : null);
    await press("edit", { id: "t1", stop: 99 });
    for (let i = 0; i < 8; i++) await tick();
    expect(hl.sent.filter((a) => a.orders?.[0]?.t.trigger?.triggerPx === "99")).toHaveLength(3);
    expect(hl.stops).toEqual([96]);
    expect((await trade()).mine?.stop).toBeUndefined();
    expect(hl.told.filter((x) => /It stays at 96/.test(x))).toHaveLength(1);
  });
  it("leaves a waiting call that is read after price was at its entry and its stop", async () => {
    await begin();
    const d = await doc();
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, from: d.from - 86_400 }), iso(Date.now()));
    const q = 900_000;
    const at = Math.floor(Date.now() / q) * q - 12 * q;
    hl.bars.ABC = Array.from({ length: 14 }, (_, i) => ({ t: at + i * q, c: 101, l: i === 5 ? 93 : 100.5 }));
    await put(call({ postedAt: iso(at + 60_000) }));
    await tick();
    expect(await why()).toBe("price has been to the stop");
    expect(hl.on).toEqual([]);
  });
  it("does not pass a test that left something on, clears it with the next, and starts only with a key and money", async () => {
    hl.refuse = (o) => (o.a >= 100_000 && o.r && !o.t.trigger ? "closed" : null);
    expect((await press("test")).body.message).toMatch(/xyz:GOLD is still on the account/);
    expect((await press("start")).status).toBe(409);
    hl.refuse = null;
    expect((await press("test")).body).toEqual({ ok: true });
    expect(hl.pos).toEqual({});
    const { agent } = hl;
    hl.agent = `0x${"9".repeat(40)}`;
    expect((await press("start")).body.message).toMatch(/no longer knows/);
    hl.agent = agent;
    Object.assign(hl.money, { main: 0, xyz: 0 });
    expect((await press("start")).body.message).toMatch(/no money/);
  });
  it("takes the rest of an entry back once what had filled was sold", async () => {
    await begin();
    await put(call());
    await tick();
    hl.part = 0.4;
    hl.move("ABC", 100);
    await tick();
    hl.part = null;
    delete hl.pos.ABC;
    hl.marks.ABC = 101;
    await tick();
    expect(hl.on.filter((r) => !r.reduce)).toEqual([]);
  });
  it("lists what the owner opened there himself, and leaves it alone", async () => {
    await begin();
    hl.pos.DEF = { q: 0.5, px: 50 };
    hl.rows.push({ oid: 9_999, coin: "DEF", buy: false, px: 45, sz: 0.5, left: 0.5, reduce: true, trig: 45, tp: false, status: "open" } as never);
    await inNow();
    const d = await doc();
    expect(d.own).toMatchObject([{ coin: "DEF", side: "long", entry: 50, qty: 0.5, stop: 45, first: 45 }]);
    expect((await page()).own).toEqual(d.own);
    expect(d.trades.map((t) => [t.id, t.state])).toEqual([["t1", "open"]]);
    // Whatever that list says, nothing sent is about it.
    await store.set("meta", "hlCoach", JSON.stringify({ ...d, own: [{ ...d.own![0], coin: "ABC", side: "long", ref: "x" }] }), iso(Date.now()));
    hl.sent = [];
    await tick();
    expect(hl.sent).toEqual([]);
    expect(hl.pos.DEF).toEqual({ q: 0.5, px: 50 });
    expect((await doc()).own).toMatchObject([{ coin: "DEF" }]);
  });
});
