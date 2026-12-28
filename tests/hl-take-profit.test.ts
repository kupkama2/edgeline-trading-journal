import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { hlCloseOrder } from "../shared/hl-orders";
import { splitTakeProfits, type HlOpenOrder } from "../shared/hyperliquid";

/*
 * Taking profit on an open Hyperliquid position, against a stub venue: a share closed at market, partial
 * take-profits added, changed and removed, and the master target that takes the rest left alone by them.
 */

const sent: any[] = [];
let answer: (action: any) => any = () => ({ type: "order", data: { statuses: [{ resting: { oid: 900 } }] } });
let book: HlOpenOrder[] = [];
let szi = 1;

vi.mock("../server/hl-trade", () => ({
  HlNoAnswerError: class extends Error {},
  hlAgentApproved: async () => ({ ok: true, address: "0x", validUntil: null }),
  hlMarket: async (coin: string) => ({ coin, asset: 0, szDecimals: 5 }),
  hlExchange: async (_key: string, action: unknown) => {
    sent.push(action);
    return answer(action);
  },
}));
vi.mock("../server/hyperliquid", () => ({
  fetchAllMids: async () => ({ BTC: 50000 }),
  fetchAllMidsNow: async () => ({ BTC: 50000 }),
  fetchClearinghouseState: async () => (szi ? [{ coin: "BTC", szi, entryPx: 48000 }] : []),
  fetchFrontendOpenOrders: async () => book,
  shownOpenOrders: async () => book,
  fetchUserFills: async () => [],
  fetchUserFillsSince: async () => [],
}));
vi.mock("../server/secrets", () => ({ open: (x: string) => (x === "sealed" ? "0xkey" : null), seal: (x: string) => x }));
vi.mock("../server/tracker", () => ({ trackUser: async () => undefined }));
const logs: any[] = [];
const trade = { id: 7, account: "Main", status: "open", direction: "long", symbol: "BTC", entryPrice: 48000, size: 1, externalId: null } as any;
const store = {
  getTrade: async (id: number) => (id === trade.id ? trade : undefined),
  listAccountSettings: async () => [{ name: "Main", wallet: "0xwallet", hlAgentKey: "sealed" }],
  logTerminal: async (row: any) => void logs.push(row),
};
vi.mock("../server/storage", () => ({ storageFor: () => store, setHlAgentKey: async () => undefined }));

const { registerTerminalHlRoutes } = await import("../server/terminal-hl");

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.userId = 1;
    next();
  });
  registerTerminalHlRoutes(app);
  await new Promise<void>((r) => (server = app.listen(0, () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server?.close());

const tp = (oid: number, px: number, sz: number, extra: Partial<HlOpenOrder> = {}): HlOpenOrder => ({
  coin: "BTC", oid, side: "A", limitPx: px, sz, isTrigger: true, triggerPx: px, orderType: "Take Profit Market", reduceOnly: true, isPositionTpsl: false, timestamp: oid, ...extra,
});
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}/api/terminal/hl/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  sent.length = 0;
  logs.length = 0;
  szi = 1;
  book = [tp(1, 55000, 1), tp(2, 52000, 0.25), { ...tp(3, 45000, 1), orderType: "Stop Market" }, tp(4, 46000, 0.3, { side: "B" })];
  answer = () => ({ type: "order", data: { statuses: [{ resting: { oid: 900 } }] } });
});

describe("the master and the partials", () => {
  it("tells the one that takes the rest from the parts", () => {
    const { master, partials } = splitTakeProfits(book, "BTC", true, 1);
    expect(master.map((o) => o.oid)).toEqual([1]);
    expect(partials.map((o) => o.oid)).toEqual([2]);
  });
  it("counts a whole-position order as the master whatever its size", () => {
    const { master } = splitTakeProfits([tp(5, 55000, 0, { isPositionTpsl: true })], "BTC", true, 1);
    expect(master.map((o) => o.oid)).toEqual([5]);
  });
  it("closes at market past the mid, reduce-only", () => {
    expect(hlCloseOrder(0, true, 0.5, 50000, 5)).toEqual({ a: 0, b: false, p: "47500", s: "0.5", r: true, t: { limit: { tif: "Ioc" } } });
    expect(hlCloseOrder(0, false, 0.5, 50000, 5).p).toBe("52500");
  });
});

describe("over the routes", () => {
  it("lists the master and each partial with its share of the size now", async () => {
    const r = await (await fetch(`${base}/api/terminal/hl/exits?account=Main&coin=BTC`)).json();
    expect(r).toEqual({ long: true, size: 1, master: 55000, partials: [{ oid: 2, price: 52000, size: 0.25, pct: 25 }], stops: [] });
  });

  it("adds a partial as a share of the position as opened, leaving the master the rest", async () => {
    // Opened at 1, 0.8 on now: half of what was opened is 0.5, not half of what is left.
    szi = 0.8;
    const r = await post("tp", { tradeId: 7, price: 53000, pct: 50, confirm: true });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "order", grouping: "na", orders: [{ b: false, p: "53000", s: "0.5", r: true, t: { trigger: { tpsl: "tp", triggerPx: "53000" } } }] });
    expect(logs.find((l) => l.action === "trade-changed")?.request).toContain('"kind":"tp 50%"');
  });

  it("refuses a partial that would leave the main target nothing", async () => {
    // 0.25 already on a partial, 0.8 held: another 60% of the 1 opened is all of it.
    szi = 0.8;
    const r = await post("tp", { tradeId: 7, price: 53000, pct: 60, confirm: true });
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("refuses a partial take-profit or stop on a ladder, new or changed, and sends nothing", async () => {
    trade.setId = "set:a";
    try {
      const all = [
        await post("tp", { tradeId: 7, price: 53000, pct: 25, confirm: true }),
        await post("tp", { tradeId: 7, oid: 2, price: 51000, pct: 40, confirm: true }),
        await post("sl", { tradeId: 7, price: 47000, pct: 25, confirm: true }),
      ];
      for (const r of all) {
        expect(r.status).toBe(400);
        expect(r.body.message).toMatch(/one stop and one target/);
      }
      expect(sent).toHaveLength(0);
    } finally {
      delete trade.setId;
    }
  });

  it("changes a partial in place", async () => {
    const r = await post("tp", { tradeId: 7, oid: 2, price: 51000, pct: 40, confirm: true });
    expect(r.status).toBe(200);
    expect(sent[0]).toMatchObject({ type: "batchModify", modifies: [{ oid: 2, order: { p: "51000", s: "0.4" } }] });
  });

  it("refuses a partial price already passed", async () => {
    const r = await post("tp", { tradeId: 7, price: 49000, pct: 50, confirm: true });
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("takes a partial off, and never the master", async () => {
    expect((await post("tp-cancel", { tradeId: 7, oid: 1, confirm: true })).status).toBe(404);
    const r = await post("tp-cancel", { tradeId: 7, oid: 2, confirm: true });
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ type: "cancel", cancels: [{ a: 0, o: 2 }] }]);
  });

  it("closes a share at market, and all of it at 100", async () => {
    answer = () => ({ type: "order", data: { statuses: [{ filled: { oid: 901, avgPx: "49990", totalSz: "0.25" } }] } });
    const r = await post("close", { tradeId: 7, pct: 25, confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ size: 0.25, price: 49990 });
    expect(sent[0]).toMatchObject({ grouping: "na", orders: [{ b: false, s: "0.25", r: true, t: { limit: { tif: "Ioc" } } }] });
    sent.length = 0;
    await post("close", { tradeId: 7, pct: 100, confirm: true });
    expect(sent[0].orders[0].s).toBe("1");
  });

  it("says so when a market close did not fill", async () => {
    answer = () => ({ type: "order", data: { statuses: [{ error: "Order could not immediately match against any resting orders." }] } });
    const r = await post("close", { tradeId: 7, pct: 50, confirm: true });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/could not immediately match/);
  });

  it("moves the master target only, not the partials", async () => {
    answer = () => ({ type: "order", data: { statuses: [{ resting: { oid: 902 } }] } });
    const r = await post("move", { tradeId: 7, kind: "target", price: 56000, confirm: true });
    expect(r.status).toBe(200);
    expect(sent[0]).toMatchObject({ type: "batchModify", modifies: [{ oid: 1 }] });
    expect(sent[0].modifies).toHaveLength(1);
  });

  it("needs the confirm", async () => {
    expect((await post("close", { tradeId: 7, pct: 50 })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});
