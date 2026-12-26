import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

/**
 * The callers of the narrow reads, driven whole: that each asks for the RIGHT few trades.
 *
 * tests/small-reads.test.ts holds the reads themselves to what they replaced; this holds the Telegram bot (which
 * closes positions), the setup watch and the entry-type backfill to what they do with them. Telegram, the venue and
 * the close are stand-ins: no message and no order leaves here.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI");

const fake = vi.hoisted(() => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
  vi.stubEnv("TELEGRAM_CHAT_ID", "77");
  return {
    said: [] as { method: string; body: any }[],
    closed: [] as unknown[][],
    fills: {} as Record<string, any[]>,
  };
});
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (url: string, init: any) => {
    if (!String(url).startsWith("https://api.telegram.org/bottest-token/")) throw new Error(`not faked: ${url}`);
    fake.said.push({ method: String(url).split("/").pop()!, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  },
}));
vi.mock("../server/hyperliquid", async (real) => ({
  ...(await real<typeof import("../server/hyperliquid")>()),
  fetchAllMids: async () => ({ BTC: 105, ETH: 95, SOL: 100, XRP: 100, ADA: 100 }),
  readHlCandles: async () => ({ candles: [] }),
  fetchUserFillsSince: async (wallet: string) => fake.fills[wallet] ?? [],
}));
vi.mock("../server/terminal-hl", async (real) => ({
  ...(await real<typeof import("../server/terminal-hl")>()),
  closeFor: async (...args: unknown[]) => {
    fake.closed.push(args);
    return { price: 105 };
  },
}));

type Storage = import("../server/storage").DatabaseStorage;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const T0 = Date.UTC(2026, 2, 1);
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const row = (symbol: string, min: number, more: Record<string, unknown> = {}): any => ({
  symbol, direction: "long", status: "open", account: "HL", size: 1, sizeUnit: "base", pointValue: 1,
  entryPrice: 100, initialStop: 90, initialTarget: 130, entryTime: at(min), ...more,
});
const over = (min: number) => ({ status: "closed", exitPrice: 110, exitTime: at(min) });

/** A new account of its own, with one Hyperliquid account named HL. */
async function journal(name: string, wallet: string): Promise<{ id: number; s: Storage }> {
  const { initSchema, accounts, storageFor } = await import("../server/storage");
  await initSchema();
  const { id } = await accounts.create({ googleSub: `${name}-${stamp}`, email: `${name}-${stamp}@x.test` });
  const s = storageFor(id);
  await s.upsertAccountSettings({ name: "HL", feeMode: "percent", makerFee: 0, takerFee: 0, wallet });
  return { id, s };
}
const wallet = (n: number) => `0x${String(n).padStart(40, "0")}`;

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(!DB)("the Telegram bot, from the owner's chat", () => {
  let ownerId: number;
  let mine: Record<string, number>;
  let theirs: number[];
  const press = async (data: string) => {
    const { handleUpdate } = await import("../server/telegram-bot");
    await handleUpdate({ callback_query: { id: "1", data, message: { message_id: 5, chat: { id: 77 } } } });
  };
  const messages = () => fake.said.filter((x) => x.method === "sendMessage").map((x) => x.body);

  beforeAll(async () => {
    const { accounts } = await import("../server/storage");
    const me = await journal("bot-owner", wallet(1));
    const other = await journal("bot-other", wallet(2));
    ownerId = me.id;
    // The worker's database may have an owner from another file; the bot is given this one, with a journal known whole.
    vi.spyOn(accounts, "owner").mockImplementation(() => accounts.byId(me.id) as any);
    const kinds = {
      long: row("BTC", 9),
      short: row("ETH", 8, { direction: "short", initialStop: 110, initialTarget: 70 }),
      elsewhere: row("SOL", 7, { account: "By hand" }),
      waiting: row("XRP", 6, { status: "pending", entryPrice: 98 }),
      closed: row("BTC", 5, over(6)),
      cancelled: row("BTC", 4, { status: "cancelled", cancelReason: "not_filled" }),
      paperOpen: row("ADA", 3, { paper: true }),
      paperWaiting: row("ADA", 2, { paper: true, status: "pending" }),
      paperClosed: row("ADA", 1, { paper: true, ...over(2) }),
    };
    const names = Object.keys(kinds);
    mine = {};
    for (const n of names) mine[n] = (await me.s.createTrade((kinds as any)[n])).id;
    theirs = (await other.s.createTrades(Object.values(kinds))).map((t) => t.id);
  });
  beforeEach(() => {
    fake.said.length = 0;
    fake.closed.length = 0;
  });

  it("/positions lists his open trades and his waiting ones, and nothing else", async () => {
    const { handleUpdate } = await import("../server/telegram-bot");
    await handleUpdate({ message: { chat: { id: 77 }, text: "/positions" } });
    expect(messages()).toHaveLength(1);
    const [{ text, reply_markup }] = messages();
    const lines = text.split("\n");
    expect(lines.slice(0, 5)).toEqual(["▲ BTC +0.5R", "▼ ETH +0.5R", "▲ SOL +0.0R", "", "Waiting · 1"]);
    expect(lines).toHaveLength(6);
    expect(lines[5]).toMatch(/^▲ XRP 2\.0%/);
    // A close button only where Hyperliquid can close it.
    expect(reply_markup.inline_keyboard.map((r: any[]) => r.map((b) => b.callback_data))).toEqual([
      [`g:${mine.long}`, `c:${mine.long}`],
      [`g:${mine.short}`, `c:${mine.short}`],
      [`g:${mine.elsewhere}`],
      [`g:${mine.waiting}`],
    ]);
  });

  it("Close asks first, then closes that trade of his, whole", async () => {
    for (const id of [mine.long, mine.short]) {
      fake.said.length = fake.closed.length = 0;
      await press(`c:${id}`);
      expect(fake.closed).toEqual([]);
      expect(messages()[0].reply_markup.inline_keyboard[0][0].callback_data).toBe(`y:${id}`);
      await press(`y:${id}`);
      expect(fake.closed).toEqual([[ownerId, id, 100]]);
      expect(messages()[1].text).toMatch(/^Closed /);
    }
  });

  it("no button closes a trade that is waiting, over, paper or someone else's", async () => {
    const { long, short, elsewhere, ...rest } = mine;
    for (const id of [...Object.values(rest), ...theirs, 3_000_000_000]) {
      fake.said.length = 0;
      await press(`c:${id}`);
      await press(`y:${id}`);
      expect(messages().map((m) => m.text)).toEqual(["That trade is no longer open.", "That trade is no longer open."]);
    }
    expect(fake.closed).toEqual([]);
  });

  it("another chat's press does nothing", async () => {
    const { handleUpdate } = await import("../server/telegram-bot");
    await handleUpdate({ callback_query: { id: "1", data: `y:${mine.long}`, message: { message_id: 5, chat: { id: 78 } } } });
    expect(fake.said).toEqual([]);
    expect(fake.closed).toEqual([]);
  });
});

describe.skipIf(!DB)("the setup watch, at the touch", () => {
  it("counts a trade as taken only on the watch's own side, from his own journal", async () => {
    const { db } = await import("../server/storage");
    const { setupWatches } = await import("../shared/schema");
    const { checkWatches } = await import("../server/setup-watch");
    const me = await journal("watch-me", wallet(3));
    const other = await journal("watch-other", wallet(4));
    const short = { direction: "short", initialStop: 110, initialTarget: 70 };
    // His: long BTC, short ETH, and a paper long SOL. The other account has the sides he does not.
    await me.s.createTrades([row("BTC", 10, { entryPrice: 105 }), row("ETH", 10, { ...short, entryPrice: 95 }), row("SOL", 10, { paper: true })]);
    await other.s.createTrades([row("BTC", 10, { ...short, entryPrice: 105 }), row("ETH", 10, { entryPrice: 95 }), row("SOL", 10)]);

    const now = T0 + 60 * 60_000;
    // Each level sits at the price now, so the pass touches it.
    const cases = [["BTC", true, 105], ["BTC", false, 105], ["ETH", true, 95], ["ETH", false, 95], ["SOL", true, 100]] as const;
    const made = await db
      .insert(setupWatches)
      .values(
        cases.map(([coin, long, price]) => ({
          userId: me.id, coin, status: "live", note: "", createdAt: at(0),
          params: JSON.stringify({ long, kind: "level", ratio: null, price, stopCoeff: null, targetCoeff: null, stopOff: 5, targetOff: 20, nearR: 0.5, expires: now + 3_600_000 }),
          state: JSON.stringify({ phase: "waiting", leg: null, entry: price, stop: long ? price - 5 : price + 5, target: long ? price + 20 : price - 20, near: true, touchedAt: null, through: T0, r: null, result: null, resolvedAt: null, taken: null }),
        })),
      )
      .returning({ id: setupWatches.id });
    const ids = made.map((w) => w.id);
    try {
      await checkWatches(now);
      const after = await db.select().from(setupWatches).where(inArray(setupWatches.id, ids));
      const got = after.map((w) => {
        const s = JSON.parse(w.state);
        return `${w.coin} ${JSON.parse(w.params).long ? "long" : "short"}: ${s.phase}, taken ${s.taken}`;
      });
      expect(got.sort()).toEqual(["BTC long: touched, taken true", "BTC short: touched, taken false", "ETH long: touched, taken false", "ETH short: touched, taken true", "SOL long: touched, taken false"]);
    } finally {
      for (const id of ids) await db.delete(setupWatches).where(eq(setupWatches.id, id));
    }
  });
});

describe.skipIf(!DB)("the entry-type backfill", () => {
  it("fills in his open and closed trades with none recorded, and leaves every other as it is", async () => {
    const { backfillEntryTypes } = await import("../server/entry-backfill");
    const me = await journal("fill-me", wallet(5));
    const other = await journal("fill-other", wallet(6));
    const kinds = [
      row("BTC", 1, { externalId: "hl:BTC:1" }),
      row("ETH", 2, { externalId: "hl:ETH:2", ...over(5) }),
      row("SOL", 3, { externalId: "hl:SOL:3", entryType: "market", ...over(5) }),
      row("XRP", 4, { externalId: "hl:XRP:4", status: "pending" }),
      row("ADA", 5, { externalId: "hl:ADA:5", status: "cancelled", cancelReason: "not_filled" }),
      row("BTC", 6, { ...over(8), account: "By hand" }),
    ];
    // The venue says every one of them was a limit.
    const fills = ["BTC", "ETH", "SOL", "XRP", "ADA"].map((coin, i) => ({ coin, px: 100, sz: 1, side: "B", time: T0 + i, startPosition: 0, dir: "Open Long", closedPnl: 0, fee: 0, tid: i + 1, oid: i + 1, maker: true }));
    fake.fills[wallet(5)] = fake.fills[wallet(6)] = fills;
    const ids: number[] = [];
    for (const k of kinds) ids.push((await me.s.createTrade(k)).id);
    await other.s.createTrades(kinds);

    expect(await backfillEntryTypes(me.id)).toEqual({ asked: 2, filled: 2, unanswered: 0, noVenue: 1, errors: [] });
    const types = new Map((await me.s.listTrades(true)).map((t) => [t.id, t.entryType]));
    expect(ids.map((id) => types.get(id) ?? null)).toEqual(["limit", "limit", "market", null, null, null]);
    expect((await other.s.listTrades(true)).filter((t) => t.entryType != null).map((t) => t.symbol)).toEqual(["SOL"]);
  });
});
