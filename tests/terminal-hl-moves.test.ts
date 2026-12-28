import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";

/**
 * Moving, pausing and putting back Hyperliquid orders from the Terminal, against a stub venue and a real
 * database. What must never happen: a second order where the first already filled, a wider stop that risks
 * more dollars, or a running stop moved to where it triggers at once.
 */
const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const ACCOUNT = "HL moves test";
const WALLET = "0x00000000000000000000000000000000000b0b01";
const AGENT_KEY = "0x" + "22".repeat(32);

interface Order {
  coin: string;
  oid: number;
  side: "B" | "A";
  limitPx: string;
  sz: string;
  isTrigger: boolean;
  triggerPx: string;
  orderType: string;
  reduceOnly: boolean;
  isPositionTpsl: boolean;
  timestamp: number;
  children: Order[];
}
let book: Order[] = [];
let positions: { coin: string; szi: string; entryPx: string }[] = [];
let nextOid = 5000;
/** How often the orders were asked for, and what holds an answer back. */
let bookReads = 0;
let slow: Promise<void> | null = null;
let mid = 100_000;
const exchanged: any[] = [];
/** How the next order's answer goes missing after the venue has it: the connection cut, or a gateway's 502. */
let lose: "cut" | "502" | null = null;
/** Whether that order rests on the book, or filled at once and is not there. */
let rests = false;

const asOrder = (w: any, oid: number): Order => ({
  coin: "BTC",
  oid,
  side: w.b ? "B" : "A",
  limitPx: w.p,
  sz: w.s,
  isTrigger: "trigger" in w.t,
  triggerPx: "trigger" in w.t ? w.t.trigger.triggerPx : "0.0",
  orderType: "trigger" in w.t ? (w.t.trigger.tpsl === "sl" ? "Stop Market" : "Take Profit Market") : "Limit",
  reduceOnly: w.r,
  isPositionTpsl: false,
  timestamp: Date.now(),
  children: [],
});

function startVenue(): Promise<string> {
  const venue: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const b = JSON.parse(body || "{}");
      const json = (x: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(x));
      };
      if (req.url === "/info") {
        if (b.type === "allMids") return json({ BTC: String(mid) });
        if (b.type === "meta") return json({ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "ETH", szDecimals: 4, maxLeverage: 25 }, { name: "SOL", szDecimals: 2, maxLeverage: 20 }] });
        if (b.type === "frontendOpenOrders") {
          bookReads++;
          const now = [...book];
          return void (slow ?? Promise.resolve()).then(() => json(now));
        }
        if (b.type === "clearinghouseState") return json({ assetPositions: positions.map((p) => ({ position: { ...p, leverage: { value: 10 }, unrealizedPnl: "0", liquidationPx: null } })) });
        if (/^userFills/.test(b.type)) return json(fills);
        return json([]);
      }
      if (req.url === "/exchange") {
        const a = b.action;
        exchanged.push(a);
        if (a.type === "order") {
          const [entry, ...exits] = a.orders;
          const o = asOrder(entry, nextOid++);
          o.children = exits.map((w: any) => asOrder(w, nextOid++));
          if (!lose || rests) book.push(o);
          if (lose === "cut") return void req.socket.destroy();
          if (lose === "502") {
            res.statusCode = 502;
            return res.end("<html>Bad gateway</html>");
          }
          return json({ status: "ok", response: { type: "order", data: { statuses: a.orders.map((_: any, i: number) => (i === 0 ? { resting: { oid: o.oid } } : "waitingForTrigger")) } } });
        }
        if (a.type === "cancel") {
          for (const c of a.cancels) book = book.filter((o) => o.oid !== c.o);
          return json({ status: "ok", response: { type: "cancel", data: { statuses: a.cancels.map(() => "success") } } });
        }
        if (a.type === "batchModify") {
          return json({ status: "ok", response: { type: "order", data: { statuses: a.modifies.map((m: any) => ({ resting: { oid: m.oid } })) } } });
        }
        return json({ status: "err", response: `no ${a.type} here` });
      }
      res.statusCode = 404;
      res.end();
    });
  });
  return new Promise((r) => venue.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(venue.address() as any).port}`)));
}

let fills: any[] = [];

describe.skipIf(!DB)("Terminal moves on Hyperliquid", () => {
  let userId = 0;
  let store: any;
  let hl: typeof import("../server/terminal-hl");

  beforeAll(async () => {
    process.env.HYPERLIQUID_BASE = await startVenue();
    process.env.SESSION_SECRET ??= `test-${stamp}-session-secret-long-enough`;
    const { initSchema, accounts, storageFor, setHlAgentKey } = await import("../server/storage");
    await initSchema();
    const acct = await accounts.create({ googleSub: `moves-${stamp}`, email: `moves-${stamp}@x.test` });
    userId = acct.id;
    store = storageFor(userId);
    // Not tracked: the tests write the journal as the tracker would, so a pass cannot change it under them.
    const settings = await store.upsertAccountSettings({ name: ACCOUNT, feeMode: "percent", makerFee: 0.015, takerFee: 0.045, wallet: WALLET });
    const { seal } = await import("../server/secrets");
    await setHlAgentKey(settings.id, seal(AGENT_KEY));
    hl = await import("../server/terminal-hl");
  });

  beforeEach(() => {
    book = [];
    positions = [];
    fills = [];
    mid = 100_000;
    lose = null;
    rests = false;
  });

  /** A long resting on the stub book, risking $100, with its waiting trade as the tracker writes it. */
  async function waiting(entry = 95_000, stop = 94_000) {
    const { hlPendingKey } = await import("../shared/hyperliquid");
    const sent = await hl.sendPlanFor(userId, { account: ACCOUNT, coin: "BTC", long: true, entry, stop, target: null, risk: 100 });
    const t = await store.createTrade({ symbol: "BTC", direction: "long", size: sent.size, sizeUnit: "base", pointValue: 1, entryPrice: sent.entry, initialStop: sent.stop, entryTime: new Date().toISOString(), status: "pending", account: ACCOUNT, externalId: hlPendingKey(ACCOUNT, sent.oid) } as any);
    return { t, oid: sent.oid };
  }
  const refused = async (p: Promise<unknown>, status: number) => {
    const err: any = await p.then(() => null, (e) => e);
    expect(err?.status).toBe(status);
    return err;
  };

  it("does not send a second order when the first filled before the journal knew", async () => {
    const { t } = await waiting();
    book = []; // filled at the venue; the tracker has not run yet, so the journal still says waiting
    const sent = exchanged.length;
    await refused(hl.moveFor(userId, t.id, { entry: 96_000 }), 409);
    expect(exchanged.length).toBe(sent);
    const after = await store.getTrade(t.id);
    expect(after.pausedAt ?? null).toBeNull();
    expect(after.entryPrice).toBe(95_000);
  });

  it("shows the orders just read without asking again, and never ones from before an order was sent", async () => {
    const { shownOpenOrders, fetchFrontendOpenOrders } = await import("../server/hyperliquid");
    const shown = async () => (await shownOpenOrders(WALLET)).length;
    // Longer than the venue may take to list what it has just accepted.
    const settle = () => new Promise((r) => setTimeout(r, 2_050));
    await settle();
    await fetchFrontendOpenOrders(WALLET);
    bookReads = 0;
    expect(await shown()).toBe(0);
    expect(bookReads).toBe(0);
    await waiting();
    expect(await shown()).toBe(1);
    // Read so soon after, it may still miss the order: asked for anew the next time, until it can be relied on.
    bookReads = 0;
    await shown();
    expect(bookReads).toBe(1);
    await settle();
    // An answer on its way while another order is sent does not have that order.
    let free = () => {};
    slow = new Promise((r) => (free = r));
    bookReads = 0;
    const late = fetchFrontendOpenOrders(WALLET);
    while (bookReads < 1) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 50));
    slow = null;
    await waiting(90_000, 89_000);
    free();
    expect(await late).toHaveLength(1);
    await settle();
    expect(await shown()).toBe(2);
    // Past its time it is asked for again.
    bookReads = 0;
    await shownOpenOrders(WALLET, null, 0);
    expect(bookReads).toBe(1);
  }, 20_000);

  it("does not pause an order that is no longer on the book, so a resume cannot send it again", async () => {
    const { t } = await waiting();
    book = [];
    await refused(hl.pauseFor(userId, t.id), 409);
    expect((await store.getTrade(t.id)).pausedAt ?? null).toBeNull();
    await refused(hl.resumeFor(userId, t.id), 400);
  });

  it("says an order had already filled instead of marking its trade cancelled", async () => {
    const { t, oid } = await waiting();
    book = [];
    fills = [{ coin: "BTC", px: "95000", sz: "0.1", side: "B", time: Date.now(), oid, tid: 1, dir: "Open Long", closedPnl: "0", fee: "0", hash: "0x", startPosition: "0", crossed: false }];
    const err = await refused(hl.cancelFor(userId, t.id), 409);
    expect(err.message).toMatch(/already filled/);
    expect((await store.getTrade(t.id)).status).not.toBe("cancelled");
  });

  it("cancels a resting order, a paused one, and one the venue pulled unfilled", async () => {
    const resting = await waiting();
    await hl.cancelFor(userId, resting.t.id);
    expect(book).toEqual([]);
    expect((await store.getTrade(resting.t.id)).status).toBe("cancelled");
    const paused = await waiting();
    await hl.pauseFor(userId, paused.t.id);
    await hl.cancelFor(userId, paused.t.id);
    expect((await store.getTrade(paused.t.id)).status).toBe("cancelled");
    const pulled = await waiting();
    book = [];
    await hl.cancelFor(userId, pulled.t.id);
    expect((await store.getTrade(pulled.t.id)).status).toBe("cancelled");
  });

  it("sizes a wider stop down to the same dollars at risk", async () => {
    const { t } = await waiting(95_000, 94_000);
    expect(Number(t.size)).toBeCloseTo(0.1, 8);
    const out: any = await hl.moveFor(userId, t.id, { stop: 90_000 });
    expect(out.size).toBeCloseTo(0.02, 8);
    expect(out.risk).toBeLessThanOrEqual(100);
    const placed = exchanged.at(-1);
    expect(placed.type).toBe("order");
    expect(placed.orders.map((o: any) => o.s)).toEqual(["0.02", "0.02"]);
    const after = await store.getTrade(t.id);
    expect(after.size).toBeCloseTo(0.02, 8);
    expect(after.riskAmount).toBeCloseTo(100, 6);
    expect(book.length).toBe(1);
  });

  it("moves entry and stop together in one cancel and one order, checked against the new entry", async () => {
    const { t } = await waiting(95_000, 94_000);
    const sent = exchanged.length;
    const out: any = await hl.moveFor(userId, t.id, { entry: 97_000, stop: 96_000 });
    expect(exchanged.slice(sent).map((a) => a.type)).toEqual(["cancel", "order"]);
    expect(out.size).toBeCloseTo(0.1, 8);
    const after = await store.getTrade(t.id);
    expect([after.entryPrice, after.initialStop]).toEqual([97_000, 96_000]);
    expect(book.map((o) => o.limitPx)).toEqual(["97000"]);
  });

  it("puts a paused order back at the size it had", async () => {
    const { t } = await waiting(95_000, 94_000);
    await hl.pauseFor(userId, t.id);
    expect(book.length).toBe(0);
    const out: any = await hl.resumeFor(userId, t.id);
    expect(out.size).toBeCloseTo(0.1, 8);
    expect(book.map((o) => o.sz)).toEqual(["0.1"]);
  });

  it("refuses to move a running stop or target to where it triggers at once", async () => {
    positions = [{ coin: "BTC", szi: "0.1", entryPx: "95000" }];
    const t = await store.createTrade({ symbol: "BTC", direction: "long", size: 0.1, sizeUnit: "base", pointValue: 1, entryPrice: 95_000, initialStop: 94_000, entryTime: new Date().toISOString(), status: "open", account: ACCOUNT } as any);
    const sent = exchanged.length;
    await refused(hl.moveFor(userId, t.id, { stop: 100_500 }), 400);
    await refused(hl.moveFor(userId, t.id, { target: 99_000 }), 400);
    expect(exchanged.length).toBe(sent);
    const ok: any = await hl.moveFor(userId, t.id, { stop: 98_000, target: 105_000 });
    expect([ok.stop, ok.target]).toEqual([98_000, 105_000]);
    expect(exchanged.slice(sent).map((a) => a.orders?.[0]?.t?.trigger?.tpsl)).toEqual(["sl", "tp"]);
  });

  // Each on its own market: a send without an answer blocks its market for two minutes.
  it.each([
    ["the connection is cut", "cut", "ETH"],
    ["a gateway answers 502", "502", "SOL"],
  ] as const)("does not send twice when %s after the venue took the order", async (_what, how, coin) => {
    const plan = { account: ACCOUNT, coin, long: true, entry: 100, stop: 90, target: null, risk: 100 };
    const sent = exchanged.length;
    lose = how;
    const err = await refused(hl.sendPlanFor(userId, plan), 504);
    expect(err.message).toMatch(/may have filled/);
    lose = null;
    await refused(hl.sendPlanFor(userId, plan), 409);
    expect(exchanged.length).toBe(sent + 1);
  });

  it("finds the order on the book when only its answer was lost", async () => {
    lose = "cut";
    rests = true;
    const sent = exchanged.length;
    const out = await hl.sendPlanFor(userId, { account: ACCOUNT, coin: "BTC", long: true, entry: 95_000, stop: 94_000, target: null, risk: 100 });
    expect(out.oid).toBe(book[0].oid);
    expect(exchanged.length).toBe(sent + 1);
  });
});
