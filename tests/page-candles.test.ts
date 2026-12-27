import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The coin of every candle read the stand-in venue was asked for. */
const asked: string[] = [];
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (_url: string, init: { body: string }) => {
    const q = JSON.parse(init.body);
    if (q.type === "meta") return new Response(JSON.stringify({ universe: [{ name: "ETH" }] }), { status: 200 });
    asked.push(`${q.req?.coin}@${q.req?.interval}`);
    const t = Math.floor(Date.now() / 900e3) * 900e3;
    return new Response(JSON.stringify([{ t, T: t + 899_999, s: q.req?.coin, i: q.req?.interval, o: "2", h: "2", l: "2", c: "2", v: "1", n: 1 }]), { status: 200 });
  },
}));
/** The candle documents kept, and the ids written. */
const kept = new Map<string, string>();
const written: string[] = [];
vi.mock("../server/storage", () => ({
  callSheetGen: { docs: 0, candles: 0 },
  hyperliquid: { list: async () => [] },
  callSheetStore: {
    get: async (_c: string, id: string) => (kept.has(id) ? { body: kept.get(id) } : null),
    set: async (_c: string, id: string, body: string) => {
      written.push(id);
      kept.set(id, body);
    },
  },
}));
vi.mock("../server/candles", () => ({ readCandlesAt: async () => ({ candles: [] }) }));

const NOW = 1_800_000_000_000;
const bar = Math.floor(NOW / 900e3) * 900;
/** ETH's quarter hours as the price run left them, read `age` seconds ago. */
const keep = (age: number, t = [bar - 900, bar]) =>
  kept.set("ETH", JSON.stringify({ instrument: "ETH", tf: 900, src: "hyperliquid", fetchedAt: NOW / 1000 - age, t, o: t.map(() => 1), h: t.map(() => 1), l: t.map(() => 1), c: t.map(() => 1) }));

let prices: typeof import("../server/call-sheet-prices");
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv("CALL_SHEET_PRICES", "");
  vi.stubEnv("CALL_SHEET_PRICES_MIN", "");
  vi.resetModules();
  prices = await import("../server/call-sheet-prices");
  kept.clear();
  asked.length = 0;
  written.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a Call Sheet chart asking for its symbol's quarter hours", () => {
  it("is answered from the ones the price run keeps, without asking the venue or writing", async () => {
    // Eight minutes old: between two runs, ten minutes apart.
    keep(480);
    const r = await prices.pageCandles("ETH", "15m", NOW);
    expect(r.doc?.c).toEqual([1, 1]);
    expect(asked).toEqual([]);
    expect(written).toEqual([]);
    // Anyone else who reads them (the Terminal's chart of a sheet market) still gets them no older than five minutes.
    expect((await prices.keptCandles("ETH", "15m", NOW)).doc?.c?.at(-1)).toBe(2);
    expect(asked).toEqual(["ETH@15m"]);
  });

  it("asks the venue when the kept ones are older than two runs", async () => {
    keep(1260);
    expect((await prices.pageCandles("ETH", "15m", NOW)).doc?.c?.at(-1)).toBe(2);
    expect(asked).toEqual(["ETH@15m"]);
    expect(written).toEqual(["ETH"]);
  });

  it("asks the venue for a symbol with no bars kept: a trade just added", async () => {
    expect((await prices.pageCandles("ETH", "15m", NOW)).doc?.c).toEqual([2]);
    // Kept, but with no bars: not an answer.
    keep(480, []);
    asked.length = 0;
    expect((await prices.pageCandles("ETH", "15m", NOW)).doc?.c).toEqual([2]);
    expect(asked).toEqual(["ETH@15m"]);
  });

  it("asks the venue as before when no price run keeps them current", async () => {
    vi.stubEnv("CALL_SHEET_PRICES", "off");
    keep(480);
    expect((await prices.pageCandles("ETH", "15m", NOW)).doc?.c?.at(-1)).toBe(2);
    expect(asked).toEqual(["ETH@15m"]);
  });

  it("leaves the other timeframes to their own clock", async () => {
    // The quarter hours are kept too, and are not the answer to another timeframe.
    keep(480);
    kept.set("ETH@1h", JSON.stringify({ instrument: "ETH", tf: 3600, src: "hyperliquid", fetchedAt: NOW / 1000 - 1000, t: [bar], o: [1], h: [1], l: [1], c: [1] }));
    await prices.pageCandles("ETH", "1h", NOW);
    expect(asked).toEqual(["ETH@1h"]);
  });
});
