import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Turn } from "../server/read-turn";

/** Every candle read that reached Hyperliquid's door, with its place in the queue. `hold`: they wait there until let go. */
let reads: { coin: string; turn?: Turn }[] = [];
let hold: Promise<void> | null = null;
/** The same for the venue's coin list, and the last one's place in the queue. */
let holdList: Promise<void> | null = null;
let metaTurn: Turn | undefined;
/** Every other question for Hyperliquid, with the lane it was asked in. */
let asks: { type: string; lane?: string }[] = [];
const universe = [{ name: "SOL" }, { name: "ETH" }];
vi.mock("../server/hyperliquid", async (real) => ({
  ...(await real<typeof import("../server/hyperliquid")>()),
  hlInfo: async (body: { type: string }, _ms?: number, opts: { lane?: string | Turn } = {}) => {
    asks.push({ type: body.type, lane: typeof opts.lane === "object" ? opts.lane.lane : opts.lane });
    if (typeof opts.lane === "object") metaTurn = opts.lane;
    await holdList;
    return { universe };
  },
  fetchAllMids: async () => ({ SOL: 100, ETH: 100, NEWCOIN: 100, GONE: 100, ELSEWHERE: 100 }),
  hyperliquidAssets: async () => universe.map((u) => ({ ...u, dex: null, delisted: false })),
  readHlCandles: async (coin: string, _tf: string, from: number, to: number, _max: number, turn?: Turn) => {
    reads.push({ coin, turn });
    await hold;
    return { candles: [{ t: Math.ceil(from), o: 1, h: 1, l: 1, c: 1 }], coveredTo: to, source: "api" };
  },
}));
vi.mock("../server/bar-store", async (real) => ({ ...(await real<typeof import("../server/bar-store")>()) }));
const HOUR = 3_600_000;
const SOL = { symbol: "SOL", market: "futures" as const, venue: "hyperliquid" as const };
const lanes = () => reads.map((r) => r.turn?.lane);
const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true), { timeout: 5_000, interval: 10 });
/** Holds every read until the function returned is called. */
const holdAll = () => {
  let go = () => {};
  hold = new Promise<void>((r) => (go = r));
  return () => ((hold = null), go());
};

const holdMeta = () => {
  let go = () => {};
  holdList = new Promise<void>((r) => (go = r));
  return () => ((holdList = null), go());
};

describe.skipIf(!process.env.DATABASE_URL)("whose place each read takes in the venue's queue", () => {
  beforeAll(async () => {
    await (await import("../server/storage")).initSchema();
  });
  beforeEach(async () => {
    (await import("../server/candles")).forgetCandles();
    reads = [];
    asks = [];
    hold = null;
  });

  describe("the terminal's route", () => {
    let server: import("node:http").Server;
    const ask = (why?: string, signal?: AbortSignal) =>
      fetch(`http://127.0.0.1:${(server.address() as any).port}/api/terminal/candles?symbol=SOL&interval=15m&venue=hyperliquid&before=${Date.now()}`, { signal, headers: why ? { "X-Read-For": why } : {} });
    beforeAll(async () => {
      vi.stubEnv("TERMINAL_EMAILS", "me@x.test");
      const { registerTerminalRoutes } = await import("../server/terminal");
      const app = (await import("express")).default();
      app.use((req: any, _res, next) => ((req.account = { isOwner: true, email: "me@x.test" }), next()));
      registerTerminalRoutes(app);
      server = app.listen(0);
    });
    afterAll(() => void server.close());

    it("goes by what the page says the read is for", async () => {
      for (const why of ["chart", "beside", "ahead", undefined, "now"]) expect((await ask(why)).status).toBe(200);
      expect(lanes()).toEqual(["chart", "beside", "ahead", "beside", "beside"]);
    });

    it("has its latest bars kept current by the venue's stream", async () => {
      const seen = vi.spyOn(await import("../server/bar-store"), "liveBars");
      await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/terminal/candles?symbol=SOL&interval=15m&venue=hyperliquid`);
      expect(seen.mock.calls[0][6]!.stream).toEqual({ type: "candle", coin: "SOL", interval: "15m" });
      seen.mockRestore();
    });

    it("notices that the page has left", async () => {
      const go = holdAll();
      const page = new AbortController();
      const answer = ask("chart", page.signal).catch(() => null);
      await until(() => reads.length === 1);
      expect(reads[0].turn!.dropped).toBe(false);
      page.abort();
      await until(() => reads[0].turn!.dropped);
      go();
      await answer;
    });
  });

  it.each([["a window in the past", 24 * HOUR], ["a window to now", 0]])("%s takes the place it was given, and moves up for whoever joins", async (_name, ago) => {
    const { readCandlesAt } = await import("../server/candles");
    const { Turn } = await import("../server/read-turn");
    const to = Date.now() - ago;
    const read = (turn?: Turn) => readCandlesAt(SOL, "1h", to - 5 * HOUR, to, 1200, true, false, turn);
    const go = holdAll();
    const first = read(new Turn("ahead"));
    await until(() => reads.length === 1);
    expect(lanes()).toEqual(["ahead"]);
    // A trade to settle needs the same bars.
    const second = read();
    await until(() => reads[0].turn!.lane === "now");
    go();
    await Promise.all([first, second]);
    expect(reads).toHaveLength(1);
  });

  it("warms charts nobody has opened behind everything else", async () => {
    const { accounts, storageFor } = await import("../server/storage");
    const me = await accounts.create({ googleSub: `lanes-${Date.now()}`, email: `lanes-${Date.now()}@x.test` });
    await storageFor(me.id).createTrade({
      symbol: "SOL", direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, initialStop: 90, initialTarget: 120,
      entryTime: new Date(Date.now() - 3 * HOUR).toISOString(), status: "open", account: "Hyperliquid",
    } as any);
    await (await import("../server/chart-warm")).warmCharts(Date.now(), me.id);
    expect(reads.length).toBeGreaterThan(0);
    expect(new Set(lanes())).toEqual(new Set(["ahead"]));
  });

  describe("the Call Sheet's prices", () => {
    /** The venue's list as the database keeps it: none, or these. */
    const keepList = async (names: { name: string; delisted?: boolean; dex?: string }[]) => {
      const { db, hyperliquid } = await import("../server/storage");
      await db.delete((await import("../shared/schema")).hyperliquidSymbols);
      await hyperliquid.replace(names.map((n) => ({ maxLeverage: null, delisted: false, ...n })));
    };
    beforeEach(() => keepList([]));
    afterAll(() => keepList([]));

    it("do not keep the page's live prices waiting for the venue's coin list once there was one", async () => {
      vi.resetModules();
      const hour = 61 * 60_000;
      const { livePrices, hyperliquidCoin } = await import("../server/call-sheet-prices");
      const t = Date.now();
      expect((await livePrices(["SOL", "ETH"], t)).last).toEqual({ SOL: 100, ETH: 100 });
      expect(asks).toEqual([{ type: "meta", lane: "background" }]);
      const list = holdMeta();
      try {
        universe.push({ name: "NEWCOIN" });
        // The next one is on its way, asked once for all and behind everything, whoever came first; and the prices come.
        expect(await hyperliquidCoin("SOL", t + hour, new (await import("../server/read-turn")).Turn("now"))).toBe("SOL");
        expect(metaTurn?.lane).toBe("background");
        expect((await livePrices(["SOL", "ETH"], t + hour)).last).toEqual({ SOL: 100, ETH: 100 });
        expect((await livePrices(["SOL", "ETH"], t + hour + 15_000)).last).toEqual({ SOL: 100, ETH: 100 });
        expect(asks).toHaveLength(2);
        list();
        await until(() => holdList === null);
        await vi.waitFor(async () => expect((await livePrices(["NEWCOIN"], t + hour + 30_000)).last).toEqual({ NEWCOIN: 100 }));
        expect(asks).toHaveLength(2);
      } finally {
        list();
        universe.pop();
      }
    });

    it("take the list the database keeps on a server that just started, without what is delisted or on another book", async () => {
      await keepList([{ name: "SOL" }, { name: "GONE", delisted: true }, { name: "ELSEWHERE", dex: "other" }]);
      vi.resetModules();
      const list = holdMeta();
      try {
        const { livePrices, hyperliquidCoin } = await import("../server/call-sheet-prices");
        expect((await livePrices(["SOL", "GONE", "ELSEWHERE"])).last).toEqual({ SOL: 100 });
        expect(await hyperliquidCoin("SOL", Date.now(), new (await import("../server/read-turn")).Turn("chart"))).toBe("SOL");
        expect(asks).toEqual([{ type: "meta", lane: "background" }]);
        expect(metaTurn?.lane).toBe("background");
      } finally {
        list();
      }
    });

    const start = async (beforeRun = () => {}, begun = () => reads.length === 1) => {
      vi.resetModules();
      const { callSheetStore } = await import("../server/storage");
      await callSheetStore.clear();
      for (const id of ["SOL", "ETH"]) await callSheetStore.set("trades", id, JSON.stringify({ status: "open", instrument: id }), new Date().toISOString());
      const prices = await import("../server/call-sheet-prices");
      const go = holdAll();
      beforeRun();
      await prices.callSheetPricesTick();
      await until(begun);
      return { ...prices, go };
    };

    it("are read behind the charts by the clock, and at once for someone who asks", async () => {
      const { go, refreshCallSheetPrices, refreshSymbol } = await start();
      expect(lanes()).toEqual(["ahead"]);
      // The venue's coin list, which every price waits for, was asked where the run itself waits.
      expect(asks).toEqual([{ type: "meta", lane: "ahead" }]);
      const asked = refreshCallSheetPrices();
      expect(lanes()).toEqual(["now"]);
      go();
      expect(await asked).toMatchObject({ done: 2 });
      expect(reads).toHaveLength(2);
      await refreshSymbol("SOL");
      await refreshCallSheetPrices();
      expect(lanes()).toEqual(["now", "now", "now", "now", "now"]);
    });

    it("move the venue's coin list up as well for someone who asks while the run waits for it", async () => {
      const list = holdMeta();
      const { go, refreshCallSheetPrices } = await start(undefined, () => asks.length === 1);
      expect(metaTurn?.lane).toBe("ahead");
      const asked = refreshCallSheetPrices();
      expect(metaTurn?.lane).toBe("now");
      list();
      go();
      expect(await asked).toMatchObject({ done: 2 });
    });

    it("ask for the venue's coin list at once for a chart someone opens, and behind everything for the clock's funding", async () => {
      vi.resetModules();
      const { keptCandles } = await import("../server/call-sheet-prices");
      expect((await keptCandles("SOL", "1h")).doc).toBeTruthy();
      expect(asks).toEqual([{ type: "meta", lane: "now" }]);
      expect(lanes()).toEqual(["now"]);
      vi.resetModules();
      asks = [];
      expect(await (await import("../server/call-sheet-prices")).hyperliquidCoin("SOL")).toBe("SOL");
      expect(asks).toEqual([{ type: "meta", lane: "background" }]);
    });

    it("give way less as the next run comes nearer, so a run is over before it", async () => {
      try {
        const { go, refreshCallSheetPrices } = await start(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
        vi.advanceTimersByTime(2.9 * 60_000);
        expect(lanes()).toEqual(["ahead"]);
        vi.advanceTimersByTime(0.2 * 60_000);
        expect(lanes()).toEqual(["beside"]);
        vi.advanceTimersByTime(3.8 * 60_000);
        expect(lanes()).toEqual(["beside"]);
        vi.advanceTimersByTime(0.2 * 60_000);
        expect(lanes()).toEqual(["late"]);
        // What somebody waits for still goes before it, until somebody waits for the run itself.
        expect(reads[0].turn!.yields).toBe(true);
        const asked = refreshCallSheetPrices();
        expect(reads[0].turn!.yields).toBe(false);
        go();
        await asked;
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("reads the day's bias beside the charts for the page that shows it", async () => {
    vi.resetModules();
    const { registerScreenerRoutes } = await import("../server/screener-routes");
    const app = (await import("express")).default();
    app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
    registerScreenerRoutes(app);
    const server = app.listen(0);
    try {
      const board = await (await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/screener/bias`)).json();
      expect(board.markets.length).toBeGreaterThan(0);
      // Whatever the store here holds of them, the markets asked of the venue were asked beside the charts.
      expect(new Set(asks.map((a) => `${a.type} ${a.lane}`))).toEqual(new Set(["candleSnapshot beside"]));
    } finally {
      server.close();
    }
  });
});
