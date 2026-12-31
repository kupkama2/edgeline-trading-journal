import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeHit, alertText } from "../shared/telegram-text";

/*
 * Telegram alerts the chat sets: a price, a multiple of a trade's risk, or a candle close past a price. A trade's
 * alerts go with it when it ends; a close alert fires on the first candle to close past the price after it was made.
 */
const sent = vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_CHAT_ID = "1";
  process.env.PUBLIC_URL = "https://edgeline.test";
  return [] as string[];
});
const links = vi.hoisted(() => [] as string[]);
const venue = vi.hoisted(() => ({ mid: 100, candles: [] as { t: number; c: number }[] }));
vi.mock("undici", async (orig) => ({
  ...(await orig<typeof import("undici")>()),
  fetch: vi.fn(async (url: string, init: { body: string }) => {
    // What a trade left by another file asks the venue is no message.
    if (String(url).startsWith("https://api.telegram.org/")) {
      const m = JSON.parse(init.body);
      sent.push(m.text);
      links.push(m.reply_markup?.inline_keyboard[0][0].url);
    }
    return { ok: true, status: 200, text: async () => "", json: async () => ({}) };
  }),
}));
vi.mock("../server/hyperliquid", async (orig) => ({
  ...(await orig<typeof import("../server/hyperliquid")>()),
  fetchAllMids: vi.fn(async () => ({ AIALERT: venue.mid })),
  readHlCandles: vi.fn(async () => ({ candles: venue.candles.map((k) => ({ ...k, o: k.c, h: k.c, l: k.c, v: 0 })), coveredTo: Date.now(), source: "api" })),
}));

describe("a candle close past the price", () => {
  const H = 3_600_000;
  it("counts only candles closed after the alert was made", () => {
    const made = 10 * H + 60_000;
    const ks = [{ t: 9 * H, c: 105 }, { t: 10 * H, c: 99 }, { t: 11 * H, c: 106 }];
    // At 11:30 the 10:00 candle has closed (at 11:00, after the alert) under the price; the 11:00 one is still open.
    expect(closeHit({ price: 104, side: "above" }, "1h", ks, made, 11.5 * H)).toBeNull();
    expect(closeHit({ price: 104, side: "above" }, "1h", ks, made, 12 * H)).toBe(106);
    // The 9:00 candle closed past it, but before the alert.
    expect(closeHit({ price: 104, side: "above" }, "1h", ks.slice(0, 1), made, 12 * H)).toBeNull();
  });
  it("says so", () => {
    expect(alertText({ id: 1, coin: "BTC", price: 48000, side: "above", text: "breakout", closeTf: "15m" }, 48100)).toBe("BTC 15m close above 48,000\nbreakout\nnow 48,100");
  });
});

const DB = process.env.DATABASE_URL;
describe.skipIf(!DB)("alerts the chat sets", () => {
  let ownerId = 0;
  let tradeId = 0;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1e4)}`;
  let tools: typeof import("../server/chat").CHAT_TOOLS;
  const run = (name: string, input: unknown) => (tools.find((t) => t.name === name)!.run as any)(ownerId, input);

  beforeAll(async () => {
    const { accounts, storageFor, initSchema } = await import("../server/storage");
    await initSchema();
    const owner = (await accounts.owner()) ?? (await accounts.create({ googleSub: `ai-alert-${stamp}`, email: `ai-alert-${stamp}@x.test`, isOwner: true }));
    ownerId = owner.id;
    const t = await storageFor(ownerId).createTrade({ symbol: "AIALERT", direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, initialStop: 90, initialTarget: 130, entryTime: "2026-08-03T09:30:00.000Z", status: "open" } as any);
    tradeId = t.id;
    tools = (await import("../server/chat")).CHAT_TOOLS;
  });

  afterAll(async () => {
    const { db } = await import("../server/storage");
    const { priceAlerts, trades } = await import("../shared/schema");
    const { eq } = await import("drizzle-orm");
    await db.delete(priceAlerts).where(eq(priceAlerts.coin, "AIALERT"));
    await db.delete(trades).where(eq(trades.id, tradeId));
  });

  it("turns R into a price on the trade, and fires once when it is reached", async () => {
    const out = await run("set_alerts", { items: [{ tradeId, r: 1.5 }, { coin: "AIALERT", price: 95, note: "retest" }] });
    expect(out.errors).toBeUndefined();
    expect(out.set).toEqual([
      expect.objectContaining({ coin: "AIALERT", price: 115, side: "above", tradeId, by: "ai", text: "AIALERT long +1.5R" }),
      expect.objectContaining({ coin: "AIALERT", price: 95, side: "below", tradeId: null, text: "retest" }),
    ]);
    const { checkAlerts } = await import("../server/telegram");
    venue.mid = 116;
    await checkAlerts();
    expect(sent.filter((m) => m.startsWith("AIALERT"))).toEqual(["AIALERT up to 115\nAIALERT long +1.5R\nnow 116"]);
    expect(links[sent.findIndex((m) => m.startsWith("AIALERT"))]).toBe("https://edgeline.test/#/terminal/AIALERT@hyperliquid");
    await checkAlerts();
    expect(sent.filter((m) => m.startsWith("AIALERT"))).toHaveLength(1);
    const listed = (await run("alerts", {})).alerts.filter((a: any) => a.coin === "AIALERT");
    expect(listed.map((a: any) => a.price)).toEqual([95]);
    expect((await run("remove_alerts", { ids: listed.map((a: any) => a.id) })).removed).toBe(1);
  });

  it("refuses what it cannot measure", async () => {
    const out = await run("set_alerts", { items: [{ coin: "AIALERT", r: 2 }, { coin: "AIALERT" }, { tradeId: 999999999, r: 1 }] });
    expect(out.set).toEqual([]);
    expect(out.errors).toEqual(["Alert 1: an R alert needs tradeId.", "Alert 2: a price or an R is needed.", "Alert 3: no trade 999999999."]);
  });

  it("drops a trade's alerts unsaid when the trade ends", async () => {
    venue.mid = 100;
    const out = await run("set_alerts", { items: [{ tradeId, r: 2, closeTf: "1h" }] });
    expect(out.set[0]).toMatchObject({ price: 120, closeTf: "1h" });
    const { storageFor } = await import("../server/storage");
    await storageFor(ownerId).updateTrade(tradeId, { status: "closed", exitPrice: 121 } as any);
    const before = sent.length;
    const { checkAlerts } = await import("../server/telegram");
    await checkAlerts();
    expect(sent.length).toBe(before);
    expect((await run("alerts", {})).alerts.filter((a: any) => a.coin === "AIALERT")).toEqual([]);
    expect((await run("set_alerts", { items: [{ tradeId, r: 1 }] })).errors).toEqual([`Alert 1: trade ${tradeId} has ended.`]);
  });
});
