import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import {
  basketSeries,
  breadthOf,
  ema,
  oiRead,
  priceReadings,
  rsi,
  signalsOf,
  coinMetrics,
  completeBars,
  daysFromHours,
  DEFAULT_SCREENER_SETTINGS,
  deriveDaily,
  exitPlan,
  flagRows,
  mergeBars,
  parseScreenerCandles,
  ratioSeries,
  rebasedLine,
  readScreenerSettings,
  tfMetrics,
  TIMEFRAMES,
  type ScreenerCandle,
  type ScreenerRow,
  pairedReturns,
  betaOf,
  alphaOver,
  captureOf,
  rsRatings,
  efficiencyOf,
  sectorTable,
} from "../shared/screener";
import { assetClassOf, sectorOf } from "../shared/sectors";

/**
 * The relative-strength screener: its arithmetic against numbers worked by
 * hand, and its run against a fake Hyperliquid — the universe filtered,
 * one coin refusing, the snapshot kept, the cooldown, the clock.
 */
const HOUR = 3600_000;
const DAY = 86400_000;
const T0 = Date.UTC(2026, 0, 1);

/** Hourly bars whose close is a function of the hour index. */
const hourly = (n: number, close: (i: number) => number, vol: (i: number) => number = () => 100): ScreenerCandle[] =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * HOUR, o: close(i) * 0.99, h: close(i) * 1.02, l: close(i) * 0.98, c: close(i), v: vol(i) }));
const daily = (n: number, close: (i: number) => number, vol: (i: number) => number = () => 1000): ScreenerCandle[] =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * DAY, o: close(i) * 0.99, h: close(i) * 1.02, l: close(i) * 0.98, c: close(i), v: vol(i) }));

describe("the other readings", () => {
  it("RSI: 100 on a rise, 0 on a fall, 50 on an even chop, null short of fifteen closes", () => {
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 + i))).toBe(100);
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 - i))).toBeCloseTo(0, 10);
    // An even chop sits near the middle; Wilder's smoothing leaves it a point or two either side, depending on which way the last bar went.
    const chop = rsi(Array.from({ length: 31 }, (_, i) => (i % 2 ? 101 : 100)))!;
    expect(chop).toBeGreaterThan(45);
    expect(chop).toBeLessThan(55);
    expect(rsi([1, 2, 3])).toBeNull();
    // The exponential average starts from the plain mean of the first `period` values.
    expect(ema([1, 2, 3], 3)).toBeCloseTo(2, 12);
    expect(ema([1, 2, 3, 4], 3)).toBeCloseTo(4 * 0.5 + 2 * 0.5, 12);
  });

  it("reads open interest against price, and stays quiet under half a percent", () => {
    expect(oiRead(0.03, 0.05)).toBe("new-longs");
    expect(oiRead(0.03, -0.05)).toBe("short-covering");
    expect(oiRead(-0.03, 0.05)).toBe("new-shorts");
    expect(oiRead(-0.03, -0.05)).toBe("longs-out");
    expect(oiRead(0.001, 0.2)).toBeNull();
    expect(oiRead(null, 0.2)).toBeNull();
  });

  it("price readings: trend, a 20-period high, ATR; and a high RS does not confirm is a bearish divergence", () => {
    // Daily closes rising for 60 days: above both averages, at a 20-day high.
    const up = daily(60, (i) => 100 + i);
    const p = priceReadings(up, "1D", 0.01, 0.02);
    expect(p.ema).toBe(2);
    expect(p.priceHigh20).toBe(true);
    expect(p.offHigh).toBe(0);
    expect(p.atrPct).toBeGreaterThan(0);
    expect(p.rsEth).toBe(0.01);
    // Price at a high while the ratio is not: bearish divergence.
    const m = { rs: -0.01, accel: "down" as const, breakout: false, rvol: 1, breakoutLevel: 1 };
    const sig = signalsOf(m, p, null, null, null);
    expect(sig.divergence).toBe("bearish");
    expect(sig).toMatchObject({ rs: -1, accel: -1, rsi: 1, trend: 1, oi: 0, funding: 0, score: 0 });
    // Crowded longs and new longs: funding counts against, OI for.
    const crowded = signalsOf({ ...m, breakout: true, rs: 0.05, accel: "up" }, p, { oi1h: null, oi4h: null, oi1d: 0.1, px1d: 0.05, read: "new-longs", premium: 0, fundingPct: 0.95 }, null, null);
    expect(crowded).toMatchObject({ rs: 1, accel: 1, oi: 1, funding: -1, divergence: null });
  });

  it("builds the alt basket weighted by volume, and the breadth of the tape", () => {
    const a = daily(5, (i) => 10 * (1 + i * 0.1));
    const b = daily(5, () => 50);
    const basket = basketSeries([{ candles: a, weight: 3 }, { candles: b, weight: 1 }]);
    // Each coin as a share of its own first close, weighted 3:1.
    expect(basket[4].c).toBeCloseTo((1.4 * 3 + 1 * 1) / 4, 12);
    // A coin listed on day three joins without moving the index: it used to come in at 1.0 against a basket at 1.2,
    // a step down on the day it joined that every coin's strength against the basket then showed as a step up.
    const old1 = daily(5, (i) => 10 * (1 + i * 0.1));
    const old2 = daily(5, (i) => 20 * (1 + i * 0.1));
    const late = daily(5, () => 7).slice(3);
    const joined = basketSeries([{ candles: old1, weight: 1 }, { candles: old2, weight: 1 }, { candles: late, weight: 1 }]);
    expect(joined.map((b) => b.t)).toEqual(old1.map((b) => b.t));
    expect(joined[2].c).toBeCloseTo(1.2, 12);
    // Day three: the two old coins went 1.2 -> 1.3; the newcomer has no day before, so it says nothing yet.
    expect(joined[3].c).toBeCloseTo(1.3, 12);
    // Day four: 1.3 -> 1.4 for two, flat for the third, each weighted by where it stands.
    expect(joined[4].c).toBeCloseTo(1.3 * ((1.4 + 1.4 + 1) / (1.3 + 1.3 + 1)), 12);
    const rising = Array.from({ length: 25 }, (_, i) => ({ t: i, r: 1 + i * 0.01 }));
    const falling = Array.from({ length: 25 }, (_, i) => ({ t: i, r: 1 - i * 0.01 }));
    expect(breadthOf([rising, rising, falling, rising.slice(0, 10)])).toBeCloseTo(2 / 3, 12);
  });
});

describe("strength beyond the ratio", () => {
  const H = 3600_000;
  /** Hourly bars from a list of returns, from 100. */
  const bars = (rets: number[]) => {
    let c = 100;
    const out = [{ t: 0, o: c, h: c, l: c, c, v: 1 }];
    rets.forEach((r, i) => {
      c *= 1 + r;
      out.push({ t: (i + 1) * H, o: c, h: c, l: c, c, v: 1 });
    });
    return out;
  };
  // BTC alternates +1% and −1% for 200 hours.
  const btcR = Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));
  const btc = bars(btcR);

  it("reads beta as the slope on BTC's returns, and alpha as what is left without it", () => {
    // Twice BTC's move every hour, plus a tenth of a percent of its own.
    const alt = bars(btcR.map((r) => 2 * r + 0.001));
    const pairs = pairedReturns(alt, btc);
    expect(pairs).toHaveLength(200);
    expect(betaOf(pairs)).toBeCloseTo(2, 6);
    // Too few hours to say.
    expect(betaOf(pairs.slice(0, 50))).toBeNull();
    // Over the last hour BTC fell 1%: the coin's −1.9% less twice that is its own +0.1%.
    expect(alphaOver(alt, btc, 1, 2)).toBeCloseTo(0.001, 9);
    expect(alphaOver(alt, btc, 1, null)).toBeNull();
    expect(alphaOver(alt, btc, 500, 2)).toBeNull();
  });

  it("measures what a coin makes on BTC's green hours against what it gives back on the red", () => {
    // Makes 1.5× BTC's gain on the green hours and loses only half its loss on the red ones.
    const strong = pairedReturns(bars(btcR.map((r) => (r > 0 ? 1.5 * r : 0.5 * r))), btc);
    const cap = captureOf(strong);
    expect(cap.up).toBeCloseTo(1.5, 9);
    expect(cap.down).toBeCloseTo(0.5, 9);
    expect(cap.spread).toBeCloseTo(1, 9);
    // A plain high-beta coin: more on both sides, no spread. Beta is not strength.
    const beta2 = captureOf(pairedReturns(bars(btcR.map((r) => 2 * r)), btc));
    expect(beta2.up).toBeCloseTo(2, 9);
    expect(beta2.spread).toBeCloseTo(0, 9);
    // A BTC that only went up has no red hours to measure against.
    expect(captureOf(pairedReturns(bars(btcR.map(() => 0.01)), bars(btcR.map(() => 0.01)))).down).toBeNull();
  });

  it("ranks the universe 1 to 99 over 1D, 1W and 1M, and needs ten coins to rank", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ coin: `C${i}`, rs: { "1D": i / 100, "1W": i / 50, "1M": i / 20 } }));
    const r = rsRatings(rows);
    expect(r.get("C19")).toBe(99);
    expect(r.get("C0")).toBe(5);
    // Strong on the week only, with no month yet: ranked on what there is.
    const partial = rsRatings([...rows, { coin: "NEW", rs: { "1D": null, "1W": 1, "1M": null } }]);
    expect(partial.get("NEW")).toBe(99);
    expect(rsRatings(rows.slice(0, 9)).size).toBe(0);
  });

  it("calls a straight line efficient and a chop not, and counts momentum once in the score", () => {
    expect(efficiencyOf(Array.from({ length: 21 }, (_, i) => 100 + i))).toBeCloseTo(1, 9);
    expect(efficiencyOf(Array.from({ length: 21 }, (_, i) => 100 - i))).toBeCloseTo(-1, 9);
    expect(efficiencyOf(Array.from({ length: 21 }, (_, i) => 100 + (i % 2)))).toBeCloseTo(0, 9);
    expect(efficiencyOf([1, 2, 3])).toBeNull();
    // Everything momentum has to say, all at once: RS up, accelerating, RSI strong, above both averages. One vote.
    const m = { rs: 0.05, accel: "up" as const, breakout: true, rvol: 2, breakoutLevel: 1 };
    const p = { rsi: 70, ema: 2 as const, atrPct: 0.02, offHigh: 0, priceHigh20: false, priceLow20: false, rsEth: null, rsBasket: null, alpha: 0, efficiency: 0.5 };
    const s = signalsOf(m, p, null, null, null, null, { cvd: null, capture: null });
    expect(s).toMatchObject({ rs: 1, accel: 1, rsi: 1, trend: 1, momentum: 1, alpha: 0, resilience: 0, cvd: 0, score: 1 });
    // The same coin with its own strength, holding on red hours, and takers buying: four independent votes.
    expect(signalsOf(m, { ...p, alpha: 0.02 }, null, null, null, null, { cvd: 0.05, capture: 0.4 }).score).toBe(4);
    // One reading for and three flat is not momentum.
    expect(signalsOf({ ...m, accel: "steady" }, { ...p, rsi: 50, ema: 1 }, null, null, null).momentum).toBe(0);
  });

  it("groups the table by sector, strongest first, and leaves out a group of two", () => {
    const row = (coin: string, rs: number) => ({ coin, error: null, tf: { "1D": { rs } } as any });
    const table = sectorTable([row("DOGE", 0.1), row("kPEPE", 0.04), row("WIF", -0.02), row("TAO", 0.2), row("FET", 0.1), row("ARB", -0.1), row("OP", -0.2), row("STRK", -0.3), row("NOPE", 0.5)], "1D", sectorOf);
    expect(table.map((s) => s.sector)).toEqual(["Meme", "L2"]);
    expect(table[0]).toMatchObject({ coins: 3, rs: 0.04, leader: "DOGE", leaderRs: 0.1 });
    expect(table[0].breadth).toBeCloseTo(2 / 3, 9);
    expect(sectorOf("NOPE")).toBeNull();
  });

  it("tells the kinds of market apart by name, and ranks crypto against crypto and the rest against each other", () => {
    expect(assetClassOf("SOL")).toBe("crypto");
    expect(assetClassOf("xyz:XYZ100")).toBe("index");
    expect(assetClassOf("xyz:GOLD")).toBe("commodity");
    expect(assetClassOf("flx:OIL-USD")).toBe("commodity");
    expect(assetClassOf("xyz:TSLA")).toBe("equity");
    expect(assetClassOf("vntl:ANTHROPIC")).toBe("pre-ipo");
    expect(assetClassOf("xyz:EURUSD")).toBe("fx");
    // A large coin quoted on a builder book is still crypto; a short stock ticker that is also a coin's name is the stock.
    expect(assetClassOf("hyna:BTC")).toBe("crypto");
    expect(assetClassOf("xyz:S")).toBe("equity");
    expect(sectorOf("vntl:OPENAI")).toBe("Pre-IPO");
    expect(sectorOf("xyz:XYZ100")).toBe("Indices");

    // Twelve alts moving in whole percents, twelve stocks moving in tenths: each ranked in its own group.
    const row = (coin: string, rs: number): ScreenerRow =>
      ({ coin, mark: 1, volume24h: 1, fundingAnnual: 0.1, fundingHourly: 0, openInterest: 1, oiChange: 0, leverageDriven: false, tf: Object.fromEntries(TIMEFRAMES.map((tf) => [tf, { rs, accel: "up", breakout: false, rvol: 2, breakoutLevel: 1 }])), flags: {}, price: {}, signals: {}, positioning: null, error: null, bars: { "1h": 0, "1d": 0 }, strength: { beta: 1, upCapture: 1, downCapture: 1, capture: 0, rsWeekAgo: { "1D": null, "1W": null, "1M": null }, rating: null, ratingWas: null, volShare: null, volShareWas: null } }) as any;
    const rows = [...Array.from({ length: 12 }, (_, i) => row(`A${i}`, 0.01 * (i + 1))), ...Array.from({ length: 12 }, (_, i) => row(`xyz:S${i}`, 0.001 * (i + 1)))];
    const flagged = flagRows(rows, DEFAULT_SCREENER_SETTINGS);
    const by = (coin: string) => flagged.find((r) => r.coin === coin)!;
    // The strongest stock is top of its own table, though every alt moved more.
    expect(by("xyz:S11").strength!.rating).toBe(99);
    expect(by("xyz:S11").flags["1D"].movingFast).toBe(true);
    expect(by("A11").strength!.rating).toBe(99);
    expect(by("A0").flags["1D"].movingFast).toBe(false);
    // The order of the rows is kept.
    expect(flagged.map((r) => r.coin)).toEqual(rows.map((r) => r.coin));
  });
});

describe("the screener's arithmetic", () => {
  it("measures RS change over the lookback on the ratio of closes, matching a hand calculation", () => {
    const btcD = daily(40, (i) => 50_000 + i * 100);
    const altD = daily(40, (i) => 100 + i * 2);
    const r = ratioSeries(altD, btcD);
    const m = tfMetrics(r, "1D");
    // By hand: ratio[39] / ratio[38] - 1
    const byHand = (altD[39].c / btcD[39].c) / (altD[38].c / btcD[38].c) - 1;
    expect(m.rs).toBeCloseTo(byHand, 12);
    const w = tfMetrics(r, "1W");
    expect(w.rs).toBeCloseTo((altD[39].c / btcD[39].c) / (altD[32].c / btcD[32].c) - 1, 12);
    // Short of 30 days of history: the month is "—", not a number.
    expect(tfMetrics(r.slice(-20), "1M").rs).toBeNull();
  });

  it("aligns on timestamps: an alt bar with no BTC bar at its time is skipped", () => {
    const btc = hourly(10, () => 100);
    const alt = hourly(10, (i) => 10 + i).filter((_, i) => i !== 5);
    const r = ratioSeries(alt, btc);
    expect(r).toHaveLength(9);
    expect(r.map((x) => x.t)).not.toContain(T0 + 5 * HOUR);
  });

  it("calls acceleration up when the last block beats the mean of the ones before, and breakout on a 20-block high", () => {
    const btc = hourly(200, () => 100);
    // Flat ratio for 196 hours, then a jump in the last 4: the 4h change beats the mean 4h change of the past 30 blocks.
    const alt = hourly(200, (i) => (i >= 196 ? 12 : 10));
    const m = tfMetrics(ratioSeries(alt, btc), "4h");
    expect(m.rs).toBeCloseTo(0.2, 12);
    expect(m.accel).toBe("up");
    expect(m.breakout).toBe(true);
    expect(m.breakoutLevel).toBeCloseTo(0.1, 12);
    // Steady: a ratio rising the same amount every hour.
    const steady = tfMetrics(ratioSeries(hourly(200, (i) => 10 + i * 0.01), btc), "4h");
    expect(steady.accel).toBe("steady");
    // Fading: rising, then flat in the last block.
    const fading = tfMetrics(ratioSeries(hourly(200, (i) => (i >= 196 ? 10 + 195 * 0.05 : 10 + i * 0.05)), btc), "4h");
    expect(fading.accel).toBe("down");
    expect(fading.breakout).toBe(false);
  });

  it("gives RVOL as the last block's volume over the mean of the previous twenty, and null short of five blocks", () => {
    const btc = hourly(100, () => 100);
    const alt = hourly(100, () => 10, (i) => (i >= 96 ? 300 : 100));
    const m = tfMetrics(ratioSeries(alt, btc), "4h");
    expect(m.rvol).toBeCloseTo(3, 12);
    expect(tfMetrics(ratioSeries(alt.slice(-20), btc), "4h").rvol).toBeNull();
  });

  it("flags against the universe: top decile and accelerating is moving fast; with volume and no leverage, a candidate", () => {
    const row = (coin: string, rs4h: number, accel: "up" | "steady", rvol: number, funding: number, oi: number | null): ScreenerRow => ({
      coin,
      mark: 1,
      volume24h: 1e7,
      fundingAnnual: funding,
      fundingHourly: funding / 8760,
      openInterest: 1,
      oiChange: oi,
      leverageDriven: false,
      tf: Object.fromEntries(TIMEFRAMES.map((tf) => [tf, { rs: tf === "4h" || tf === "1D" ? rs4h : null, accel: tf === "4h" ? accel : null, breakout: null, rvol: tf === "4h" ? rvol : null, breakoutLevel: null }])) as any,
      flags: {} as any,
      error: null,
      bars: { "1h": 720, "1d": 400 },
    });
    const rows = [
      row("A", 0.3, "up", 2, 0.1, 0.05),
      row("B", 0.25, "up", 1.0, 0.1, 0.0),
      row("C", 0.2, "up", 2, 0.9, 0.5), // top funding and OI jumped: leverage-driven
      ...Array.from({ length: 10 }, (_, i) => row(`X${i}`, 0.01 * i - 0.05, "steady", 1, 0.05, 0)),
    ];
    const out = flagRows(rows, { rvolMin: 1.5, oiJumpMin: 0.15 });
    const f = (c: string) => out.find((r) => r.coin === c)!;
    expect(f("A").flags["4h"]).toMatchObject({ movingFast: true, candidate: true, volumeConfirmed: true });
    expect(f("B").flags["4h"]).toMatchObject({ movingFast: true, candidate: false, volumeConfirmed: false });
    expect(f("C").leverageDriven).toBe(true);
    expect(f("C").flags["4h"].movingFast).toBe(false); // top decile is the top 2 of 13 here
    expect(f("X0").flags["4h"].weakest).toBe(true);
    expect(f("X9").flags["4h"].weakest).toBe(false);
  });

  it("plans the exit: the lowest low of the last N candles, the distance, and the size for the risk — or nothing short of N", () => {
    const alt = hourly(100, (i) => 100 + i * 0.1, () => 1);
    const plan = exitPlan(alt, "4h", 110, { rs: 0.1, accel: "up", breakout: true, rvol: 2, breakoutLevel: 1.05 }, 1.1, { stopLookback: 10, riskDollars: 250 });
    // Last 10 blocks of 4 = 40 bars; the lowest low among them is bar 60's low.
    expect(plan.structureStop).toBeCloseTo((100 + 60 * 0.1) * 0.98, 10);
    expect(plan.stopDistance).toBeCloseTo((110 - plan.structureStop!) / 110, 10);
    expect(plan.size).toBeCloseTo(250 / (110 - plan.structureStop!), 10);
    expect(plan.stopCandles).toBe(10);
    expect(plan.rsInvalidation).toBe(1.05);
    // Thirty hourly bars cannot make ten 4h candles: no stop, rather than one from fewer.
    expect(exitPlan(alt.slice(-30), "4h", 110, plan as any, 1.1, { stopLookback: 10, riskDollars: 250 }).structureStop).toBeNull();
  });

  it("measures on completed bars, scales a partial day's volume, and keeps the series between runs", () => {
    const now = T0 + 10 * HOUR + 15 * 60_000;
    const bars = hourly(12, () => 1);
    // Bars at hours 0..9 have closed by 10:15; hour 10 is forming, hour 11 is in the future.
    expect(completeBars(bars, HOUR, now).map((b) => b.t)).toEqual(bars.slice(0, 10).map((b) => b.t));

    // A fresh read laid over the store: the same timestamp replaced, the window trimmed.
    const stored = hourly(5, () => 1);
    const fresh = [{ ...stored[4], c: 9 }, { t: T0 + 5 * HOUR, o: 1, h: 1, l: 1, c: 2, v: 1 }];
    const merged = mergeBars(stored, fresh, T0 + 2 * HOUR);
    expect(merged.map((b) => [b.t, b.c])).toEqual([[T0 + 2 * HOUR, 1], [T0 + 3 * HOUR, 1], [T0 + 4 * HOUR, 9], [T0 + 5 * HOUR, 2]]);

    // Hours folded into days: the open of the first hour, the high and low across, the last close, the volume summed.
    const hours = hourly(30, (i) => 10 + i, () => 2);
    const days = daysFromHours(hours);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ t: T0, o: hours[0].o, c: hours[23].c, v: 48 });
    expect(days[0].h).toBeCloseTo(hours[23].h, 10);
    expect(days[1]).toMatchObject({ t: T0 + DAY, c: hours[29].c, v: 12 });

    // The daily series from the stored days and the hours: the stored days before the hours' first full day, then the hours' days.
    const storedDays = daily(40, (i) => 100 + i);
    const hrs = hourly(60, (i) => 500 + i).map((b) => ({ ...b, t: T0 + 38 * DAY + 6 * HOUR + (b.t - T0) }));
    const derived = deriveDaily(storedDays, hrs, -Infinity)!;
    // The hours begin at 06:00 on day 38: day 38 is partial on the left, so the store supplies it; days 39 and 40 come from the hours.
    expect(derived.map((d) => d.t)).toEqual([...storedDays.slice(0, 39).map((d) => d.t), T0 + 39 * DAY, T0 + 40 * DAY]);
    expect(derived[40].c).toBe(hrs[59].c);
    // A store that ends before the hours begin cannot be bridged; nor can no store at all.
    expect(deriveDaily(storedDays.slice(0, 30), hrs, -Infinity)).toBeNull();
    expect(deriveDaily([], hrs, -Infinity)).toBeNull();
    // A store whose last bar is the very day the hours start inside: that bar was still forming when it was stored,
    // so it is not kept as a finished day. The venue is asked.
    expect(deriveDaily(storedDays.slice(0, 39), hrs, -Infinity)).toBeNull();

    // RVOL on a day seven hours old: the seven hours' volume against seven twenty-fourths of a day, not a whole one.
    const btc = daily(40, () => 100);
    const vols = daily(40, () => 1, () => 2400);
    vols[39] = { ...vols[39], v: 700 };
    const r = ratioSeries(vols, btc);
    expect(tfMetrics(r, "1D", 7 / 24).rvol).toBeCloseTo(1, 10);
    expect(tfMetrics(r, "1D", 1).rvol).toBeCloseTo(700 / 2400, 10);
  });

  it("rebases a line to 0% at the window's first bar, reads candles with volume, and settings leniently", () => {
    const line = rebasedLine([{ t: 1, r: 2 }, { t: 2, r: 2.2 }, { t: 3, r: 1.8 }], 1, 3);
    expect(line).toEqual([{ t: 2, pct: 0 }, { t: 3, pct: 1.8 / 2.2 - 1 }]);
    expect(parseScreenerCandles([{ t: "5", o: "1", h: "2", l: "0.5", c: "1.5", v: "7" }, { t: "x" }])).toEqual([{ t: 5, o: 1, h: 2, l: 0.5, c: 1.5, v: 7 }]);
    expect(readScreenerSettings({ minVolume: "nope", rvolMin: 2 })).toMatchObject({ minVolume: 5_000_000, rvolMin: 2, stopLookback: 10, riskDollars: 250 });
  });
});

/* ------------------------------- the run, against a fake venue ------------------------------- */

const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI — the screener tests must run");

let venue: Server;
let app: Server;
let base = "";
let fail = new Set<string>();
let oi: Record<string, number> = { SOL: 1000, ETH: 5000, DOGE: 200, TINY: 10 };
let infoCalls = 0;
const calls: string[] = [];
/** Coins whose next candle read alone is refused. */
const failOnce = new Set<string>();

const closes = {
  BTC: (i: number, iv: string) => (iv === "1h" ? 60_000 + i * 5 : 40_000 + i * 50),
  SOL: (i: number, iv: string) => (iv === "1h" ? 150 + i * 0.05 : 80 + i * 0.3),
  ETH: (i: number, iv: string) => (iv === "1h" ? 3000 - (i % 1000) * 0.2 : 2000 + i * 2),
  DOGE: (i: number, iv: string) => (iv === "1h" ? 0.2 + i * 0.0001 : 0.1 + i * 0.0002),
  TINY: () => 1,
} as Record<string, (i: number, iv: string) => number>;

function candles(coin: string, iv: "1h" | "1d", start: number, end: number) {
  const step = iv === "1h" ? HOUR : DAY;
  const out: any[] = [];
  // Bars aligned to the step, closed at the end: the same timestamps for every coin.
  for (let t = Math.ceil(start / step) * step, i = 0; t <= end; t += step, i++) {
    const idx = Math.floor(t / step);
    const c = closes[coin]?.(idx, iv) ?? 1;
    out.push({ t, T: t + step - 1, s: coin, i: iv, o: String(c), h: String(c * 1.01), l: String(c * 0.99), c: String(c), v: String(coin === "SOL" && t > end - 5 * step ? 900 : 100), n: 1 });
  }
  return out;
}

let leaderboardAsks = 0;
function startVenue(): Promise<string> {
  return new Promise((resolve) => {
    venue = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        // The liquidation map's leaderboard, answered empty and not counted among the venue's info calls.
        if (req.url?.includes("/leaderboard")) {
          leaderboardAsks++;
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ leaderboardRows: [] }));
        }
        // Binance's spot book, asked by the spot-flow pass: nothing listed here, and not one of the venue's info calls.
        if (req.url?.startsWith("/api/v3/")) {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end("[]");
        }
        infoCalls++;
        const q = JSON.parse(body || "{}");
        calls.push(`${q.type}:${q.req?.coin ?? ""}:${q.req?.interval ?? ""}`);
        const json = (o: unknown, status = 200) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(o));
        };
        if (q.type === "metaAndAssetCtxs") {
          const names = ["BTC", "SOL", "ETH", "DOGE", "TINY", "USDC", "OLD"];
          return json([
            { universe: names.map((name) => ({ name, szDecimals: 2, ...(name === "OLD" ? { isDelisted: true } : {}) })) },
            names.map((name) => ({ funding: name === "ETH" ? "0.0005" : "0.0000125", openInterest: String(oi[name] ?? 1), dayNtlVlm: name === "TINY" ? "100000" : "20000000", markPx: String(closes[name]?.(Math.floor(Date.now() / HOUR), "1h") ?? 1), oraclePx: String((closes[name]?.(Math.floor(Date.now() / HOUR), "1h") ?? 1) / 1.001) })),
          ]);
        }
        if (q.type === "candleSnapshot") {
          const { coin, interval, startTime, endTime } = q.req;
          if (failOnce.delete(coin) || fail.has(coin)) return json({ error: "boom" }, 500);
          return json(candles(coin, interval, Number(startTime), Number(endTime)));
        }
        return json([]);
      });
    });
    venue.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(venue.address() as any).port}`));
  });
}

beforeAll(async () => {
  if (!DB) return;
  process.env.HYPERLIQUID_BASE = await startVenue();
  // The liquidation map's leaderboard too: the fake answers it with an empty list. Left unset, the
  // run reaches the real host, which GitHub's runners wait on until the test times out.
  process.env.HL_STATS_BASE = process.env.HYPERLIQUID_BASE;
  // Binance's spot book too, for the same reason: the spot-flow pass must not reach the real one.
  process.env.BINANCE_BASE = process.env.HYPERLIQUID_BASE;
  process.env.SCREENER_CLOCK_MS = "0";
  process.env.SCREENER_WEIGHT_PER_MIN = "100000";
  const { initSchema, accounts, screenerStore } = await import("../server/storage");
  const { registerRoutes } = await import("../server/routes");
  await initSchema();
  // A clean slate: earlier runs of this file left snapshots and series behind, and the series would be read incrementally.
  await screenerStore.clearAll();
  await screenerStore.saveSettings(DEFAULT_SCREENER_SETTINGS);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const account = await accounts.create({ googleSub: `sc-${stamp}`, email: `sc-${stamp}@x.test` });
  const ex = express();
  ex.use(express.json({ limit: "25mb" }));
  ex.use((req, _res, next) => {
    (req as any).userId = account.id;
    // The owner, unless a test says otherwise: the screener is theirs alone.
    (req as any).account = { id: account.id, email: account.email, isOwner: req.headers["x-not-owner"] !== "1" };
    // A demo visitor: not the owner, on a session marked as the demo's.
    if (req.headers["x-demo"] === "1") {
      (req as any).account.isOwner = false;
      (req as any).session = { demo: true };
    }
    next();
  });
  app = createServer(ex);
  await registerRoutes(app, ex);
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.address() as any).port}`;
}, 60_000);

afterAll(async () => {
  if (app) await new Promise((r) => app.close(r));
  if (venue) await new Promise((r) => venue.close(r));
});

const get = (path: string) => fetch(`${base}${path}`).then((r) => r.json());

describe.skipIf(!DB)("the screener's run", () => {
  it("reads the universe, filters it, measures every coin, keeps the snapshot, and records how long it took", async () => {
    const { runScreener } = await import("../server/screener");
    fail = new Set(["DOGE"]);
    const asksBefore = leaderboardAsks;
    const run = await runScreener({ force: true });
    expect(run.tookMs).toBeGreaterThanOrEqual(0);
    // The liquidation map is off by default: no leaderboard, no account read.
    expect(run.liqStatus).toMatchObject({ off: true, accounts: 0 });
    expect(leaderboardAsks).toBe(asksBefore);
    expect(calls.some((c) => c.startsWith("clearinghouseState"))).toBe(false);
    // BTC, the stable, the delisted and the thin one are out; DOGE is in with its error.
    expect(run.rows.map((r) => r.coin).sort()).toEqual(["DOGE", "ETH", "SOL"]);
    expect(run.errors).toBe(1);
    const doge = run.rows.find((r) => r.coin === "DOGE")!;
    expect(doge.error).toMatch(/HTTP 500/);
    expect(doge.tf["1D"].rs).toBeNull();

    // SOL's 1D, 1W and 1M RS change, by hand from the same candles the fake served, as measured: completed hours, today from them.
    const sol = run.rows.find((r) => r.coin === "SOL")!;
    const { storedSeries, measuredSeries } = await import("../server/screener");
    const [s, b] = await Promise.all([storedSeries("SOL"), storedSeries("BTC")]);
    const sm = measuredSeries(s, run.barsTo);
    const bm = measuredSeries(b, run.barsTo);
    const last = sm["1d"].length - 1;
    const byHand = (k: number) => (sm["1d"][last].c / bm["1d"][last].c) / (sm["1d"][last - k].c / bm["1d"][last - k].c) - 1;
    expect(sol.tf["1D"].rs).toBeCloseTo(byHand(1), 12);
    expect(sol.tf["1W"].rs).toBeCloseTo(byHand(7), 12);
    expect(sol.tf["1M"].rs).toBeCloseTo(byHand(30), 12);
    // The last hour, on completed bars: the hour before the one forming.
    const hl = sm["1h"].length - 1;
    expect(sm["1h"][hl].t + HOUR).toBeLessThanOrEqual(new Date(run.at).getTime());
    expect(sol.tf["1h"].rs).toBeCloseTo((sm["1h"][hl].c / bm["1h"][hl].c) / (sm["1h"][hl - 1].c / bm["1h"][hl - 1].c) - 1, 12);
    // Its last four completed hourly bars carried nine times the volume.
    expect(sol.tf["4h"].rvol).toBeCloseTo(9, 6);
    expect(sol.flags["4h"].volumeConfirmed).toBe(true);
    // Funding annualized from the hourly rate; no OI change before a second snapshot.
    expect(sol.fundingAnnual).toBeCloseTo(0.0000125 * 24 * 365, 12);
    expect(sol.oiChange).toBeNull();
    expect(sol.bars["1d"]).toBeGreaterThan(600);
    // Every coin read in full the first time (DOGE failed before its daily read).
    expect(run.fullReads).toBe(3);

    // The page reads the stored run.
    const page = await get("/api/screener");
    expect(page.run.id).toBe(run.id);
    expect(page.run.rows).toHaveLength(3);
    expect(page.status.running).toBe(false);
  });

  it("refuses a refresh inside the cooldown, and measures OI against the previous snapshot on the next run", async () => {
    const { runScreener } = await import("../server/screener");
    await expect(runScreener()).rejects.toMatchObject({ status: 429 });
    expect((await fetch(`${base}/api/screener/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markets: "stocks" }) })).status).toBe(400);
    const refused = await fetch(`${base}/api/screener/run`, { method: "POST" });
    expect(refused.status).toBe(429);
    fail = new Set();
    oi = { ...oi, SOL: 1300 };
    // An hourly snapshot from an hour and a day back, as the hourly job would have left.
    const { screenerStore } = await import("../server/storage");
    const solNow = closes.SOL(Math.floor(Date.now() / HOUR), "1h");
    await screenerStore.saveSnapshot(new Date(Date.now() - HOUR - 60_000).toISOString(), [{ coin: "SOL", funding: 0, openInterest: 1200, volume: 2e7, mark: solNow, oracle: solNow }]);
    await screenerStore.saveSnapshot(new Date(Date.now() - DAY - 60_000).toISOString(), [{ coin: "SOL", funding: 0, openInterest: 1000, volume: 2e7, mark: solNow * 0.9, oracle: solNow * 0.9 }]);
    const run = await runScreener({ force: true });
    const sol = run.rows.find((r) => r.coin === "SOL")!;
    expect(sol.oiChange).toBeCloseTo(0.3, 9);
    expect(run.errors).toBe(0);
    expect(run.rows.find((r) => r.coin === "DOGE")!.error).toBeNull();
    // The second time: only DOGE, which had nothing stored, needed the full read; the rest took the hours since their last bar and derived the days.
    expect(run.fullReads).toBe(1);
    expect(sol.tf["1D"].rs).not.toBeNull();
    expect(sol.bars["1d"]).toBeGreaterThan(600);
    // Positioning off the snapshots: OI up 30% on the day with price up ~11%, up 8.3% on the hour.
    expect(sol.positioning!.oi1d).toBeCloseTo(0.3, 9);
    expect(sol.positioning!.oi1h).toBeCloseTo(1300 / 1200 - 1, 9);
    expect(sol.positioning!.px1d).toBeCloseTo(1 / 0.9 - 1, 6);
    expect(sol.positioning!.read).toBe("new-longs");
    expect(sol.positioning!.premium).toBeCloseTo(0.001, 9);
    expect(sol.signals["1D"].oi).toBe(1);
    expect(sol.price["1D"].rsi).not.toBeNull();
    expect(sol.price["4h"].rsEth).not.toBeNull();
    expect(sol.price["4h"].rsBasket).not.toBeNull();
    expect(run.breadth).not.toBeNull();
  });

  it("serves the chart's lines rebased to zero, and a coin with its exit plan", async () => {
    const lines = await get("/api/screener/series?tf=1D&coins=SOL,ETH,NOPE");
    expect(Object.keys(lines.lines).sort()).toEqual(["ETH", "SOL"]);
    expect(lines.lines.SOL[0].pct).toBe(0);
    expect(lines.lines.SOL.length).toBeGreaterThan(80);
    expect(lines.lines.SOL.length).toBeLessThanOrEqual(92);
    // The chart's own span, whatever the timeframe: a week of hourly points, rebased at its start.
    const week = await get("/api/screener/series?tf=1D&span=7d&coins=SOL");
    expect(week.span).toBe("7d");
    expect(week.lines.SOL[0].pct).toBe(0);
    expect(week.lines.SOL.length).toBeGreaterThan(160);
    expect(week.lines.SOL.length).toBeLessThanOrEqual(169);
    expect(week.lines.SOL[week.lines.SOL.length - 1].t - week.lines.SOL[0].t).toBeLessThanOrEqual(7 * 86400_000);

    const coin = await get("/api/screener/coin/SOL?tf=4h");
    expect(coin.row.coin).toBe("SOL");
    expect(coin.price.length).toBeGreaterThan(100);
    expect(coin.ratio.length).toBe(coin.price.length);
    expect(coin.plan.structureStop).toBeGreaterThan(0);
    expect(coin.plan.stopCandles).toBe(10);
    // The arithmetic shown is the table's number.
    expect(coin.audit.rs).toBeCloseTo(coin.row.tf["4h"].rs, 12);
    expect(coin.audit.lookbackBars).toBe(4);
    // The two runs' snapshots and the two planted an hour and a day back.
    expect(coin.snapshots.length).toBe(4);
    // The search's lookup: in the table, under the volume line, not an alt, not listed.
    expect((await get("/api/screener/lookup/sol")).where).toBe("table");
    const tiny = await get("/api/screener/lookup/TINY");
    expect(tiny.where).toBe("under-volume");
    expect(tiny.reason).toMatch(/\$100K, under the \$5\.0M line/);
    expect((await get("/api/screener/lookup/USDC")).where).toBe("excluded");
    const nope = await get("/api/screener/lookup/LIGHTER");
    expect(nope.where).toBe("not-listed");
    expect(nope.reason).toMatch(/LIT/);
    const status = await get("/api/screener/status");
    expect(status.running).toBe(false);
    expect(status.nextAllowedAt).toBeTruthy();

    const saved = await (await fetch(`${base}/api/screener/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rvolMin: 2, stopLookback: 5 }) })).json();
    expect(saved).toMatchObject({ rvolMin: 2, stopLookback: 5, minVolume: 5_000_000 });
    // A value out of range keeps what was there, not the default.
    const kept = await (await fetch(`${base}/api/screener/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rvolMin: 0 }) })).json();
    expect(kept.rvolMin).toBe(2);
    const news = await (await fetch(`${base}/api/screener/news/kPEPE`, { method: "POST" })).json();
    expect(news.links.map((l: any) => l.label)).toEqual(["CoinGecko", "X: $PEPE", "Unlocks (DefiLlama)"]);
  });

  it("shows a demo visitor the run without what the owner risks a trade or has pinned", async () => {
    const put = (body: unknown) => fetch(`${base}/api/screener/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const before = await get("/api/screener/settings");
    await put({ riskDollars: 1375 });
    expect((await get("/api/screener/settings")).riskDollars).toBe(1375);
    const asDemo = (path: string) => fetch(`${base}${path}`, { headers: { "x-demo": "1" } }).then((r) => r.json());
    const seen = await asDemo("/api/screener/settings");
    expect(seen.riskDollars).toBe(250);
    expect(seen.pinned).toEqual([]);
    expect((await asDemo("/api/screener")).settings.riskDollars).toBe(250);
    // The stored run keeps the settings it was made with and marks the pinned coins: those are the owner's too.
    const { latestScreenerRun } = await import("../server/screener");
    const stored = (await latestScreenerRun())!;
    const real = { settings: stored.settings, pinned: stored.rows[0].pinned };
    stored.settings = { ...stored.settings, riskDollars: 1375, pinned: ["SOL"] };
    stored.rows[0].pinned = true;
    expect((await get("/api/screener")).run.settings.riskDollars).toBe(1375);
    const run = (await asDemo("/api/screener")).run;
    expect([run.settings.riskDollars, run.settings.pinned]).toEqual([250, []]);
    expect(run.rows.some((r: any) => "pinned" in r)).toBe(false);
    expect((await asDemo(`/api/screener/coin/${stored.rows[0].coin}`)).row).not.toHaveProperty("pinned");
    stored.settings = real.settings;
    stored.rows[0].pinned = real.pinned;
    // The plan a coin's page sizes is sized from the default too, never from the owner's figure.
    // As a number of its own: the digits can turn up inside a timestamp or a price on any given day.
    expect(JSON.stringify(await asDemo("/api/screener/coin/SOL"))).not.toMatch(/(?<![\d.])1375(?![\d.])/);
    await put({ riskDollars: before.riskDollars });
  });

  it("shows a demo visitor the stored run and nothing that asks the venue, starts a run or writes", async () => {
    const { screenerGate } = await import("../server/screener-routes");
    const ask = (method: string, path: string, who: { owner?: boolean; demo?: boolean }) => {
      let passed = false;
      let status = 200;
      screenerGate({ method, path, account: { isOwner: !!who.owner }, session: { demo: !!who.demo } } as any, { status: (s: number) => ((status = s), { json: () => {} }) } as any, () => (passed = true));
      return passed ? "ok" : status;
    };
    for (const path of ["/", "/status", "/settings", "/series", "/bias", "/ai", "/ai/track", "/track", "/coin/SOL", "/coin/xyz:XYZ100", "/coin/xyz%3AXYZ100"]) expect([path, ask("GET", path, { demo: true })]).toEqual([path, "ok"]);
    // The scan and the lookup read the venue; a coin's AI summary costs a request; a run, the settings and a pin change things.
    for (const path of ["/scan/SOL", "/lookup/SOL", "/coin/SOL/../../run", "/cron", "/coin/SOL/summary"]) expect([path, ask("GET", path, { demo: true })]).toEqual([path, 404]);
    for (const [m, path] of [["POST", "/run"], ["PUT", "/settings"], ["POST", "/ai"], ["POST", "/pin/SOL"], ["DELETE", "/pin/SOL"], ["POST", "/news/SOL"]]) expect([path, ask(m, path, { demo: true })]).toEqual([path, 404]);
    // The owner as before; anyone else, nothing.
    expect(ask("POST", "/run", { owner: true })).toBe("ok");
    expect(ask("GET", "/", {})).toBe(404);
  });

  it("measures a stock against the stock index, and the index against the other one", async () => {
    const { benchmarkCoin } = await import("../server/screener");
    const both = { main: "xyz:SP500", other: "xyz:XYZ100" };
    expect(benchmarkCoin("SOL", both)).toBe("BTC");
    expect(benchmarkCoin("xyz:GOLD", both)).toBe("BTC");
    expect(benchmarkCoin("xyz:NVDA", both)).toBe("xyz:SP500");
    expect(benchmarkCoin("xyz:XYZ100", both)).toBe("xyz:SP500");
    // The yardstick is not measured against itself.
    expect(benchmarkCoin("xyz:SP500", both)).toBe("xyz:XYZ100");
    expect(benchmarkCoin("xyz:SP500", { main: "xyz:SP500", other: null })).toBe("BTC");
    // No index listed: everything falls back to BTC.
    expect(benchmarkCoin("xyz:NVDA", { main: null, other: null })).toBe("BTC");
  });

  it("gives the day's bias for BTC, the indices and the metals from stored candles", async () => {
    const r = await fetch(`${base}/api/screener/bias`);
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.markets.map((m: any) => m.group)).toEqual(["Crypto", "Crypto", "TradFi", "TradFi", "Metals", "Metals"]);
    expect(b.markets[0].coin).toBe("BTC");
    // The run read BTC: its bias is a reading, with its votes and yesterday's levels.
    const btc = b.markets[0];
    expect(btc.error).toBeNull();
    expect(btc.bias.votes.map((v: any) => v.id)).toEqual(["trend", "yesterday", "close", "structure", "week"]);
    expect(["bullish", "bearish", "neutral"]).toContain(btc.bias.side);
    expect(btc.bias.levels.prevHigh).toBeGreaterThanOrEqual(btc.bias.levels.prevLow);
    // With no index in the run, the venue's main ones are named.
    expect(b.markets.slice(2).map((m: any) => m.label)).toEqual(["S&P 500", "Nasdaq-100", "Gold", "Silver"]);
    expect((await fetch(`${base}/api/screener/bias`, { headers: { "x-not-owner": "1" } })).status).toBe(404);
  });

  it("writes a coin's summary once per run, and says why when it cannot", async () => {
    const { summarizeCoin } = await import("../server/screener-ai");
    const { latestScreenerRun } = await import("../server/screener");
    const run = (await latestScreenerRun())!;
    const row = run.rows.find((r) => !r.error)!;
    const had = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await expect(summarizeCoin(run, row)).rejects.toThrow(/No ANTHROPIC_API_KEY/);
      const r = await fetch(`${base}/api/screener/coin/${row.coin}/summary`);
      expect(r.status).toBe(400);
      expect((await fetch(`${base}/api/screener/coin/NOPE123/summary`)).status).toBe(404);
      expect((await fetch(`${base}/api/screener/coin/${row.coin}/summary`, { headers: { "x-not-owner": "1" } })).status).toBe(404);
    } finally {
      if (had) process.env.ANTHROPIC_API_KEY = had;
    }
  });

  it("does not exist for anyone but the owner", async () => {
    const r = await fetch(`${base}/api/screener`, { headers: { "x-not-owner": "1" } });
    expect(r.status).toBe(404);
    const c = await fetch(`${base}/api/screener/coin/SOL`, { headers: { "x-not-owner": "1" } });
    expect(c.status).toBe(404);
  });

  it("takes an hourly snapshot, once an hour", async () => {
    const { takeSnapshot } = await import("../server/screener");
    // The run just wrote one: nothing to do.
    expect(await takeSnapshot()).toBeNull();
    // A little over the hour: at fifty minutes it landed between two hourly runs, and the second measured against it.
    expect(await takeSnapshot(() => Date.now() + 51 * 60_000)).toBeNull();
    const later = await takeSnapshot(() => Date.now() + 66 * 60_000);
    expect(later?.perps).toBe(7);
  });

  it("asked the venue no more than the runs, the snapshot and the bias board needed", () => {
    // Two runs and one hourly snapshot; no builder book asked for by either run.
    expect(calls.filter((c) => c.startsWith("metaAndAssetCtxs")).length).toBe(3);
    expect(calls.filter((c) => c.startsWith("perpDexs")).length).toBe(0);
    expect(calls.filter((c) => c === "candleSnapshot:SOL:1h").length).toBe(2);
    // Run one: the universe, BTC twice, SOL and ETH twice, DOGE once (its hourly read failed).
    // Run two: the universe, BTC, SOL and ETH once each (the hours since the last bar), DOGE twice.
    // The bias board asked the venue for the daily candles of the two indices and two metals the runs did not read,
    // and in the first hour of a UTC day for BTC's and ETH's too: no hour of today has closed yet.
    expect(infoCalls).toBe(8 + 6 + 1 + (new Date().getUTCHours() === 0 ? 6 : 4));
  });

  it("starts a run from the Update route and nowhere else on the server", () => {
    const from = readdirSync("server").filter((f) => f.endsWith(".ts")).flatMap((f) => (readFileSync(`server/${f}`, "utf8").match(/(?<!function )runScreener\(/g) ?? []).map(() => f));
    expect(from).toEqual(["screener-routes.ts"]);
  });

  it("pins a coin found by the search under the volume line: on the chart now, in every run after, until unpinned", async () => {
    const post = (path: string, method = "POST") => fetch(`${base}${path}`, { method });
    expect((await post("/api/screener/pin/LIGHTER")).status).toBe(404);
    expect((await post("/api/screener/pin/USDC")).status).toBe(400);
    const pinned = await (await post("/api/screener/pin/tiny")).json();
    // By the venue's own name, with its candles read straight away.
    expect(pinned.coin).toBe("TINY");
    expect(pinned.settings.pinned).toEqual(["TINY"]);
    const lines = await get("/api/screener/series?tf=1D&coins=TINY");
    expect(lines.lines.TINY?.length).toBeGreaterThan(80);
    const asked = await get("/api/screener/lookup/TINY");
    expect(asked).toMatchObject({ where: "under-volume", pinned: true, canPin: false });
    // The next run reads it whatever its volume, marked as pinned.
    const { runScreener } = await import("../server/screener");
    const run = await runScreener({ force: true });
    expect(run.rows.find((r) => r.coin === "TINY")).toMatchObject({ pinned: true });
    expect(run.rows.find((r) => r.coin === "SOL")?.pinned).toBeUndefined();
    // A settings save leaves the pins alone; unpinning takes it out of the next run.
    await fetch(`${base}/api/screener/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ rvolMin: 1.5 }) });
    expect((await get("/api/screener/settings")).pinned).toEqual(["TINY"]);
    expect((await (await post("/api/screener/pin/TINY", "DELETE")).json()).pinned).toEqual([]);
    const after = await runScreener({ force: true });
    expect(after.rows.some((r) => r.coin === "TINY")).toBe(false);
  });

  it("scans any listed coin on every timeframe: the run's row when it has one, measured now when it does not", async () => {
    const { latestScreenerRun } = await import("../server/screener");
    const run = (await latestScreenerRun())!;
    // In the run: its row from the run, every timeframe, with a structure stop for each.
    const sol = await get("/api/screener/scan/sol");
    expect(sol).toMatchObject({ coin: "SOL", source: "run", at: run.at, universe: run.rows.length });
    const fromRun = run.rows.find((r) => r.coin === "SOL")!;
    for (const tf of ["1h", "4h", "12h", "1D", "1W", "1M"]) {
      expect(sol.row.tf[tf]).toEqual(fromRun.tf[tf]);
      expect(sol.stops[tf]).toHaveProperty("stop");
    }
    expect(sol.stops["1D"].stop).toEqual(expect.any(Number));

    // Under the volume line and not pinned, so not in the run: read now, measured the same way, ranked against the run.
    expect(run.rows.some((r) => r.coin === "TINY")).toBe(false);
    const tiny = await get("/api/screener/scan/TINY");
    expect(tiny).toMatchObject({ coin: "TINY", source: "scanned", universe: run.rows.length + 1, barsTo: run.barsTo });
    expect(tiny.row.tf["1D"].rs).toEqual(expect.any(Number));
    expect(tiny.row.price["1D"].rsi).toEqual(expect.any(Number));
    expect(tiny.row.flags["1D"]).toHaveProperty("candidate");
    expect(tiny.row.signals["1D"]).toHaveProperty("score");
    // The run's alt basket is not rebuilt for one coin.
    expect(tiny.row.price["1D"].rsBasket).toBeNull();
    // Scanning does not pin it.
    expect((await get("/api/screener/settings")).pinned).toEqual([]);

    // Not a coin, not an alt, not listed.
    expect((await fetch(`${base}/api/screener/scan/USDC`)).status).toBe(400);
    expect((await fetch(`${base}/api/screener/scan/LIGHTER`)).status).toBe(404);
    expect((await fetch(`${base}/api/screener/scan/no%20such`)).status).toBe(400);
  });

  it("never takes an old update for now: the daily bias, a coin's scan, the chat's candles", async () => {
    const { latestScreenerRun, storedSeries } = await import("../server/screener");
    const { biasBoard } = await import("../server/screener-bias");
    const { candlesFor } = await import("../server/chat");
    const run = (await latestScreenerRun())!;
    const was = { id: run.id, at: run.at, barsTo: run.barsTo };
    const [sol, btc] = [await storedSeries("SOL"), await storedSeries("BTC")];
    const full = [sol, btc].map((s) => ({ ...s }));
    const count = (c: string) => calls.filter((x) => x === c).length;
    const midnight = (Math.floor(Date.now() / DAY) + 1) * DAY;
    /** The last update made at `at`, the clock now at `now`. */
    const updated = (at: number, now: number) => {
      vi.setSystemTime(now);
      Object.assign(run, { id: run.id - 1, at: new Date(at).toISOString(), barsTo: Math.floor(at / HOUR) * HOUR });
      for (const [s, coin] of [[sol, "SOL"], [btc, "BTC"]] as const) Object.assign(s, { "1h": parseScreenerCandles(candles(coin, "1h", at - 30 * DAY, at)), "1d": parseScreenerCandles(candles(coin, "1d", at - 640 * DAY, at)) });
    };
    const board = async (askVenue: boolean) => (await biasBoard({ askVenue })).markets.find((m) => m.coin === "BTC")!;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Updated two hours before now, on the other side of midnight; then at noon the day before.
      for (const [at, now] of [[midnight - 30 * 60_000, midnight + 90 * 60_000], [midnight + 12 * HOUR, midnight + DAY + 10.2 * HOUR]]) {
        updated(at, now);
        const before = count("candleSnapshot:BTC:1d");
        // A visitor asks the venue for nothing, and is not shown the day of the update as today.
        expect(await board(false)).toMatchObject({ bias: null, error: "Not read today" });
        expect(count("candleSnapshot:BTC:1d")).toBe(before);
        const fresh = await board(true);
        expect(count("candleSnapshot:BTC:1d")).toBe(before + 1);
        expect(fresh.bias!.levels.price).toBeCloseTo(closes.BTC(Math.floor(now / DAY), "1d"), 6);
        // Then the visitor sees what the owner's look read.
        expect(await board(false)).toEqual(fresh);
      }
      const now = midnight + DAY + 10.2 * HOUR;
      // The chat's own read refused once: its fallback is as fresh.
      failOnce.add("SOL");
      expect((await candlesFor("SOL", "1h")).at(-1)!.t).toBe(midnight + DAY + 9 * HOUR);
      expect(failOnce.size).toBe(0);
      const hours = [sol["1h"].length, btc["1h"].length];
      expect(await get("/api/screener/scan/SOL")).toMatchObject({ source: "scanned", barsTo: midnight + DAY + 10 * HOUR });
      // BTC read once for the hour's scans, and the series the old run is drawn from have not moved.
      const yard = count("candleSnapshot:BTC:1h");
      await get("/api/screener/scan/ETH");
      expect(count("candleSnapshot:BTC:1h")).toBe(yard);
      expect([sol["1h"].length, btc["1h"].length]).toEqual(hours);
      expect((await storedSeries("SOL"))["1h"].at(-1)!.t).toBe(midnight + 12 * HOUR);
      // An update five minutes into the last hour: BTC's bar for it was barely begun, so it is read again.
      vi.setSystemTime(now + HOUR);
      updated(midnight + DAY + 10 * HOUR + 5 * 60_000, now + HOUR);
      await get("/api/screener/scan/TINY");
      expect(count("candleSnapshot:BTC:1h")).toBe(yard + 1);
    } finally {
      vi.useRealTimers();
      Object.assign(run, was);
      [sol, btc].forEach((s, i) => Object.assign(s, full[i]));
    }
  });

  it("keeps the latest run however old it is, and clears the ones before it with the hourly snapshot", async () => {
    const { latestScreenerRun, takeSnapshot } = await import("../server/screener");
    const { screenerStore } = await import("../server/storage");
    const run = (await latestScreenerRun())!;
    const older = () => screenerStore.runNear(new Date(new Date(run.at).getTime() - 1).toISOString(), "2000-01-01");
    expect(await older()).not.toBeNull();
    // Nine days with no update: past the week runs are kept.
    expect(await takeSnapshot(() => Date.now() + 9 * DAY)).not.toBeNull();
    expect(await older()).toBeNull();
    expect((await screenerStore.latestRun())?.id).toBe(run.id);
  });
});

describe("a run's shelf of measured bars", () => {
  const same = (a: ScreenerCandle[], b: ScreenerCandle[]) => {
    expect(a.length).toBe(b.length);
    a.forEach((x, i) => (["t", "o", "h", "l", "c", "v"] as const).forEach((k) => expect(Object.is(x[k], b[i][k]), `${i}.${k}`).toBe(true)));
  };
  const bar = (t: number, x: number): ScreenerCandle => ({ t, o: x, h: x * 1.01, l: x / 3, c: x + 0.1, v: x * 1e9 });

  it("reads back the bars that were put, to the last bit, also once it has grown", async () => {
    const { BarShelf } = await import("../server/screener");
    const shelf = new BarShelf(2);
    const odd: ScreenerCandle[] = [bar(1798290000000, 0.1 + 0.2), { t: 0, o: -0, h: Number.MAX_VALUE, l: Number.MIN_VALUE, c: NaN, v: Infinity }, bar(3600_000, 1e-9)];
    const many = Array.from({ length: 700 }, (_, i) => bar(i * 3600_000, 90000.123456789 / (i + 1)));
    const a = shelf.put(odd);
    const b = shelf.put(many);
    const none = shelf.put([]);
    same(shelf.get(a), odd);
    same(shelf.get(b), many);
    expect(shelf.get(none)).toEqual([]);
    expect(Object.keys(shelf.get(a)[0])).toEqual(["t", "o", "h", "l", "c", "v"]);
    const s = shelf.getSeries(shelf.putSeries({ "1h": many, "1d": odd }));
    same(s["1h"], many);
    same(s["1d"], odd);
  });

  it("keeps bars that hold anything but numbers as they are", async () => {
    const { BarShelf } = await import("../server/screener");
    const shelf = new BarShelf(8);
    const stored = [bar(0, 1), { ...bar(3600_000, 2), v: null as unknown as number }];
    expect(shelf.get(shelf.put(stored))).toBe(stored);
  });
});

describe.skipIf(!DB)("a run measured from the shelf", () => {
  it("makes the rows it makes from the bars themselves", async () => {
    const { runScreener, BarShelf } = await import("../server/screener");
    const at = Date.now();
    const shelved = vi.spyOn(BarShelf.prototype, "put");
    const packed = await runScreener({ force: true, now: () => at });
    // Every coin's hours and days went on the shelf, and came off it as numbers.
    expect(shelved.mock.calls.length).toBe(2 * packed.rows.filter((r) => !r.error).length);
    expect(shelved.mock.results.every((r) => !Array.isArray(r.value))).toBe(true);
    // The same run with the shelf handing back the very bars it was given: what a run was before.
    shelved.mockImplementation((bars) => bars);
    const plain = await runScreener({ force: true, now: () => at });
    shelved.mockRestore();
    expect(plain.rows.some((r) => r.tf["1h"].rs != null && r.price["1D"].rsi != null)).toBe(true);
    expect(JSON.stringify(packed.rows)).toBe(JSON.stringify(plain.rows));
    expect(packed.breadth).toBe(plain.breadth);
    expect(packed.anomalies).toEqual(plain.anomalies);
  });
});

describe("a run's arithmetic made cheaper", () => {
  // A small generator of the same numbers every time.
  const rnd = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);
  const same = (a: unknown, b: unknown) => expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  const noisy = (n: number, step: number, seed: number, odd = false): ScreenerCandle[] => {
    const r = rnd(seed);
    return Array.from({ length: n }, (_, i) => {
      const c = 50 + r() * 50;
      const bar = { t: T0 + i * step, o: c * 0.99, h: c * (1 + r() / 10), l: c * (1 - r() / 10), c, v: r() * 1000 };
      // What a bad answer leaves behind: a close of nothing, a gap, a repeat, a high that is not a number.
      if (odd && i % 13 === 5) bar.c = 0;
      if (odd && i % 17 === 3) bar.h = NaN;
      if (odd && i % 19 === 7) bar.t -= step;
      if (odd && i % 23 === 11) bar.t += step / 2;
      return bar;
    });
  };

  it("takes the blocks' closes, highs and lows as it did when it copied each block out", async () => {
    const { blocksOf } = await import("../shared/screener");
    const before = (candles: ScreenerCandle[], L: number, n: number) => {
      const c: number[] = [];
      const h: number[] = [];
      const l: number[] = [];
      for (let end = candles.length - 1, k = 0; end - L + 1 >= 0 && k < n; end -= L, k++) {
        const b = candles.slice(end - L + 1, end + 1);
        c.unshift(b[b.length - 1].c);
        h.unshift(Math.max(...b.map((x) => x.h)));
        l.unshift(Math.min(...b.map((x) => x.l)));
      }
      return { c, h, l };
    };
    const strange = noisy(40, HOUR, 5, true);
    strange[7] = { ...strange[7], h: null as unknown as number, l: undefined as unknown as number };
    strange[9] = { ...strange[9], h: -0, l: 0 };
    for (const bars of [noisy(720, HOUR, 1), noisy(721, HOUR, 2, true), noisy(3, HOUR, 3), strange, []])
      for (const L of [1, 4, 7, 12, 24, 30, 800]) for (const n of [0, 1, 20, 80]) same(blocksOf(bars, L, n), before(bars, L, n));
    expect(Object.is(blocksOf(strange, 1, 40).h[9], before(strange, 1, 40).h[9])).toBe(true);
  });

  it("rates the universe as it did when it counted every coin against every other", () => {
    const before = (rows: Parameters<typeof rsRatings>[0], tf: "1D" | "1W" | "1M") => {
      const have = rows.filter((r) => r.rs[tf] != null);
      const sorted = have.map((r) => r.rs[tf]!).sort((a, b) => a - b);
      return have.map((r) => sorted.filter((v) => v <= r.rs[tf]!).length / sorted.length);
    };
    const r = rnd(9);
    const pick = (i: number, strange: boolean) => (i % 11 === 0 ? null : strange && i % 7 === 0 ? [Infinity, -Infinity, NaN][i % 3] : Math.round(r() * 40) / 100 - 0.2);
    for (const strange of [false, true]) {
      const rows = Array.from({ length: 150 }, (_, i) => ({ coin: `C${i}`, rs: { "1D": pick(i, strange), "1W": pick(i + 1, strange), "1M": pick(i + 2, strange) } }));
      const got = rsRatings(rows);
      // The rating is the blend of the three places; with only one timeframe given it is that place alone.
      for (const tf of ["1D", "1W", "1M"] as const) {
        const alone = rsRatings(rows.map((x) => ({ coin: x.coin, rs: { "1D": null, "1W": null, "1M": null, [tf]: x.rs[tf] } })));
        const places = before(rows, tf);
        rows.filter((x) => x.rs[tf] != null).forEach((x, i) => expect(alone.get(x.coin), `${tf} ${x.coin}`).toBe(Math.max(1, Math.min(99, Math.round(places[i] * 99)))));
      }
      expect(got.size).toBe(rows.filter((x) => x.rs["1D"] != null || x.rs["1W"] != null || x.rs["1M"] != null).length);
    }
  });

  it("reads a coin against a yardstick whose closes are held as it does against one whose are not", async () => {
    const { holdCloses, strengthOf, rsOver } = await import("../shared/screener");
    const alt = { "1h": noisy(720, HOUR, 21, true), "1d": noisy(640, DAY, 22, true) };
    const yard = () => ({ "1h": noisy(700, HOUR, 23, true), "1d": noisy(650, DAY, 24, true) });
    const plain = yard();
    const held = yard();
    holdCloses(held["1h"]);
    holdCloses(held["1d"]);
    const read = (y: typeof plain) => ({
      ratio: ratioSeries(alt["1h"], y["1h"]),
      tf: coinMetrics(alt, y, 0.4),
      pairs: pairedReturns(alt["1h"], y["1h"]),
      strength: strengthOf(alt, y),
      alpha: TIMEFRAMES.map((tf) => alphaOver(alt["1h"], y["1h"], tf === "1h" ? 1 : 24, 0.8)),
    });
    same(read(held), read(plain));
    expect(read(plain).ratio.length).toBeGreaterThan(400);
    // The one number the readings against ETH and the basket keep is the number the whole timeframe gave.
    for (const y of [plain, { "1h": noisy(30, HOUR, 25), "1d": [] as ScreenerCandle[] }])
      for (const tf of TIMEFRAMES) for (const b of ["1h", "1d"] as const) expect(rsOver(ratioSeries(alt[b], y[b]), tf)).toBe(tfMetrics(ratioSeries(alt[b], y[b]), tf).rs);
  });

  it("makes the basket and the flags in steps, one a coin, with the same answer whoever takes the steps", async () => {
    const { basketSteps, flagSteps } = await import("../shared/screener");
    const alts = Array.from({ length: 12 }, (_, i) => ({ candles: noisy(200 - i * 5, HOUR, 40 + i, i % 3 === 0), weight: i === 4 ? 0 : 1 + i }));
    const steps = basketSteps(alts);
    let n = 0;
    let end = steps.next();
    for (; !end.done; end = steps.next()) n++;
    same(end.value, basketSeries(alts));
    // A stop after each coin read, each coin weighed and each timestamp.
    expect(n).toBeGreaterThanOrEqual(11 + 11 + (end.value as ScreenerCandle[]).length);
    const row = (coin: string, rs: number): ScreenerRow =>
      ({ coin, mark: 1, volume24h: 1, fundingHourly: 0, fundingAnnual: rs, openInterest: 1, oiChange: 0.5, leverageDriven: false, tf: Object.fromEntries(TIMEFRAMES.map((tf) => [tf, { rs, accel: "up", breakout: false, rvol: 2, breakoutLevel: null }])), flags: {}, price: {}, signals: {}, positioning: null, error: null, bars: { "1h": 1, "1d": 1 } }) as unknown as ScreenerRow;
    const rows = [...Array.from({ length: 15 }, (_, i) => row(`C${i}`, i / 100 - 0.05)), ...Array.from({ length: 12 }, (_, i) => row(`xyz:S${i}`, i / 300))];
    const flags = flagSteps(rows, DEFAULT_SCREENER_SETTINGS);
    let stops = 0;
    let done = flags.next();
    for (; !done.done; done = flags.next()) stops++;
    same(done.value, flagRows(rows, DEFAULT_SCREENER_SETTINGS));
    expect(stops).toBeGreaterThanOrEqual(rows.length);
  });
});

describe.skipIf(!DB)("a run that gives the rest of the server its turns", () => {
  it("makes no two coins' rows without a turn between, shows the last run and starts no second one meanwhile, and saves what it saved in one go", async () => {
    const { runScreener, latestScreenerRun, setScreenerTurnEvery, BarShelf } = await import("../server/screener");
    const { screenerStore } = await import("../server/storage");
    const at = Date.now();
    // Never a turn: the arithmetic in one go, as it was.
    setScreenerTurnEvery(Infinity);
    const inOneGo = await runScreener({ force: true, now: () => at });
    const bodyInOneGo = (await screenerStore.latestRun())!.body;

    // A turn at every step. A coin's bars come off the shelf once for its row (and once for ETH, before the rows).
    setScreenerTurnEvery(0);
    const offShelf = vi.spyOn(BarShelf.prototype, "getSeries");
    const seen: number[] = [];
    const meanwhile: { same: boolean; latest: Promise<{ id: number } | null> }[] = [];
    let on = true;
    const started = runScreener({ force: true, now: () => at });
    const watch = () => {
      if (!on) return;
      const n = offShelf.mock.calls.length;
      if (seen[seen.length - 1] !== n) {
        seen.push(n);
        // Asked in the middle of the arithmetic: the run that is on, and the run before it.
        if (n > 0) meanwhile.push({ same: runScreener({ force: true }) === started, latest: latestScreenerRun() });
      }
      setImmediate(watch);
    };
    watch();
    const inTurns = await started;
    on = false;
    const total = offShelf.mock.calls.length;
    offShelf.mockRestore();
    setScreenerTurnEvery(8);

    // Every count from none to all was there to be seen: something else ran between any two coins.
    expect(total).toBeGreaterThanOrEqual(3);
    expect(seen).toEqual(Array.from({ length: total + 1 }, (_, i) => i));
    expect(meanwhile.length).toBe(total);
    expect(meanwhile.every((m) => m.same)).toBe(true);
    for (const m of meanwhile.slice(0, -1)) expect((await m.latest)?.id).toBe(inOneGo.id);

    // And the turns changed nothing: the same rows, and the same text saved, to the letter.
    expect(JSON.stringify(inTurns.rows)).toBe(JSON.stringify(inOneGo.rows));
    expect(inTurns.breadth).toBe(inOneGo.breadth);
    const saved = (await screenerStore.latestRun())!;
    expect(saved.id).toBe(inTurns.id);
    expect(saved.body).toBe(bodyInOneGo);
    expect(saved.body).toBe(JSON.stringify({ barsTo: inTurns.barsTo, fullReads: inTurns.fullReads, breadth: inTurns.breadth, btc: inTurns.btc, flowStatus: inTurns.flowStatus, liqStatus: inTurns.liqStatus, spotStatus: inTurns.spotStatus, anomalies: inTurns.anomalies, rows: inTurns.rows }));
  });
});
