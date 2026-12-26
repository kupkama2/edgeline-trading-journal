import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every question the stand-in venue was asked, in order: the coin of a candle read, else the type. */
const asked: string[] = [];
/** The same questions as they were sent, with the time. */
const sent: { at: number; body: Record<string, unknown> }[] = [];
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (_url: string, init: { body: string }) => {
    const q = JSON.parse(init.body);
    asked.push(q.req?.coin ?? q.type);
    sent.push({ at: Date.now(), body: q });
    const t = Math.floor(Date.now() / 3600e3) * 3600e3;
    const answer = q.type === "meta" ? { universe: [{ name: "ETH" }, { name: "SOL" }] } : [{ t, T: t + 3_599_999, s: q.req?.coin, i: "1h", o: "1", h: "1", l: "1", c: "1", v: "1", n: 1 }];
    return new Response(JSON.stringify(answer), { status: 200 });
  },
}));
// Nothing stored: no run, no series, no kept candles. Every market is asked of the venue.
vi.mock("../server/screener", () => ({
  latestScreenerRun: async () => null,
  storedSeries: async () => ({ "1h": [], "1d": [] }),
  measuredSeries: () => ({ "1h": [], "1d": [] }),
}));
vi.mock("../server/storage", () => ({
  callSheetGen: { docs: 0, candles: 0 },
  callSheetStore: { get: async () => null, set: async () => {} },
}));
vi.mock("../server/candles", () => ({ readCandlesAt: async () => ({ candles: [] }) }));

/*
 * A minute here holds 1,000: 500 for the background, 650 for what a page reads beside its chart, all of it for the rest.
 * A run's read weighs 20 here, a market's daily candles for the bias 22, the coin list 20, a month of hours 32.
 */
type Venue = typeof import("../server/hyperliquid");
let hl: Venue;
let bias: typeof import("../server/screener-bias");
let prices: typeof import("../server/call-sheet-prices");
const settle = () => vi.advanceTimersByTimeAsync(20);
/** A screener run: more than the background may send in a minute, so its share stays full. */
const run = async () => {
  for (let i = 0; i < 60; i++) void hl.hlInfo({ type: "fundingHistory", coin: `R${i}` }, 20_000, { lane: "background" }).catch(() => {});
  await settle();
  expect(asked).toHaveLength(25);
  return 25;
};
const BIAS = ["BTC", "ETH", "xyz:SP500", "xyz:XYZ100", "xyz:GOLD", "xyz:SILVER"];

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubEnv("HL_WEIGHT_PER_MIN", "1000");
  vi.resetModules();
  hl = await import("../server/hyperliquid");
  bias = await import("../server/screener-bias");
  prices = await import("../server/call-sheet-prices");
  asked.length = 0;
  sent.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("what a page reads while a screener run is on", () => {
  it("reads the day's bias beside the charts, not behind the run", async () => {
    const before = await run();
    const board = bias.biasBoard({ lane: "beside" });
    await settle();
    expect(asked.slice(before)).toEqual(BIAS);
    expect((await board).markets).toHaveLength(6);
    // The run is not let past its own share for it, and an order-side read still goes at once.
    await settle();
    expect(asked).toHaveLength(before + 6);
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await settle();
    expect(asked.at(-1)).toBe("clearinghouseState");
  });

  it("leaves the bias behind the run for a caller that is not a page", async () => {
    const before = await run();
    const board = bias.biasBoard();
    await settle();
    expect(asked).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await board;
    expect(asked.filter((a) => BIAS.includes(a))).toEqual(BIAS);
  });

  it("reads the venue's coin list where the chart that waits for it is read", async () => {
    const before = await run();
    const opened = prices.keptCandles("ETH", "1h");
    await settle();
    expect(asked.slice(before)).toEqual(["meta", "ETH"]);
    expect((await opened).doc?.src).toBe("hyperliquid");
  });

  it("asks for the coin list once for all who wait, and moves it up for the most urgent of them", async () => {
    const before = await run();
    // The clock's own job: behind the run, as before.
    const funding = prices.hyperliquidCoin("ETH");
    await settle();
    expect(asked).toHaveLength(before);
    const opened = prices.keptCandles("SOL", "1h");
    await settle();
    expect(asked.slice(before)).toEqual(["meta", "SOL"]);
    expect(await funding).toBe("ETH");
    expect((await opened).doc?.src).toBe("hyperliquid");
    // Kept for the hour: nobody asks again.
    await prices.hyperliquidCoin("SOL");
    expect(asked.filter((a) => a === "meta")).toHaveLength(1);
  });

  it("never sends more than the minute holds, and leaves the run its own share and no more", async () => {
    await run();
    // The page opened by several at once and a chart with it, the orders polled all the while, and bursts of them: more than fits.
    for (let i = 0; i < 4; i++) void bias.biasBoard({ lane: "beside" });
    void prices.keptCandles("SOL", "1h");
    for (let i = 0; i < 900; i++) {
      for (let k = 0; k < (i % 120 < 2 ? 10 : i % 10 === 0 ? 1 : 0); k++) void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" }).catch(() => {});
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const weight = (xs: typeof sent) => xs.reduce((sum, x) => sum + hl.weightOf(x.body), 0);
    const minutes = sent.map((x) => sent.filter((y) => y.at >= x.at && y.at < x.at + 60_000));
    expect(Math.max(...minutes.map(weight))).toBeLessThanOrEqual(1000);
    expect(Math.max(...minutes.map((m) => weight(m.filter((y) => y.body.type === "fundingHistory"))))).toBeLessThanOrEqual(500);
    // The page's reads got through, and so did the run's, later.
    expect(asked.filter((a) => a === "fundingHistory")).toHaveLength(60);
    // Each of the page's reads once, however many asked.
    expect(asked.filter((a) => a !== "fundingHistory" && a !== "frontendOpenOrders").sort()).toEqual(["meta", "SOL", ...BIAS].sort());
  });
});
