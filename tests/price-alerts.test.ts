import { beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";

/**
 * Price alerts against a real database and a stub venue: each one reached is marked once, and only the owner's
 * go to the Telegram chat, which is the owner's. Telegram itself is a stub that keeps what it was sent.
 */
const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const sent: string[] = [];
let ownerId = -1;
let perp = "95";
let slow = 0;
let yahooDown = false;
let futures: { t: number; h: number; l: number; c: number }[] = [];

vi.mock("undici", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    fetch: async (url: any, init: any) => {
      if (String(url).startsWith("https://api.telegram.org/")) {
        sent.push(JSON.parse(init.body).text);
        return new Response("{}", { status: 200 });
      }
      return real.fetch(url, init);
    },
  };
});
vi.mock("../server/storage", async (orig) => {
  const real: any = await orig();
  return { ...real, accounts: { ...real.accounts, owner: async () => ({ id: ownerId }) } };
});

describe.skipIf(!DB)("price alerts", () => {
  let tg: typeof import("../server/telegram");
  let db: any;
  let priceAlerts: any;
  let other = 0;

  beforeAll(async () => {
    const venue = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      const path = String(req.url);
      if (path.startsWith("/fapi/v1/ticker/price")) return void setTimeout(() => res.end(JSON.stringify({ symbol: new URL(path, "http://x").searchParams.get("symbol"), price: perp })), slow);
      if (path.startsWith("/v8/finance/chart/")) {
        if (yahooDown) return void ((res.statusCode = 429), res.end("{}"));
        const t = futures.map((k) => Math.floor(k.t / 1000));
        const quote = [{ open: futures.map((k) => k.c), high: futures.map((k) => k.h), low: futures.map((k) => k.l), close: futures.map((k) => k.c) }];
        return void res.end(JSON.stringify({ chart: { result: [{ timestamp: t, indicators: { quote } }] } }));
      }
      res.end(JSON.stringify({ ZZA: "120", ZZBUSDT: "1" }));
    });
    await new Promise<void>((r) => venue.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(venue.address() as any).port}`;
    process.env.HYPERLIQUID_BASE = base;
    process.env.BINANCE_FUTURES_BASE = base;
    process.env.YAHOO_BASE = base;
    process.env.TELEGRAM_BOT_TOKEN = "test-token";
    process.env.TELEGRAM_CHAT_ID = "1";
    process.env.SESSION_SECRET ??= `test-${stamp}-session-secret-long-enough`;
    const storage = await import("../server/storage");
    await storage.initSchema();
    ownerId = (await storage.accounts.create({ googleSub: `pa-own-${stamp}`, email: `pa-own-${stamp}@x.test` })).id;
    other = (await storage.accounts.create({ googleSub: `pa-oth-${stamp}`, email: `pa-oth-${stamp}@x.test` })).id;
    db = storage.db;
    priceAlerts = (await import("../shared/schema")).priceAlerts;
    tg = await import("../server/telegram");
  });

  it("tells the owner's alert in the chat and only marks another member's", async () => {
    const { eq } = await import("drizzle-orm");
    const row = (userId: number, text: string) => ({ userId, coin: "ZZA", price: 110, side: "above", text, createdAt: new Date().toISOString() });
    const [mine] = await db.insert(priceAlerts).values(row(ownerId, `mine-${stamp}`)).returning();
    const [theirs] = await db.insert(priceAlerts).values(row(other, `theirs-${stamp}`)).returning();
    await tg.checkAlerts();
    expect(sent.some((t) => t.includes(`mine-${stamp}`))).toBe(true);
    expect(sent.some((t) => t.includes(`theirs-${stamp}`))).toBe(false);
    for (const a of [mine, theirs]) expect((await db.select().from(priceAlerts).where(eq(priceAlerts.id, a.id)))[0].firedAt).not.toBeNull();
  });

  const fired = async (id: number) => {
    const { eq } = await import("drizzle-orm");
    return (await db.select().from(priceAlerts).where(eq(priceAlerts.id, id)))[0].firedAt != null;
  };

  it("watches a Binance chart's alert by Binance's own price, not Hyperliquid's", async () => {
    // Hyperliquid's list names the same market at 1, under the alert: read from there it would fire at once.
    const a = await tg.addAlert(ownerId, { coin: "ZZBUSDT", feed: "binance", price: 90, last: 95, text: `perp-${stamp}` });
    expect(a).toMatchObject({ feed: "binance", side: "below" });
    await tg.checkAlerts();
    expect(await fired(a.id)).toBe(false);
    perp = "89.5";
    await tg.checkAlerts();
    expect(await fired(a.id)).toBe(true);
    expect(sent.find((t) => t.includes(`perp-${stamp}`))).toBe(`ZZBUSDT down to 90\nperp-${stamp}\nnow 89.5`);
  });

  it("watches an index future by its delayed candles, from the alert on", async () => {
    const now = Date.now();
    const bar = 300_000;
    // The candle before the alert already traded over it.
    futures = [{ t: now - 3 * bar, h: 7010, l: 6980, c: 6990 }];
    const a = await tg.addAlert(ownerId, { coin: "ES", feed: "sheet", price: 7000, last: 6990, text: `es-${stamp}` });
    await tg.checkAlerts(now + 1_000);
    expect(await fired(a.id)).toBe(false);
    // Touched by a wick between two reads, and back under.
    futures = [...futures, { t: now + bar, h: 7001, l: 6985, c: 6988 }];
    await tg.checkAlerts(now + 3 * bar);
    expect(await fired(a.id)).toBe(true);
    expect(sent.find((t) => t.includes(`es-${stamp}`))).toContain("(15 min late)");
  });

  const post = async (body: unknown) => {
    const express = (await import("express")).default;
    const app = express();
    app.use(express.json(), (req: any, _res, next) => ((req.userId = ownerId), next()));
    tg.registerAlertRoutes(app);
    const srv = app.listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(srv.address() as any).port}/api/terminal/alerts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = { status: res.status, body: await res.json() };
    srv.close();
    return out;
  };

  it("counts a futures candle that began before the alert but was not in yet", async () => {
    const now = Date.now();
    const bar = 300_000;
    // A quarter hour late: the last candle there is began 20 minutes ago, and traded over the price.
    futures = [{ t: now - 4 * bar, h: 20010, l: 19980, c: 19990 }];
    const saved = await post({ coin: "NQ", feed: "sheet", price: 20000, last: 19990, text: `nq-${stamp}` });
    expect(saved.status).toBe(200);
    await tg.checkAlerts(now + 2 * 60_000);
    expect(await fired(saved.body.id)).toBe(false);
    futures = [...futures, { t: now - 3 * bar, h: 20003, l: 19985, c: 19988 }];
    await tg.checkAlerts(now + 2 * bar);
    expect(await fired(saved.body.id)).toBe(true);
  });

  it("counts the candle still forming only for what it does after the alert", async () => {
    const now = Date.now();
    const bar = 300_000;
    const t = now - 4 * bar;
    futures = [{ t, h: 30002, l: 29980, c: 29990 }];
    // One it had already touched and come back from, one it had not reached.
    const touched = await post({ coin: "YM", feed: "sheet", price: 30001, last: 29990, text: "" });
    const next = await post({ coin: "YM", feed: "sheet", price: 30010, last: 29990, text: "" });
    await tg.checkAlerts(now + 2 * 60_000);
    expect(await fired(touched.body.id)).toBe(false);
    futures = [{ t, h: 30012, l: 29980, c: 29985 }, { t: t + bar, h: 29996, l: 29980, c: 29990 }];
    await tg.checkAlerts(now + 2 * bar);
    expect(await fired(next.body.id)).toBe(true);
  });

  it("keeps the forming candle's high when the last trade comes as a point of its own", async () => {
    const now = Date.now();
    const bar = 300_000;
    const t = Math.floor(now / bar) * bar - 4 * bar;
    futures = [{ t, h: 40002, l: 39980, c: 39990 }, { t: t + 127_000, h: 39990, l: 39990, c: 39990 }];
    const a = await post({ coin: "US30", feed: "sheet", price: 40001, last: 39990, text: "" });
    futures = [{ t, h: 40002, l: 39980, c: 39985 }, { t: t + bar, h: 39990, l: 39980, c: 39985 }];
    await tg.checkAlerts(now + 60 * 60_000);
    expect(await fired(a.body.id)).toBe(false);
  });

  it("does not save a futures alert against old candles when the source is down", async () => {
    const { callSheetStore } = await import("../server/storage");
    const doc = JSON.parse((await callSheetStore.get("candles", "ES@5m"))!.body);
    await callSheetStore.set("candles", "ES@5m", JSON.stringify({ ...doc, fetchedAt: doc.fetchedAt - 86_400 }), new Date().toISOString());
    yahooDown = true;
    const res = await post({ coin: "ES", feed: "sheet", price: 6950, last: 7000, text: "" });
    yahooDown = false;
    expect(res.status).toBe(502);
  });

  it("uses a Binance answer that came too late for one look at the next, and holds nothing else up", async () => {
    perp = "95";
    const a = await tg.addAlert(ownerId, { coin: "ZZSLOWUSDT", feed: "binance", price: 90, last: 95 });
    const hl = await tg.addAlert(ownerId, { coin: "ZZA", price: 110, last: 100 });
    perp = "89";
    slow = 5_000;
    const from = Date.now();
    await tg.checkAlerts();
    expect(Date.now() - from).toBeLessThan(4_900);
    expect(await fired(hl.id)).toBe(true);
    expect(await fired(a.id)).toBe(false);
    await new Promise((r) => setTimeout(r, 1_300));
    await tg.checkAlerts();
    slow = 0;
    expect(await fired(a.id)).toBe(true);
  }, 20_000);

  it("does not save a Binance alert the server could never watch", async () => {
    const ask = { coin: "ZZBUSDT", feed: "binance", price: 80, last: 95 };
    perp = "";
    expect((await post(ask)).status).toBe(502);
    expect((await tg.listAlerts(ownerId)).filter((x) => x.price === 80)).toEqual([]);
    perp = "95";
    const ok = await post(ask);
    expect(ok.status).toBe(200);
    expect((await tg.listAlerts(ownerId)).find((x) => x.price === 80)).toMatchObject({ coin: "ZZBUSDT", feed: "binance" });
    await tg.removeAlerts(ownerId, [ok.body.id]);
  });

  it("keeps an alert's market source and says it in the list", async () => {
    const a = await tg.addAlert(ownerId, { coin: "NQ", feed: "sheet", price: 1, last: 2 });
    const b = await tg.addAlert(ownerId, { coin: "ZZC", price: 1, last: 2 });
    const list = await tg.listAlerts(ownerId);
    expect(list.find((x) => x.id === a.id)?.feed).toBe("sheet");
    expect(list.find((x) => x.id === b.id)?.feed).toBe("hyperliquid");
    await tg.removeAlerts(ownerId, [a.id, b.id]);
  });
});
