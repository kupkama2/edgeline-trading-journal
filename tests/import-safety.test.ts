import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";

/**
 * Writing many trades safely: an import goes in whole or not at all, and the
 * same rows sent twice are not written twice; a trade logged in dollars is put
 * in coins once, its fills with it; and one venue id belongs to one live trade.
 */
const DB = process.env.DATABASE_URL;

describe.skipIf(!DB)("writing trades safely", () => {
  let server: Server;
  let base: string;
  let store: import("../server/storage").DatabaseStorage;

  beforeAll(async () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    const { registerRoutes } = await import("../server/routes");
    await initSchema({ force: true });
    const account = await accounts.create({ googleSub: `imp-${stamp}`, email: `imp-${stamp}@x.test` });
    store = storageFor(account.id);
    const app = express();
    app.use(express.json({ limit: "25mb" }));
    app.use((req, _res, next) => {
      (req as any).userId = account.id;
      next();
    });
    server = createServer(app);
    await registerRoutes(server, app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
  });

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };

  it("a history export uploaded twice is written once", async () => {
    const rows = [
      { symbol: "AAA", direction: "long", size: 2, entryPrice: 10, exitPrice: 11, entryTime: "2026-03-01T10:00:00.000Z", exitTime: "2026-03-01T11:00:00.000Z" },
      { symbol: "AAA", direction: "short", size: 1, entryPrice: 12, exitPrice: 11, entryTime: "2026-03-02T10:00:00.000Z", exitTime: "2026-03-02T11:00:00.000Z" },
    ];
    expect((await post("/api/trades/import-csv", { trades: rows })).body).toEqual({ imported: 2, skipped: 0 });
    // Again, with one new row: only that one goes in.
    const more = [...rows, { ...rows[0], entryTime: "2026-03-03T10:00:00Z", exitTime: "2026-03-03T11:00:00Z" }];
    expect((await post("/api/trades/import-csv", { trades: more })).body).toEqual({ imported: 1, skipped: 2 });
    expect((await store.listTrades(true)).filter((t) => t.symbol === "AAA")).toHaveLength(3);
  });

  it("pasted orders already waiting are not written again", async () => {
    const orders = [
      { symbol: "BBB", direction: "long", size: 3, sizeUnit: "base", entryPrice: 5, initialStop: 4 },
      { symbol: "BBB", direction: "long", size: 3, sizeUnit: "base", entryPrice: 4.5, initialStop: 4 },
    ];
    expect((await post("/api/trades/import", { trades: orders })).body).toMatchObject({ imported: 2, skipped: 0 });
    expect((await post("/api/trades/import", { trades: orders })).body).toMatchObject({ imported: 0, skipped: 2 });
    expect((await store.listTrades(true)).filter((t) => t.symbol === "BBB")).toHaveLength(2);
  });

  it("many trades go in all together or not at all", async () => {
    const good = { symbol: "CCC", direction: "long", size: 1, sizeUnit: "base", entryPrice: 1, entryTime: "2026-03-04T00:00:00Z", status: "closed", exitPrice: 2, exitTime: "2026-03-04T01:00:00Z" } as any;
    // The second row breaks a rule of the table: the first must not stay behind.
    await expect(store.createTrades([good, { ...good, symbol: null }])).rejects.toThrow();
    expect((await store.listTrades(true)).filter((t) => t.symbol === "CCC")).toHaveLength(0);
    expect(await store.createTrades([good, good])).toHaveLength(2);
  });

  it("a trade in dollars is put in coins once, its fills with it, however often it is asked", async () => {
    const t = await store.createTrade({ symbol: "DDD", direction: "long", size: 1000, sizeUnit: "quote", entryPrice: 50, entryTime: "2026-03-05T00:00:00Z", status: "open" } as any);
    await store.addFill(t.id, { kind: "add", price: 40, size: 200, time: "2026-03-05T01:00:00Z" });
    await store.sizeInCoins(t.id);
    await store.sizeInCoins(t.id);
    const after = (await store.getTrade(t.id))!;
    expect(after.sizeUnit).toBe("base");
    expect(after.size).toBe(20);
    expect(after.fills.map((f) => f.size)).toEqual([5]);
  });

  it("one venue id belongs to one live trade; cancelled copies are history", async () => {
    const order = { symbol: "EEE", direction: "long", size: 1, sizeUnit: "base", entryPrice: 1, entryTime: "2026-03-06T00:00:00Z", externalId: "venue-order:test:1" } as any;
    await store.createTrade({ ...order, status: "cancelled" });
    await store.createTrade({ ...order, status: "cancelled" });
    await store.createTrade({ ...order, status: "pending" });
    await expect(store.createTrade({ ...order, status: "pending" })).rejects.toThrow();
    await expect(store.createTrade({ ...order, status: "open" })).rejects.toThrow();
    expect((await store.listTrades(true)).filter((t) => t.externalId === order.externalId)).toHaveLength(3);
  });
});
