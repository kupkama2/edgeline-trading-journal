import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every question the stand-in venue was asked, in order: the coin of a candle read, else the type. */
const asked: string[] = [];
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (_url: string, init: { body: string }) => {
    const q = JSON.parse(init.body);
    asked.push(q.req?.coin ?? q.type);
    const t = Math.floor(Date.now() / 900e3) * 900e3;
    return new Response(JSON.stringify(q.req ? [{ t, T: t + 899_999, s: q.req.coin, i: "15m", o: "1", h: "1", l: "1", c: "1", v: "1", n: 1 }] : {}), { status: 200 });
  },
}));

/*
 * A minute here holds 1,000: 450 for charts nobody has opened, 650 for what is read beside the chart, 900 for the chart,
 * all of it for the rest.
 * A chart's 600 bars weigh 30, a wallet's state 2.
 */
const SPAN = 600 * 900e3;
type Venue = typeof import("../server/hyperliquid");
type Bars = typeof import("../server/bar-store");
type Turns = typeof import("../server/read-turn");
let hl: Venue, bars: Bars, Turn: Turns["Turn"];
const settle = () => vi.advanceTimersByTimeAsync(20);
const chart = (coin: string, turn: InstanceType<Turns["Turn"]>) => hl.readHlCandles(coin, "15m", Date.now() - SPAN, Date.now(), 1200, turn);
/** A series read through the store the charts share, as the terminal's route does. */
const series = (coin: string, turn?: InstanceType<Turns["Turn"]>) =>
  bars.liveBars(coin, "15m", Date.now() - SPAN, Date.now(), 1200, (a, b, _late, max, t) => hl.readHlCandles(coin, "15m", a, b, max, t), { turn });

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubEnv("HL_WEIGHT_PER_MIN", "1000");
  vi.resetModules();
  hl = await import("../server/hyperliquid");
  bars = await import("../server/bar-store");
  ({ Turn } = await import("../server/read-turn"));
  asked.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("whose read the venue's minute goes to", () => {
  it("answers an order-side read at once while reads beside the chart wait for a full budget", async () => {
    for (let i = 0; i < 40; i++) void chart(`B${i}`, new Turn("beside"));
    await settle();
    // 21 of 30 weight each is all the 650 holds; the others wait.
    expect(asked).toHaveLength(21);
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
    await settle();
    expect(asked.slice(21)).toEqual(["clearinghouseState", "frontendOpenOrders"]);
  });

  it("keeps the last of the minute from the charts on screen too, and gives it to an order-side read", async () => {
    for (let i = 0; i < 40; i++) void chart(`C${i}`, new Turn("chart"));
    await settle();
    expect(asked).toHaveLength(30);
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await settle();
    expect(asked.at(-1)).toBe("clearinghouseState");
  });

  it("gives an order-side read the first room when the whole minute is spent", async () => {
    for (let i = 0; i < 50; i++) {
      void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
      await vi.advanceTimersByTimeAsync(100);
    }
    for (let i = 0; i < 5; i++) void chart(`B${i}`, new Turn("beside"));
    void chart("C", new Turn("chart"));
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await settle();
    expect(asked).toHaveLength(50);
    // The first question rolls off the minute 55 s from now: that is all the order-side read waits, and it goes alone.
    await vi.advanceTimersByTimeAsync(55_050);
    expect(asked.slice(50)).toEqual(["clearinghouseState"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked[51]).toBe("C");
    expect(asked).toHaveLength(57);
  });

  it("reads the chart on screen while those beside it wait, and those in the end", async () => {
    for (let i = 0; i < 30; i++) void chart(`B${i}`, new Turn("beside"));
    void chart("C", new Turn("chart"));
    await settle();
    expect(asked).toHaveLength(22);
    expect(asked.at(-1)).toBe("C");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(asked).toHaveLength(31);
  });

  it("leaves room for the market on screen when charts nobody opened have had their share", async () => {
    for (let i = 0; i < 30; i++) void chart(`A${i}`, new Turn("ahead"));
    await settle();
    expect(asked).toHaveLength(15);
    for (const tf of ["5m", "1h", "4h", "1d"]) void chart(tf, new Turn("beside"));
    await settle();
    expect(asked.slice(15)).toEqual(["5m", "1h", "4h", "1d"]);
  });

  it("moves a read up at once when someone more urgent comes to wait for it", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    const ahead = series("SOL", new Turn("beside"));
    const rules = series("ETH", new Turn("beside"));
    await settle();
    expect(asked).toHaveLength(21);
    const opened = series("SOL", new Turn("chart"));
    const settling = series("ETH");
    await settle();
    // One read each, shared by both who asked.
    expect(asked.slice(21)).toEqual(["SOL", "ETH"]);
    for (const r of await Promise.all([ahead, opened, rules, settling])) expect(r!.candles).toHaveLength(1);
  });

  it("does not spend anything on a market already left, and reads it for whoever comes back", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    let left = false;
    const first = series("SOL", new Turn("beside", () => left)).catch((e) => e);
    await settle();
    left = true;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await first).toMatchObject({ status: 499 });
    expect(asked).not.toContain("SOL");
    expect((await series("SOL", new Turn("chart")))!.candles).toHaveLength(1);
  });

  it("still reads it when one of two has left", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    let left = false;
    void series("SOL", new Turn("beside", () => left)).catch(() => {});
    const stayed = series("SOL", new Turn("beside", () => false));
    left = true;
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await stayed)!.candles).toHaveLength(1);
  });

  it("finishes the read behind an answer already sent", async () => {
    await series("SOL", new Turn("chart"));
    await vi.advanceTimersByTimeAsync(70_000);
    for (let i = 0; i < 30; i++) void chart(`B${i}`, new Turn("beside"));
    await settle();
    asked.length = 0;
    // Over a minute old: drawn from what is held, topped up behind it though the page has gone.
    const r = await bars.liveBars("SOL", "15m", Date.now() - SPAN + 900e3, Date.now(), 1200, (a, b, _l, max, t) => hl.readHlCandles("SOL", "15m", a, b, max, t), { staleOk: true, turn: new Turn("chart", () => true) });
    expect(r!.candles).toHaveLength(1);
    await settle();
    expect(asked).toEqual(["SOL"]);
  });
});
