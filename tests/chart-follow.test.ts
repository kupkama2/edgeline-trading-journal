import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stopHlSocket, startHlSocket, type SocketLike } from "../server/hl-socket";

const reads: string[] = [];
/** What happens while a read is out. */
let slow = () => {};
vi.mock("../server/bar-store", async (real) => ({ ...(await real<typeof import("../server/bar-store")>()) }));
vi.mock("../server/hyperliquid", async (real) => ({
  ...(await real<typeof import("../server/hyperliquid")>()),
  hyperliquidAssets: async () => ["SOL", "ETH", "XMR"].map((name) => ({ name, dex: null, delisted: false })),
  readHlCandles: async (coin: string, tf: string, from: number, to: number) => {
    reads.push(`${coin} ${tf}`);
    slow();
    return { candles: [{ t: Math.ceil(from), o: 1, h: 1, l: 1, c: 1 }], coveredTo: to, source: "api" };
  },
}));
const sent: any[] = [];
let say = (_bar: object) => {};
const venue = (): SocketLike => {
  const on: Record<string, (d?: string) => void> = {};
  say = (data) => on.message?.(JSON.stringify({ channel: "candle", data }));
  const s = { readyState: 0, on: (ev: string, fn: (d?: string) => void) => void (on[ev] = fn), send: (d: string) => void sent.push(JSON.parse(d)), close: () => {} };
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
    const visitor = await (await import("../server/trial-store")).guestFor("0x" + "ab".repeat(20), new Date(Date.now() + 86_400_000));
    const trade = (symbol: string, status: string, account = "Hyperliquid", more: object = {}, of = me.id) =>
      storageFor(of).createTrade({ symbol, direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, initialStop: 90, initialTarget: 120, entryTime: new Date().toISOString(), status, account, ...(status === "closed" ? { exitPrice: 101, exitTime: new Date().toISOString() } : {}), ...more } as any);
    await trade("ETH", "pending");
    await trade("SOL", "open");
    await trade("XMR", "closed");
    // A visitor's trial journal is not kept warm for everyone.
    await trade("XMR", "open", "Hyperliquid", {}, visitor.id);
    const live = [
      { state: "resting", ticket: { coin: "ZEC" } },
      { state: "open", ticket: { coin: "xyz:GOLD" } },
      { state: "done", ticket: { coin: "BNB" } },
    ];
    await callSheetStore.set("meta", "proprLive", JSON.stringify({ trades: live, decisions: [] }), new Date().toISOString());
  });
  afterAll(() => {
    vi.useRealTimers();
    stopHlSocket();
  });

  it("are the journal's and Propr's, those on before those waiting, and no ended one", async () => {
    const { tradedCoins } = await import("../server/chart-warm");
    expect(await tradedCoins()).toEqual(["SOL", "xyz:GOLD", "ETH", "ZEC"]);
  });

  it("include a pair picked by hand on another account", async () => {
    const { db } = await import("../server/storage");
    const { trades } = await import("../shared/schema");
    const { eq } = await import("drizzle-orm");
    const { tradedCoins } = await import("../server/chart-warm");
    const [row] = await db.select().from(trades).where(eq(trades.symbol, "ETH"));
    await db.update(trades).set({ account: "Elsewhere", pricePair: "hyperliquid:kPEPE" }).where(eq(trades.id, row.id));
    expect(await tradedCoins()).toEqual(["SOL", "xyz:GOLD", "kPEPE", "ZEC"]);
    await db.update(trades).set({ account: "Hyperliquid", pricePair: null }).where(eq(trades.id, row.id));
  });

  it("follow the venue's stream on every timeframe, read once and once more when the stream has begun", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const { followTraded } = await import("../server/chart-warm");
    // Without the stream there is nothing to follow, and nothing is asked.
    await followTraded();
    expect(reads).toEqual([]);
    startHlSocket(venue);
    // Each read waits its turn: the window of a late one still runs to now, or it would not be followed.
    slow = () => later(10_000);
    await followTraded();
    slow = () => {};
    expect(reads.length).toBe(24);
    expect(reads.filter((r) => r.startsWith("SOL"))).toEqual(["1m", "5m", "15m", "1h", "4h", "1d"].map((tf) => `SOL ${tf}`));
    await vi.waitFor(() => expect(sent.filter((m) => m.method === "subscribe")).toHaveLength(24));
    later(60_000);
    await followTraded();
    expect(reads.length).toBe(24);
    say({ t: Date.now() - (Date.now() % 60_000), s: "SOL", i: "1m", o: "1", h: "1", l: "1", c: "1", v: "1" });
    for (let i = 0; i < 3; i++) {
      later(60_000);
      await followTraded();
    }
    expect(reads.slice(24)).toEqual(["SOL 1m"]);
  });

  it("are not asked for every minute when the stream keeps breaking or the venue refuses", async () => {
    const { followTraded } = await import("../server/chart-warm");
    const store = await import("../server/bar-store");
    const tick = () => (vi.setSystemTime(Date.now() + 60_000), followTraded());
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await followTraded();
    reads.length = 0;
    // A new connection every minute: always a read behind it.
    const broken = vi.spyOn(store, "readBeforeStream").mockReturnValue(true);
    for (let i = 0; i < 9; i++) await tick();
    expect(reads.filter((r) => r === "SOL 1m")).toHaveLength(3);
    broken.mockRestore();
    store.forgetBars();
    slow = () => {
      throw new Error("refused");
    };
    vi.setSystemTime(Date.now() + 11 * 60_000);
    reads.length = 0;
    for (let i = 0; i < 6; i++) await tick();
    // Twice in six minutes, not six times.
    expect(reads.filter((r) => r === "SOL 1m")).toHaveLength(2);
    // The same for one held from before, its stream back while the reads are refused.
    slow = () => {};
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await followTraded();
    slow = () => {
      throw new Error("refused");
    };
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const back = vi.spyOn(store, "readBeforeStream").mockReturnValue(true);
    reads.length = 0;
    for (let i = 0; i < 6; i++) await tick();
    expect(reads.filter((r) => r === "SOL 1m")).toHaveLength(2);
    back.mockRestore();
    slow = () => {};
  });

  it("are followed from the clock that warms the charts", async () => {
    const { startChartWarm, stopChartWarm } = await import("../server/chart-warm");
    vi.setSystemTime(Date.now() + 11 * 60_000);
    reads.length = 0;
    startChartWarm(20);
    await vi.waitFor(() => expect(reads.some((r) => r === "xyz:GOLD 4h")).toBe(true), { timeout: 5_000 });
    stopChartWarm();
  });

  it("are asked of the venue by the settler, stream or not", async () => {
    const store = await import("../server/bar-store");
    const { readCandlesAt } = await import("../server/candles");
    const seen = vi.spyOn(store, "liveBars");
    const SOL = { symbol: "SOL", market: "futures" as const, venue: "hyperliquid" as const };
    const now = Date.now();
    await readCandlesAt(SOL, "1m", now - 3_600_000, now);
    await readCandlesAt(SOL, "1m", now - 3_600_000, now, 1200, true, true);
    expect(seen.mock.calls.map((c) => c[6]!.stream)).toEqual([undefined, { type: "candle", coin: "SOL", interval: "1m" }]);
  });
});
