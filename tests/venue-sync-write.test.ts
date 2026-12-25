import { beforeAll, describe, expect, it, vi } from "vitest";
import type { HlTrade } from "../shared/hyperliquid";

/*
 * What a sync writes when the journal moves under it. It reads the journal
 * once and goes through the venue's trades against that read, so each test
 * here changes a row between the read and that trade's turn, on a real Postgres.
 */
const DB = process.env.DATABASE_URL;
const T0 = 1_800_000_000_000;
const H = 3_600_000;

const venue = (i: number, over: Partial<HlTrade> = {}): HlTrade => ({
  coin: "TST",
  direction: "long",
  size: 1,
  entryPrice: 100,
  entryTime: T0 + i * 24 * H,
  exitPrice: 110,
  exitTime: T0 + i * 24 * H + H,
  status: "closed",
  fees: 0.1,
  closedPnl: 10,
  externalId: `hl:TST:${i}`,
  opens: [],
  closes: [],
  ...over,
});
const logged = (i: number, over: Record<string, unknown> = {}) =>
  ({
    symbol: "TST",
    direction: "long",
    size: 1,
    entryPrice: 100,
    entryTime: new Date(T0 + i * 24 * H).toISOString(),
    initialStop: 95,
    status: "open",
    account: "HL",
    externalId: `hl:TST:${i}`,
    ...over,
  }) as any;

describe.skipIf(!DB)("the sync against a journal that moves", () => {
  let storage: typeof import("../server/storage");
  let sync: typeof import("../server/venue-sync");
  let n = 0;

  beforeAll(async () => {
    storage = await import("../server/storage");
    await storage.initSchema();
    sync = await import("../server/venue-sync");
  });

  const journal = async () => {
    const key = `venue-write-${Date.now()}-${n++}`;
    const u = await storage.accounts.create({ googleSub: key, email: `${key}@edgeline.invalid`, name: "t" });
    return storage.storageFor(u.id);
  };
  type Store = Awaited<ReturnType<typeof journal>>;

  /** One sync; `meanwhile` runs right after its first read of the journal. */
  const run = async (s: Store, trades: HlTrade[], meanwhile?: () => Promise<unknown>) => {
    const row = sync.emptySync("HL");
    const list = s.listTrades.bind(s);
    const spy = vi.spyOn(s, "listTrades").mockImplementation(async (p) => {
      const rows = await list(p);
      await meanwhile?.();
      return rows;
    });
    await sync.writeVenueTrades(s, row, trades, { symbolOf: (c) => c, levelsFor: () => ({ initialStop: null, initialTarget: null }) as any });
    spy.mockRestore();
    return row;
  };

  it("finds a paper trade by its id, and never claims one", async () => {
    const s = await journal();
    await s.createTrade(logged(1, { paper: true, status: "closed", exitPrice: 110 }));
    const unstamped = await s.createTrade(logged(2, { paper: true, externalId: null }));
    const byId = vi.spyOn(s, "tradeByExternalId");
    const row = await run(s, [venue(1), venue(2)]);
    expect([row.unchanged, row.claimed, row.created]).toEqual([1, 0, 1]);
    // From the one read, not by asking for it.
    expect(byId.mock.calls.map((c) => c[0])).toEqual(["hl:TST:2"]);
    expect((await s.getTrade(unstamped.id))!.externalId).toBeNull();
  });

  it("asks nothing for a known trade that has not changed", async () => {
    const s = await journal();
    await s.createTrade(logged(1, { status: "closed", exitPrice: 110 }));
    const byId = vi.spyOn(s, "tradeByExternalId");
    const get = vi.spyOn(s, "getTrade");
    expect((await run(s, [venue(1)])).unchanged).toBe(1);
    expect(byId).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("knows the trades it created and claimed when the same id comes again", async () => {
    const s = await journal();
    await s.createTrade(logged(2, { externalId: null, status: "closed", exitPrice: 110, exitTime: new Date(T0 + 49 * H).toISOString() }));
    const byId = vi.spyOn(s, "tradeByExternalId");
    const row = await run(s, [venue(1), venue(1), venue(2), venue(2)]);
    expect([row.created, row.claimed, row.unchanged]).toEqual([1, 1, 2]);
    // Once for each id not in the journal's read, and not again.
    expect(byId.mock.calls.map((c) => c[0])).toEqual(["hl:TST:1", "hl:TST:2"]);
    expect(await s.listTrades()).toHaveLength(2);
  });

  it("finds a trade another path wrote since the read, instead of writing it twice", async () => {
    const s = await journal();
    const row = await run(s, [venue(1), venue(2)], () => s.createTrade(logged(1, { status: "closed", exitPrice: 110 })));
    expect([row.unchanged, row.created]).toEqual([1, 1]);
    expect(await s.listTrades()).toHaveLength(2);
  });

  it("leaves alone a trade closed by hand since the read", async () => {
    const s = await journal();
    const t = await s.createTrade(logged(1));
    const row = await run(s, [venue(1)], () => s.updateTrade(t.id, { status: "closed", exitPrice: 107, exitReason: "manual", fees: 0.5 } as any));
    expect([row.updated, row.unchanged]).toEqual([0, 1]);
    expect(await s.getTrade(t.id)).toMatchObject({ exitPrice: 107, exitReason: "manual", fees: 0.5 });
  });

  it("leaves alone a trade the terminal took over since the read", async () => {
    const s = await journal();
    const t = await s.createTrade(logged(1));
    const terminal = JSON.stringify({ v: 1, venue: "hyperliquid", account: "HL", symbol: "TST" });
    const row = await run(s, [venue(1)], () => s.updateTrade(t.id, { terminal } as any));
    expect([row.updated, row.unchanged]).toEqual([0, 1]);
    expect((await s.getTrade(t.id))!.status).toBe("open");
  });

  it("does not bring back a trade deleted since the read, and goes on with the rest", async () => {
    const s = await journal();
    const t = await s.createTrade(logged(1));
    const row = await run(s, [venue(1), venue(2)], () => s.deleteTrade(t.id));
    expect([row.updated, row.created]).toEqual([0, 1]);
    expect((await s.listTrades()).map((x) => x.externalId)).toEqual(["hl:TST:2"]);
  });

  it("closes the live trade, not a cancelled one under the same id", async () => {
    for (const cancelledAt of [0, 2]) {
      const s = await journal();
      const gone = await s.createTrade(logged(1, { status: "cancelled", entryTime: new Date(T0 + cancelledAt * 24 * H).toISOString() }));
      const live = await s.createTrade(logged(1));
      expect((await run(s, [venue(1)])).updated).toBe(1);
      expect((await s.getTrade(live.id))!.status).toBe("closed");
      expect((await s.getTrade(gone.id))!.status).toBe("cancelled");
    }
  });
});
