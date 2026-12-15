/**
 * Positioning under the Terminal's chart, summed across the main exchanges
 * from Coinalyze's history (read on the server, owner only):
 *
 * - Aggregated CVD: taker buys minus taker sells, in dollars, cumulative.
 * - Taker delta: the same per bar.
 * - Long/short ratio: each exchange's account ratio, averaged weighted by
 *   that exchange's open interest.
 * - Net longs / net shorts: each bar's OI change counted as longs or shorts
 *   by the aggressive side (oiOnBars' reading), summed.
 *
 * Coinalyze's points carry the start of their interval; their close (OI,
 * ratio) is the reading at the interval's end. Volumes are in the market's
 * own unit (`denom`): base-asset volumes are made dollars with the point's
 * close, so contracts sized differently (PEPE and 1000PEPE) add up.
 */
import { barDelta, oiOnBars, type FlowBar, type OiPoint } from "./terminal-flow";

/** One futures market as Coinalyze lists it (/future-markets), trimmed. */
export interface CzMarket {
  symbol: string;
  exchange: string;
  base: string;
  quote: string;
  perp: boolean;
  /** What OI and volume are counted in. */
  denom: "base" | "quote";
  hasLs: boolean;
  hasOhlcv: boolean;
  hasBuySell: boolean;
}

/** One Coinalyze OHLCV point: interval start (ms), close, volume and taker buy volume in the market's unit. */
export interface CzCandle {
  t: number;
  o: number;
  c: number;
  v: number;
  bv: number;
}

/** One market's history, as the server hands it to the chart. */
export interface PosSeries {
  symbol: string;
  exchange: string;
  denom: "base" | "quote";
  candles: CzCandle[];
  /** Open interest in USD, at the interval's start (the reading is at its end). */
  oi: { t: number; usd: number }[];
  /** Longs over shorts, by accounts. */
  ls: { t: number; r: number }[];
}

export interface PositioningData {
  /** False when the server has no key: nothing to draw, nothing to say. */
  on: boolean;
  /** Coinalyze's step, ms. */
  stepMs: number;
  series: PosSeries[];
}

export const EMPTY_POSITIONING: PositioningData = { on: false, stepMs: 0, series: [] };

/** A coin's name without a contract multiplier or Hyperliquid's "k": 1000PEPE, kPEPE → PEPE. */
export function normBase(s: string): string {
  let x = s.trim();
  if (/^k[A-Z]/.test(x)) x = x.slice(1);
  return x.toUpperCase().replace(/^1000+(?=[A-Z])/, "").replace(/^1M(?=[A-Z])/, "");
}

/**
 * The coin behind a chart's market, or null where Coinalyze has none to
 * offer (Hyperliquid's builder books, "xyz:ANT").
 */
export function coinOfChart(symbol: string, venue: "binance" | "hyperliquid"): string | null {
  const s = symbol.trim();
  if (!s || s.includes(":")) return null;
  const base = venue === "binance" ? s.toUpperCase().replace(/(USDT|USDC|BUSD|USD)$/, "") : s;
  const n = normBase(base);
  return /^[A-Z0-9]{1,20}$/.test(n) ? n : null;
}

/** Quotes in order of preference: the deepest stablecoin perp first. */
const QUOTE_RANK = ["USDT", "USDC", "USD"];

/**
 * One perpetual per exchange for a coin: stable-quoted before the rest, and
 * one with taker buy volume before one without. Exchanges not listing it are
 * left out.
 */
export function pickMarkets(markets: CzMarket[], coin: string, exchanges: string[]): CzMarket[] {
  const want = normBase(coin);
  const out: CzMarket[] = [];
  for (const ex of exchanges) {
    const ok = markets.filter((m) => m.exchange === ex && m.perp && m.hasOhlcv && normBase(m.base) === want);
    if (!ok.length) continue;
    const rank = (m: CzMarket) => (m.hasBuySell ? 0 : 10) + (QUOTE_RANK.includes(m.quote) ? QUOTE_RANK.indexOf(m.quote) : 5);
    out.push([...ok].sort((a, b) => rank(a) - rank(b))[0]);
  }
  return out;
}

const MIN = 60_000;
const CZ_STEPS: [string, number][] = [
  ["1min", MIN],
  ["5min", 5 * MIN],
  ["15min", 15 * MIN],
  ["30min", 30 * MIN],
  ["1hour", 60 * MIN],
  ["2hour", 120 * MIN],
  ["4hour", 240 * MIN],
  ["6hour", 360 * MIN],
  ["12hour", 720 * MIN],
  ["daily", 1440 * MIN],
];

/** Coinalyze's interval for a chart's bar: the longest one that fits a whole number of times into the bar. */
export function czIntervalFor(barMs: number): { interval: string; ms: number } {
  let best = CZ_STEPS[0];
  for (const s of CZ_STEPS) if (s[1] <= barMs && barMs % s[1] === 0) best = s;
  return { interval: best[0], ms: best[1] };
}

/** Coinalyze keeps about 1500 intraday points: how far back to ask so the chart's bars are covered. */
export function czWindow(now: number, barMs: number, stepMs: number, bars = 500): { from: number; to: number } {
  const points = Math.min(1500, Math.ceil((bars * barMs) / stepMs));
  return { from: now - points * stepMs, to: now };
}

/** Index of the chart bar a time falls in (bars sorted, each barMs long), or -1. */
function barIndex(times: number[], barMs: number, t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  if (!times.length || t < times[0] || t >= times[hi] + barMs) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return t < times[lo] + barMs ? lo : -1;
}

/**
 * One market's candles put on the chart's bars, in dollars: volumes summed
 * per bar, the open of the first point and the close of the last. A bar the
 * market has no point in gets no volume (and NaN prices).
 */
export function candlesOnBars(times: number[], barMs: number, s: Pick<PosSeries, "candles" | "denom">): FlowBar[] {
  const out: FlowBar[] = times.map((t) => ({ t, o: NaN, h: NaN, l: NaN, c: NaN }));
  for (const k of s.candles) {
    const i = barIndex(times, barMs, k.t);
    if (i < 0) continue;
    const usd = s.denom === "base" ? k.c : 1;
    if (!Number.isFinite(k.v) || !Number.isFinite(k.bv) || !(usd > 0)) continue;
    const b = out[i];
    if (!Number.isFinite(b.o)) b.o = k.o;
    b.c = k.c;
    b.v = (b.v ?? 0) + k.v * usd;
    b.tb = (b.tb ?? 0) + k.bv * usd;
  }
  return out;
}

/** Per bar: taker buys minus sells in dollars, summed across the markets; NaN where none has the bar. */
export function deltaAcross(times: number[], barMs: number, series: PosSeries[]): number[] {
  const out = new Array<number>(times.length).fill(NaN);
  for (const s of series) {
    const d = barDelta(candlesOnBars(times, barMs, s));
    for (let i = 0; i < d.length; i++) if (Number.isFinite(d[i])) out[i] = (Number.isFinite(out[i]) ? out[i] : 0) + d[i];
  }
  return out;
}

/** Cumulative of a per-bar series from its first value; gaps carry the last sum. */
export function cumulative(d: number[]): number[] {
  let sum = NaN;
  return d.map((x) => {
    if (Number.isFinite(x)) sum = (Number.isFinite(sum) ? sum : 0) + x;
    return sum;
  });
}

/** A reading stamped at its interval's start, moved to its end, where it was read. */
const atEnd = <T extends { t: number }>(pts: T[], stepMs: number): T[] => pts.map((p) => ({ ...p, t: p.t + stepMs })).sort((a, b) => a.t - b.t);

/** The last reading at or before each bar's close, not older than two bars (or two steps); NaN where none. */
function lastOnBars(times: number[], barMs: number, pts: { t: number; v: number }[], stepMs: number): number[] {
  const out = new Array<number>(times.length).fill(NaN);
  let j = -1;
  for (let i = 0; i < times.length; i++) {
    const end = times[i] + barMs;
    while (j + 1 < pts.length && pts[j + 1].t <= end) j++;
    if (j < 0) continue;
    if (end - pts[j].t > Math.max(barMs, stepMs) * 2) continue;
    out[i] = pts[j].v;
  }
  return out;
}

/**
 * The long/short ratio per bar: each exchange's ratio at the bar's close,
 * averaged weighted by its open interest then. An exchange without an OI
 * reading for the bar does not count; NaN where none does.
 */
export function lsAcross(times: number[], barMs: number, series: PosSeries[], stepMs: number): number[] {
  const num = new Array<number>(times.length).fill(0);
  const den = new Array<number>(times.length).fill(0);
  for (const s of series) {
    if (!s.ls.length || !s.oi.length) continue;
    const r = lastOnBars(times, barMs, atEnd(s.ls, stepMs).map((p) => ({ t: p.t, v: p.r })), stepMs);
    const w = lastOnBars(times, barMs, atEnd(s.oi, stepMs).map((p) => ({ t: p.t, v: p.usd })), stepMs);
    for (let i = 0; i < times.length; i++) {
      if (!(r[i] > 0) || !(w[i] > 0)) continue;
      num[i] += r[i] * w[i];
      den[i] += w[i];
    }
  }
  return num.map((n, i) => (den[i] > 0 ? n / den[i] : NaN));
}

/**
 * Net longs and net shorts per bar, cumulative from the first bar, in
 * dollars. Each exchange's OI change in a bar is counted to longs or shorts
 * by who was aggressive on that exchange (oiOnBars): OI up with buyers is
 * longs opening, with sellers shorts opening; OI down with buyers is shorts
 * closing, with sellers longs closing. A bar an exchange has no trades in
 * adds nothing from it.
 */
export function netAcross(times: number[], barMs: number, series: PosSeries[], stepMs: number): { longs: number[]; shorts: number[] } {
  const longs = new Array<number>(times.length).fill(0);
  const shorts = new Array<number>(times.length).fill(0);
  const seen = new Array<boolean>(times.length).fill(false);
  const at = new Map(times.map((t, i) => [t, i]));
  for (const s of series) {
    if (!s.oi.length) continue;
    const bars = candlesOnBars(times, barMs, s);
    const oi: OiPoint[] = atEnd(s.oi, stepMs);
    for (const b of oiOnBars(bars, barMs, oi)) {
      const i = at.get(b.t);
      if (i == null) continue;
      seen[i] = true;
      if (!Number.isFinite(bars[i].c) || b.state === "flat") continue;
      if (b.state === "longs-open" || b.state === "longs-close") longs[i] += b.change;
      else shorts[i] += b.change;
    }
  }
  let l = 0;
  let sh = 0;
  const outL = new Array<number>(times.length).fill(NaN);
  const outS = new Array<number>(times.length).fill(NaN);
  let started = false;
  for (let i = 0; i < times.length; i++) {
    if (seen[i]) started = true;
    if (!started) continue;
    l += longs[i];
    sh += shorts[i];
    outL[i] = l;
    outS[i] = sh;
  }
  return { longs: outL, shorts: outS };
}

/** Dollars, short: 668.8M, -1.25B, 12K. */
export function usdShort(x: number): string {
  const v = Math.abs(x);
  const t = v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0);
  return `${x < 0 ? "-" : ""}${t}`;
}

/**
 * Calls Coinalyze allows a key in a minute, and the share Edgeline spends:
 * the rest is room for a second chart and for retries.
 */
export const CZ_BUDGET_PER_MIN = 30;

/** How long until `n` more calls fit in the last minute's budget, ms (0: now). */
export function czWaitMs(spent: { at: number; n: number }[], now: number, n: number, budget = CZ_BUDGET_PER_MIN, blockedUntil = 0): number {
  if (blockedUntil > now) return blockedUntil - now;
  const live = spent.filter((s) => now - s.at < 60_000).sort((a, b) => a.at - b.at);
  let used = live.reduce((x, s) => x + s.n, 0);
  if (used + n <= budget) return 0;
  for (const s of live) {
    used -= s.n;
    if (used + n <= budget) return s.at + 60_000 - now;
  }
  return 60_000;
}
