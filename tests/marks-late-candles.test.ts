import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import type { Turn } from "../server/read-turn";

/** The candles a trade's high and low are read from, answered when the test says so. */
let quick = false;
const reads: { symbol: string; lane?: string; answer: (bars: { h: number; l: number }[]) => void; fail: () => void }[] = [];
vi.mock("../server/candles", async (original) => ({
  ...(await original<typeof import("../server/candles")>()),
  readCandlesAt: (pair: { symbol: string }, _i: string, _from: number, at: number, _max: number, _late: boolean, _stale?: boolean, turn?: Turn) =>
    new Promise((done, fail) => {
      reads.push({
        symbol: pair.symbol,
        lane: turn?.lane,
        answer: (bars) => done({ candles: bars.map((b) => ({ t: at - 60_000, o: 100, c: 100, v: 1, ...b })) }),
        fail: () => fail(new Error("refused")),
      });
      if (quick) reads[reads.length - 1].answer([{ h: 120, l: 95 }]);
    }),
}));

const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!DB)("the marks while a trade's candles queue at the venue", () => {
  let feed: Server;
  let app: Server;
  let base: string;
  let id: number;
  const marks = async () => (await (await fetch(`${base}/api/marks`)).json())[id];
  const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as { port: number }).port}`)));

  beforeAll(async () => {
    feed = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/fapi/v1/exchangeInfo") return res.end(JSON.stringify({ symbols: [{ symbol: "LATEXUSDT", baseAsset: "LATEX", quoteAsset: "USDT", status: "TRADING", contractType: "PERPETUAL" }] }));
      if (path === "/api/v3/exchangeInfo") return res.end(JSON.stringify({ symbols: [] }));
      if (path === "/fapi/v1/ticker/price") return res.end(JSON.stringify([{ symbol: "LATEXUSDT", price: "105" }]));
      res.statusCode = 404;
      res.end("{}");
    });
    process.env.BINANCE_BASE = process.env.BINANCE_FUTURES_BASE = process.env.BINANCE_ARCHIVE_BASE = await listen(feed);
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    const { registerRoutes } = await import("../server/routes");
    await initSchema();
    const userId = (await accounts.create({ googleSub: `late-${stamp}`, email: `late-${stamp}@x.test` })).id;
    (await import("../server/binance")).forgetRefusals();
    await (await import("../server/outcomes")).ensureCatalogue(true);
    id = (await storageFor(userId).createTrade({ symbol: "LATEX", direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, initialStop: 90, entryTime: new Date(Date.now() - 10 * 3600e3).toISOString(), status: "open" } as any)).id;
    const server = express();
    server.use(express.json());
    server.use((req, _res, next) => {
      (req as any).userId = userId;
      (req as any).account = { isOwner: true };
      next();
    });
    app = createServer(server);
    await registerRoutes(app, server);
    base = await listen(app);
  }, 30_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const s of [feed, app]) await new Promise<void>((r) => s.close(() => r()));
  });

  it("answers with the price, asks once, behind the charts, and has the high and low next time", async () => {
    expect(await marks()).toMatchObject({ price: 105 });
    const m = await marks();
    expect(m).toMatchObject({ price: 105 });
    expect(m.hi).toBeUndefined();
    expect(reads.map((r) => [r.symbol, r.lane])).toEqual([["LATEXUSDT", "beside"]]);
    reads[0].answer([{ h: 111, l: 99 }]);
    await vi.waitFor(async () => expect(await marks()).toMatchObject({ price: 105, hi: 111, lo: 99 }));
    expect(reads).toHaveLength(1);
  });

  it("keeps the last high and low while they are read again, and when that read fails", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 6 * 60_000);
    expect(await marks()).toMatchObject({ price: 105, hi: 111, lo: 99 });
    expect(reads).toHaveLength(2);
    reads[1].fail();
    await new Promise((r) => setTimeout(r, 20));
    expect(await marks()).toMatchObject({ price: 105, hi: 111, lo: 99 });
    // A failed read is not asked again at once either.
    expect(reads).toHaveLength(2);
  });

  it("has them in the same answer when the candles come at once, and nothing of before a refresh", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 6 * 60_000);
    expect(await marks()).toMatchObject({ hi: 111, lo: 99 });
    expect(reads).toHaveLength(3);
    // Asked again from scratch while that read still queues: its answer is no longer wanted.
    await fetch(`${base}/api/markets/refresh`, { method: "POST" });
    quick = true;
    expect(await marks()).toMatchObject({ price: 105, hi: 120, lo: 95 });
    reads[2].answer([{ h: 500, l: 1 }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(await marks()).toMatchObject({ price: 105, hi: 120, lo: 95 });
    expect(reads).toHaveLength(4);
  }, 30_000);
});
