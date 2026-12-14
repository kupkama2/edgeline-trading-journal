import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { HlOpenOrder } from "../shared/hyperliquid";

/* Entries spread across a zone, against a stub venue: previewed at the venue's rounding, then sent one by one. */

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
  listTrades: async () => [],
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

const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}/api/terminal/hl/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};


const zone = { account: "Main", coin: "BTC", long: false, lo: 50000, hi: 52000, stop: 53000, target: 46000, bits: 3, risk: 300 };

describe("entries spread across a zone", () => {
  it("previews each bit, all with the same stop, their losses adding up to the risk", async () => {
    const r = await post("ladder-preview", { ...zone, mode: "equal" });
    expect(r.status).toBe(200);
    expect(r.body.problems).toEqual([]);
    expect(r.body.bits.map((b: any) => b.entry)).toEqual([50000, 51000, 52000]);
    expect(r.body.bits.every((b: any) => b.stop === 53000 && b.target === 46000)).toBe(true);
    expect(Math.abs(r.body.loss - 300)).toBeLessThan(1);
  });
  it("sends nothing without the confirm, then places every bit as its own order", async () => {
    sent.length = 0;
    expect((await post("ladder-send", { ...zone, mode: "skewed" })).status).toBe(400);
    expect(sent).toHaveLength(0);
    const r = await post("ladder-send", { ...zone, mode: "skewed", confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ of: 3, failed: null });
    expect(r.body.sent.map((b: any) => b.entry)).toEqual([50000, 51000, 52000]);
    // Skewed: the most at the best price, nearest the stop.
    expect(r.body.sent[2].size).toBeGreaterThan(r.body.sent[0].size);
    const orders = sent.filter((a) => a.type === "order");
    expect(orders).toHaveLength(3);
  });
  it("asked to, tells each order as it is placed, then the answer", async () => {
    const r = await fetch(`${base}/api/terminal/hl/ladder-send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...zone, mode: "equal", confirm: true, stream: true }) });
    const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.slice(0, 4)).toEqual([0, 1, 2, 3].map((placed) => ({ placed, of: 3 })));
    expect(lines[4]).toMatchObject({ done: true, of: 3, failed: null });
    expect(lines[4].sent).toHaveLength(3);
  });
  it("refuses a stop inside the zone", async () => {
    const r = await post("ladder-preview", { ...zone, stop: 51000, mode: "equal" });
    expect(r.body.problems[0]).toMatch(/above the whole zone/);
  });
});
