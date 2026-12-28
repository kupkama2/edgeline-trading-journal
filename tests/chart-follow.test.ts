import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stopHlSocket, startHlSocket, type SocketLike } from "../server/hl-socket";

const reads: string[] = [];
vi.mock("../server/hyperliquid", async (real) => ({
  ...(await real<typeof import("../server/hyperliquid")>()),
  hyperliquidAssets: async () => ["SOL", "ETH", "XMR"].map((name) => ({ name, dex: null, delisted: false })),
  readHlCandles: async (coin: string, tf: string, from: number, to: number) => {
    reads.push(`${coin} ${tf}`);
    return { candles: [{ t: Math.ceil(from), o: 1, h: 1, l: 1, c: 1 }], coveredTo: to, source: "api" };
  },
}));
const sent: any[] = [];
const venue = (): SocketLike => {
  const on: Record<string, () => void> = {};
  const s = { readyState: 0, on: (ev: string, fn: () => void) => void (on[ev] = fn), send: (d: string) => void sent.push(JSON.parse(d)), close: () => {} };
  setTimeout(() => ((s.readyState = 1), on.open?.()), 0);
  return s as unknown as SocketLike;
};

describe.skipIf(!process.env.DATABASE_URL)("the markets with a trade on", () => {
  beforeAll(async () => {
    const { initSchema, accounts, storageFor, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const { db } = await import("../server/storage");
    await db.delete((await import("../shared/schema")).trades);
    const me = await accounts.create({ googleSub: `follow-${Date.now()}`, email: `follow-${Date.now()}@x.test` });
    const trade = (symbol: string, status: string, account = "Hyperliquid") =>
      storageFor(me.id).createTrade({ symbol, direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, initialStop: 90, initialTarget: 120, entryTime: new Date().toISOString(), status, account, ...(status === "closed" ? { exitPrice: 101, exitTime: new Date().toISOString() } : {}) } as any);
    await trade("ETH", "pending");
    await trade("SOL", "open");
    await trade("XMR", "closed");
    const live = [
      { state: "resting", ticket: { coin: "ZEC" } },
      { state: "open", ticket: { coin: "xyz:GOLD" } },
      { state: "done", ticket: { coin: "BNB" } },
    ];
    await callSheetStore.set("meta", "proprLive", JSON.stringify({ trades: live, decisions: [] }), new Date().toISOString());
  });
  afterAll(() => stopHlSocket());

  it("are the journal's and Propr's, those on before those waiting, and no ended one", async () => {
    const { tradedCoins } = await import("../server/chart-warm");
    expect(await tradedCoins()).toEqual(["SOL", "xyz:GOLD", "ETH", "ZEC"]);
  });

  it("follow the venue's stream on every timeframe, each read once", async () => {
    const { followTraded } = await import("../server/chart-warm");
    // Without the stream there is nothing to follow, and nothing is asked.
    await followTraded();
    expect(reads).toEqual([]);
    startHlSocket(venue);
    const now = Date.now();
    await followTraded(now);
    await followTraded(now + 60_000);
    expect(reads.length).toBe(24);
    expect(reads.filter((r) => r.startsWith("SOL"))).toEqual(["1m", "5m", "15m", "1h", "4h", "1d"].map((tf) => `SOL ${tf}`));
    await vi.waitFor(() => expect(sent.filter((m) => m.method === "subscribe")).toHaveLength(24));
  });
});
