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
      res.end(JSON.stringify({ ZZA: "120" }));
    });
    await new Promise<void>((r) => venue.listen(0, "127.0.0.1", r));
    process.env.HYPERLIQUID_BASE = `http://127.0.0.1:${(venue.address() as any).port}`;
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
});
