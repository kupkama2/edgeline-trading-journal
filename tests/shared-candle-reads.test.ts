import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Hyperliquid's minute is shared by the trades and the charts, and the trades go first: every candle read made twice is
 * one a newly opened chart waits for. Fewer reads must never mean older candles for a trade.
 */
type Bar = { t: number; o: number; h: number; l: number; c: number };
const Q = 900_000;
const H4 = 14_400_000;
const reads: { coin: string; tf: string; from: number }[] = [];
let list: Record<string, Bar[]> = {};
let down = false;
vi.mock("../server/hyperliquid", async (real) => ({
  ...(await real<typeof import("../server/hyperliquid")>()),
  readHlCandles: async (coin: string, tf: string, from: number, to: number) => {
    reads.push({ coin, tf, from });
    if (down) throw new Error("HTTP 429");
    return { candles: (list[tf] ?? []).filter((b) => b.t >= from && b.t <= to), coveredTo: to, source: "api" };
  },
}));
vi.mock("../server/hl-trade", async (real) => ({ ...(await real<typeof import("../server/hl-trade")>()), hlMarket: async (coin: string) => ({ coin }) }));
const { barsSince, closesOf } = await import("../server/propr-live");

const DAY0 = Date.UTC(2026, 11, 28);
const bars = (step: number, from: number, to: number): Bar[] => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ t: from + i * step, o: i, h: i, l: i, c: i }));
/** A market of its own for each test: what was read is kept for the life of the server. */
let n = 0;
let coin = "";
beforeEach(() => {
  coin = `C${n++}`;
  reads.length = 0;
  down = false;
  list = { "15m": bars(Q, DAY0 - 3 * 86_400_000, DAY0 + 86_400_000), "4h": bars(H4, DAY0 - 90 * 86_400_000, DAY0 + 86_400_000) };
});

describe("the closes a trade is judged on", () => {
  it("are not read again while no candle can have ended", async () => {
    const at = DAY0 + 60_000;
    const first = await closesOf(coin, "4h", 3, at);
    for (let s = 20; s < 14 * 60; s += 20) expect(await closesOf(coin, "4h", 3, at + s * 1000)).toEqual(first);
    expect(reads).toHaveLength(1);
  });
  it("are read again now and then all the same", async () => {
    await closesOf(coin, "4h", 3, DAY0 + 60_000);
    await closesOf(coin, "4h", 3, DAY0 + 16 * 60_000 + 1);
    expect(reads).toHaveLength(2);
  });
  it("are read on the first pass after a candle ended", async () => {
    const before = await closesOf(coin, "4h", 3, DAY0 + H4 - 5_000);
    const after = await closesOf(coin, "4h", 3, DAY0 + H4 + 3_000);
    expect(reads).toHaveLength(2);
    expect(after.at(-1)).toBe(before.at(-1)! + 1);
  });
  it("are asked for every minute while the candle that just ended is missing", async () => {
    list["4h"] = list["4h"].filter((b) => b.t !== DAY0 - H4);
    const at = DAY0 + 60_000;
    const short = await closesOf(coin, "4h", 3, at);
    list["4h"] = bars(H4, DAY0 - 90 * 86_400_000, DAY0);
    const full = await closesOf(coin, "4h", 3, at + 61_000);
    expect(reads).toHaveLength(2);
    expect(full.at(-1)).toBe(short.at(-1)! + 1);
  });
  it("made of a shorter candle wait for that one's end, no longer", async () => {
    // A 12-hour close comes from four-hour candles.
    await closesOf(coin, "12h", 2, DAY0 + H4 - 60_000);
    await closesOf(coin, "12h", 2, DAY0 + H4 + 60_000);
    expect(reads.map((r) => r.tf)).toEqual(["4h", "4h"]);
  });
  it("that could not be read are asked for again after a minute", async () => {
    down = true;
    expect(await closesOf(coin, "4h", 3, DAY0 + 60_000)).toEqual([]);
    down = false;
    expect(await closesOf(coin, "4h", 3, DAY0 + 121_000)).not.toEqual([]);
  });
});

describe("the candles since a call", () => {
  const now = DAY0 + 5 * 60_000;
  const froms = [DAY0 - 2 * 86_400_000 + 7_000, DAY0 - 86_400_000, DAY0 - 3 * Q + 1];
  const right = (from: number, at: number) => list["15m"].filter((b) => b.t >= Math.floor(from / Q) * Q && b.t <= at);

  it("are one read a minute for several calls on a market, each from its own moment", async () => {
    for (const f of froms) expect(await barsSince(coin, f, now)).toEqual(right(f, now));
    const learnt = reads.length;
    for (let k = 1; k <= 3; k++) for (const f of froms) expect(await barsSince(coin, f, now + k * 61_000)).toEqual(right(f, now + k * 61_000));
    expect(reads.length - learnt).toBe(3);
    expect(reads.at(-1)!.from).toBe(Math.floor(froms[0] / Q) * Q);
  });
  it("are never older than a minute for any of them", async () => {
    const asked = new Map<number, number>();
    for (let s = 0; s < 600; s += 20)
      for (const f of froms) {
        const at = now + s * 1000;
        // The price of the candle still open is the moment it was read.
        list["15m"] = bars(Q, DAY0 - 3 * 86_400_000, at).map((b) => ({ ...b, c: at }));
        const got = (await barsSince(coin, f, at))!.at(-1)!.c;
        expect(at - got).toBeLessThan(60_000);
        asked.set(f, got);
      }
    expect(new Set(asked.values()).size).toBe(1);
  });
  it("read afresh for a call nobody asked about before", async () => {
    await barsSince(coin, froms[0], now);
    await barsSince(coin, froms[1], now + 20_000);
    expect(reads).toHaveLength(2);
  });
  it("leave out a call that is no longer looked at", async () => {
    await barsSince(coin, froms[0], now);
    await barsSince(coin, froms[2], now + 4 * 60_000);
    expect(reads.at(-1)!.from).toBe(Math.floor(froms[2] / Q) * Q);
  });
  it("keep what the others have when a read fails", async () => {
    await barsSince(coin, froms[0], now);
    down = true;
    expect(await barsSince(coin, froms[1], now + 20_000)).toBeNull();
    expect(await barsSince(coin, froms[0], now + 40_000)).toEqual(right(froms[0], now));
    expect(reads).toHaveLength(2);
  });
  it("say so for the one with none yet, and not for the others", async () => {
    // The candles stopped a day ago: the one asked from since then has none, which is not the same as nothing having happened.
    list["15m"] = list["15m"].filter((b) => b.t < DAY0 - 86_400_000);
    expect((await barsSince(coin, froms[0], now))!.length).toBeGreaterThan(0);
    expect(await barsSince(coin, froms[2], now)).toBeNull();
    expect((await barsSince(coin, froms[0], now + 61_000))!.length).toBeGreaterThan(0);
    expect(await barsSince(coin, froms[2], now + 61_000)).toBeNull();
  });
  it("since just now are read on their own, not from another's far moment", async () => {
    await barsSince(coin, froms[0], now);
    for (let s = 20; s < 60; s += 20) expect(await barsSince(coin, now + s * 1000, now + s * 1000)).toEqual(right(now, now + s * 1000));
    expect(reads.slice(1).every((r) => r.from === DAY0)).toBe(true);
    // Nor does one of those make the other's next read longer or more frequent.
    expect(await barsSince(coin, froms[0], now + 50_000)).toEqual(right(froms[0], now));
  });
  it("of very long ago are read on their own", async () => {
    const old = now - 45 * 86_400_000;
    await barsSince(coin, old, now);
    await barsSince(coin, froms[1], now);
    expect(reads.map((r) => r.from)).toEqual([Math.floor(old / Q) * Q, Math.floor(froms[1] / Q) * Q]);
  });
});
