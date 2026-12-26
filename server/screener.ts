/**
 * The relative-strength screener's run: the universe off Hyperliquid, two
 * series per coin, the arithmetic in shared/screener.ts, and the result in
 * the database for the page to read.
 *
 * Budget. Hyperliquid's REST limit is an aggregated weight of 1200 a minute
 * per IP; a candle request costs 20 plus one per 60 candles, every other
 * info request 20 (per the venue's docs, read through search since the
 * docs host is unreachable from the build sandbox). The run spends at most
 * WEIGHT_PER_MIN of the 1200, leaving the tracker's own reads on the same
 * IP their room. A 429 waits a minute and tries once more. One coin
 * failing is one row with an error on it; the run goes on.
 *
 * Cost per coin. The first time, two requests: thirty days of hourly bars
 * and 640 of daily (near 60 weight). After that, one small request: the
 * hourly bars since the stored series' last one (21 weight), merged into
 * the store; the daily series is the stored completed days plus the days
 * the hours cover, so it is not asked for again until the store has a gap
 * the hours cannot bridge. Bars still forming are left out of the
 * arithmetic, so every coin is measured at the same instant — the last
 * completed hour — whatever minute of the run it was fetched in; today's
 * daily bar is built from those hours.
 *
 * No schedule. A run starts only when the owner presses Update, and reads
 * crypto unless every market was asked for. What the clock below still does
 * for the screener is the hourly snapshot: one request, the open-interest
 * history the next run and the Terminal read. Updates are five minutes
 * apart at least; a failed run counts for it too, which is the back-off.
 */
import { hlInfo, HlHttpError } from "./hyperliquid";
import { screenerStore } from "./storage";
import { notifyAll } from "./events";
import { readBinanceFlow, readLiqMap, readSpotFlow, type FlowStatus, type LiqStatus, type SpotStatus } from "./flow";
import { findAnomalies, type Anomaly, type TopAccounts } from "@shared/flow";
import { parsePerpDexs } from "@shared/hyperliquid";
import { FLAG_REPEAT_MS, flagsOf, summarizeFlags, type FlagTrack } from "@shared/flag-track";
import type { PricePoint } from "@shared/ai-track";
import { assetClassOf, benchmarkKindOf, pickIndexBenchmarks } from "@shared/sectors";
import {
  PIN_LIMIT,
  annualizeFunding,
  basketSteps,
  breadthOf,
  coinMetrics,
  alphaOver,
  strengthOf,
  emptyPrice,
  emptySignals,
  oiRead,
  priceReadings,
  ratioSeries,
  rsiExtremes,
  rsOver,
  TF_SPEC,
  TIMEFRAMES,
  type Positioning,
  type Timeframe,
  completeBars,
  DAY_MS,
  deriveDaily,
  emptyFlags,
  emptyMetrics,
  exitPlan,
  flagRows,
  flagSteps,
  holdCloses,
  HOUR_MS,
  mergeBars,
  NOT_AN_ALT,
  parseScreenerCandles,
  readScreenerSettings,
  type ScreenerCandle,
  type ScreenerRow,
  type ScreenerSettings,
} from "@shared/screener";
import { registerCache } from "./meter";

const HOURLY_DAYS = 30;
/** Enough daily bars for twenty 30-day blocks and the one being measured. */
const DAILY_DAYS = 640;
/** Room on a run's shelf for a coin's measured bars: a month of hours and the days. It grows if a coin has more. */
const SHELF_BARS = HOURLY_DAYS * 24 + DAILY_DAYS + 8;
const KEEP_DAYS = 60;
/** Runs are a table each; only the latest is read, so a week is plenty. */
const RUNS_KEEP_DAYS = 7;
/** The fine liquidation maps behind the Terminal's heatmap: two weeks of hourly reads. */
const LIQ_KEEP_DAYS = 14;
/** Snapshots stay hourly for a week; older ones are thinned to one every four hours (see thinSnapshots). */
const HOURLY_SNAPSHOT_DAYS = 7;
const THIN_STEP_MS = 4 * 60 * 60_000;
/** Thinning reads every older stamp: a few times a day is plenty. */
const THIN_EVERY_MS = 6 * 60 * 60_000;
let thinnedAt = 0;
export const COOLDOWN_MS = 5 * 60_000;
const WEIGHT_PER_MIN = Number(process.env.SCREENER_WEIGHT_PER_MIN ?? "900");
const RETRY_AFTER_429_MS = Number(process.env.SCREENER_RETRY_MS ?? "60000");

export type Series = { "1h": ScreenerCandle[]; "1d": ScreenerCandle[] };

export interface ScreenerRun {
  id: number;
  at: string;
  /** The last completed hour the bars run to: the instant every coin was measured at. */
  barsTo: number;
  tookMs: number;
  errors: number;
  universe: number;
  /** How many coins needed the full two-request read rather than the small incremental one. */
  fullReads: number;
  /** The share of alts whose BTC ratio is above its 20-day average: the breadth of the tape. */
  breadth: number | null;
  /** BTC itself over a day and a week, for the regime. */
  btc: { d1: number | null; w1: number | null };
  /** How the Binance flow pass and the liquidation map went. */
  flowStatus: FlowStatus | null;
  liqStatus: LiqStatus | null;
  /** How the spot-flow pass went: the taker flow the server reads itself. */
  spotStatus?: SpotStatus | null;
  /** What stands out across the universe, worst first. */
  anomalies: Anomaly[];
  settings: ScreenerSettings;
  rows: ScreenerRow[];
}

export interface ScreenerStatus {
  running: boolean;
  startedAt: string | null;
  /** Coins done so far in the run that is on, for the progress line, and which pass it is in. */
  progress: { done: number; total: number } | null;
  phase: string | null;
  lastError: string | null;
  /** When a manual refresh may next be asked for. */
  nextAllowedAt: string | null;
}

/* ------------------------------- the asset contexts ------------------------------- */

export interface AssetCtx {
  coin: string;
  funding: number | null;
  openInterest: number | null;
  dayNtlVlm: number | null;
  markPx: number | null;
  oraclePx: number | null;
  delisted: boolean;
}

/** Read `metaAndAssetCtxs`: `[{ universe: [{ name, szDecimals, isDelisted? }] }, [{ funding, openInterest, dayNtlVlm, markPx, ... }]]`, aligned by index. */
export function parseMetaAndAssetCtxs(json: unknown, dex?: string | null): AssetCtx[] {
  if (!Array.isArray(json) || json.length < 2) return [];
  const universe = Array.isArray((json[0] as any)?.universe) ? ((json[0] as any).universe as any[]) : [];
  const ctxs = Array.isArray(json[1]) ? (json[1] as any[]) : [];
  const n = (v: unknown) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : null;
  };
  const out: AssetCtx[] = [];
  universe.forEach((u, i) => {
    const c = ctxs[i] ?? {};
    if (typeof u?.name !== "string") return;
    // A builder book's coins are named with their book ("xyz:XYZ100"); one that comes bare is given it.
    const coin = dex && !u.name.includes(":") ? `${dex}:${u.name}` : u.name;
    out.push({ coin, funding: n(c.funding), openInterest: n(c.openInterest), dayNtlVlm: n(c.dayNtlVlm), markPx: n(c.markPx), oraclePx: n(c.oraclePx), delisted: u.isDelisted === true });
  });
  return out;
}

/* ------------------------------- the budget ------------------------------- */

/** A weight budget over a sliding minute: a request waits until its weight fits. */
class Budget {
  private spent: { at: number; w: number }[] = [];
  constructor(private perMinute: number) {}
  async take(weight: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.spent = this.spent.filter((s) => now - s.at < 60_000);
      const used = this.spent.reduce((s, x) => s + x.w, 0);
      if (used + weight <= this.perMinute || this.spent.length === 0) {
        this.spent.push({ at: now, w: weight });
        return;
      }
      const oldest = this.spent[0].at;
      await sleep(Math.max(50, oldest + 60_000 - now + 10));
    }
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const candleWeight = (bars: number) => 20 + Math.ceil(Math.max(1, bars) / 60);

/** One info request under the budget, with one retry after a rate limit. */
async function ask(budget: Budget, weight: number, body: Record<string, unknown>): Promise<unknown> {
  await budget.take(weight);
  try {
    return await hlInfo(body, 20_000, { lane: "background" });
  } catch (err) {
    if (err instanceof HlHttpError && err.status === 429) {
      await sleep(RETRY_AFTER_429_MS);
      await budget.take(weight);
      return await hlInfo(body, 20_000, { lane: "background" });
    }
    throw err;
  }
}

/** Builder books read per run, at most: each is one request, and a venue with fifty of them is not a reason to spend a minute's budget on the list. */
const MAX_BOOKS = 30;

/**
 * The venue's own perps, and when every market is asked for, the builder books' too
 * (stocks, indices, commodities). A book that does not answer is left out
 * of this run and the rest go on: the builder books are an addition, and
 * the alts are not held up for them.
 */
async function universeCtxs(budget: Budget, builderBooks: boolean): Promise<AssetCtx[]> {
  const main = parseMetaAndAssetCtxs(await ask(budget, 20, { type: "metaAndAssetCtxs" }));
  if (!builderBooks || main.length === 0) return main;
  let books: string[] = [];
  try {
    books = parsePerpDexs(await ask(budget, 20, { type: "perpDexs" })).slice(0, MAX_BOOKS);
  } catch {
    return main;
  }
  const out = main.slice();
  const have = new Set(main.map((c) => c.coin));
  for (const dex of books) {
    try {
      for (const c of parseMetaAndAssetCtxs(await ask(budget, 20, { type: "metaAndAssetCtxs", dex }), dex)) {
        // Only what is this book's own: an answer that repeats the main list adds nothing.
        if (!c.coin.startsWith(`${dex}:`) || have.has(c.coin)) continue;
        have.add(c.coin);
        out.push(c);
      }
    } catch (err: any) {
      console.error(`[screener] builder book ${dex}: ${String(err?.message ?? err).slice(0, 160)}`);
    }
  }
  return out;
}

async function candles(budget: Budget, coin: string, interval: "1h" | "1d", startTime: number, endTime: number): Promise<ScreenerCandle[]> {
  const bars = Math.ceil((endTime - startTime) / (interval === "1h" ? HOUR_MS : DAY_MS)) + 1;
  return parseScreenerCandles(await ask(budget, candleWeight(bars), { type: "candleSnapshot", req: { coin, interval, startTime: Math.floor(startTime), endTime: Math.floor(endTime) } }));
}

/**
 * Both series for a coin, as cheaply as the store allows: the hours since
 * the stored series' last bar (that bar read again, since it was still
 * forming), the days derived from the stored days and the hours, and the
 * full two-request read only when there is nothing to build on.
 */
async function fetchSeries(budget: Budget, coin: string, now: number, stored: Series | null): Promise<{ series: Series; full: boolean }> {
  const hourFrom = now - HOURLY_DAYS * DAY_MS;
  const lastStored = stored?.["1h"][stored["1h"].length - 1]?.t ?? null;
  let hourly: ScreenerCandle[];
  let full = false;
  if (stored && lastStored != null && lastStored >= hourFrom && stored["1h"].length >= 24) {
    const fresh = await candles(budget, coin, "1h", lastStored, now);
    hourly = mergeBars(stored["1h"], fresh, hourFrom);
  } else {
    hourly = await candles(budget, coin, "1h", hourFrom, now);
    full = true;
  }
  const dayFrom = now - DAILY_DAYS * DAY_MS;
  let daily = stored ? deriveDaily(stored["1d"], hourly, dayFrom) : null;
  if (!daily) {
    daily = await candles(budget, coin, "1d", dayFrom, now);
    full = true;
  }
  return { series: { "1h": hourly, "1d": daily }, full };
}

/* ------------------------------- the cache ------------------------------- */

/**
 * The process that writes the series is the one that serves them: the
 * latest run and every coin's series stay in memory, loaded from the
 * database once after boot and replaced as a run writes them.
 */
let latest: ScreenerRun | null | undefined;
const seriesCache = new Map<string, Series>();
/**
 * At most this many coins' series in memory, the least recently used let go: each is a month of hourly bars and
 * two years of daily ones, and every listed alt held at once was tens of megabytes on a 512 MB host. A coin let go
 * is read back from the database (on the same private network) the next time it is wanted.
 */
const SERIES_KEPT = 150;
function keepSeries(coin: string, s: Series): void {
  seriesCache.delete(coin);
  seriesCache.set(coin, s);
  while (seriesCache.size > SERIES_KEPT) {
    const oldest = seriesCache.keys().next().value;
    if (oldest == null) break;
    seriesCache.delete(oldest);
  }
}
registerCache("screenerSeries", () => seriesCache.size);
/** How many coins' series are in memory now: for the meter and tests. */
export const seriesKept = (): number => seriesCache.size;
export { SERIES_KEPT };

const parseSeries = (s: string | null): ScreenerCandle[] => {
  try {
    return s ? (JSON.parse(s) as ScreenerCandle[]) : [];
  } catch {
    return [];
  }
};

/** A coin's stored series; empty arrays when the coin was never fetched. */
export async function storedSeries(coin: string): Promise<Series> {
  const hit = seriesCache.get(coin);
  if (hit) {
    keepSeries(coin, hit);
    return hit;
  }
  const [h, d] = await Promise.all([screenerStore.series(coin, "1h"), screenerStore.series(coin, "1d")]);
  const s: Series = { "1h": parseSeries(h), "1d": parseSeries(d) };
  if (s["1h"].length || s["1d"].length) keepSeries(coin, s);
  return s;
}

/** The latest stored run, parsed; null before the first. */
export async function latestScreenerRun(): Promise<ScreenerRun | null> {
  if (latest !== undefined) return latest;
  const r = await screenerStore.latestRun();
  if (!r) return (latest = null);
  let body: any = {};
  try {
    body = JSON.parse(r.body);
  } catch {
    body = {};
  }
  const rows: ScreenerRow[] = (Array.isArray(body) ? body : Array.isArray(body.rows) ? body.rows : []).map((r: any) => ({
    ...r,
    price: r.price ?? emptyPrice(),
    signals: r.signals ?? emptySignals(),
    positioning: r.positioning ?? null,
  }));
  latest = {
    id: r.id,
    at: r.at,
    barsTo: Number(body.barsTo) || new Date(r.at).getTime(),
    tookMs: r.tookMs,
    errors: r.errors,
    universe: r.universe,
    fullReads: Number(body.fullReads) || 0,
    breadth: typeof body.breadth === "number" ? body.breadth : null,
    btc: body.btc ?? { d1: null, w1: null },
    flowStatus: body.flowStatus ?? null,
    liqStatus: body.liqStatus ?? null,
    spotStatus: body.spotStatus ?? null,
    anomalies: Array.isArray(body.anomalies) ? body.anomalies : [],
    settings: readScreenerSettings(r.settings ? JSON.parse(r.settings) : null),
    rows,
  };
  return latest;
}

/* ------------------------------- the run ------------------------------- */

/** What an update reads: the venue's own perps, or the builder books too (stocks, indices, commodities, FX, pre-IPO). */
export type ScreenerMarkets = "crypto" | "all";

const status: ScreenerStatus = { running: false, startedAt: null, progress: null, phase: null, lastError: null, nextAllowedAt: null };
let lastRunAt = 0;
let current: Promise<ScreenerRun> | null = null;

/** The run time the cooldown counts from: the one in memory, or the stored run's after a restart. */
function cooldownFrom(storedAt?: string | null): number {
  const stored = storedAt ? new Date(storedAt).getTime() : 0;
  return Math.max(lastRunAt, Number.isFinite(stored) ? stored : 0);
}

export const screenerStatus = (storedAt?: string | null): ScreenerStatus => {
  const from = cooldownFrom(storedAt ?? latest?.at);
  return { ...status, nextAllowedAt: from ? new Date(from + COOLDOWN_MS).toISOString() : null };
};

/** Whether a manual refresh may start now, and when it may if not. */
export function refreshAllowed(storedAt?: string | null, now = Date.now()): { ok: boolean; retryAt: string | null } {
  if (current) return { ok: false, retryAt: null };
  const from = cooldownFrom(storedAt ?? latest?.at);
  if (from && now - from < COOLDOWN_MS) return { ok: false, retryAt: new Date(from + COOLDOWN_MS).toISOString() };
  return { ok: true, retryAt: null };
}

export async function screenerSettings(): Promise<ScreenerSettings> {
  return readScreenerSettings(await screenerStore.settings());
}

/** A patch over the settings; a value out of range keeps what was there. */
export async function saveScreenerSettings(patch: unknown): Promise<ScreenerSettings> {
  const before = await screenerSettings();
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const next = readScreenerSettings({ ...before, ...p });
  for (const k of Object.keys(next) as (keyof ScreenerSettings)[]) {
    if (k === "pinned" || typeof next[k] === "boolean") continue;
    // readScreenerSettings fell back to the default: an invalid value given, so the old one stays.
    if (k in p && next[k] !== Number(p[k])) (next as any)[k] = before[k];
  }
  await screenerStore.saveSettings(next);
  return next;
}

/**
 * A coin searched for and added by hand: pinned, so every run reads it
 * whatever its volume, and its candles read now so it can go on the chart
 * before the next run. Only a coin the venue lists, by the name it uses.
 */
export async function pinCoin(asked: string): Promise<{ coin: string; settings: ScreenerSettings }> {
  const snap = await screenerStore.latestSnapshot();
  const listed = snap?.coins.find((c) => c.coin.toLowerCase() === asked.toLowerCase());
  if (!listed) throw Object.assign(new Error(asked.includes(":") ? "Stocks and the other markets can be pinned right after an All markets update." : "Not on Hyperliquid's perp list at the last snapshot."), { status: 404 });
  if (NOT_AN_ALT.test(listed.coin)) throw Object.assign(new Error("BTC and the dollar-pegged coins are not alts."), { status: 400 });
  const before = await screenerSettings();
  if (!before.pinned.includes(listed.coin) && before.pinned.length >= PIN_LIMIT) throw Object.assign(new Error(`At most ${PIN_LIMIT} pinned coins; unpin one in the settings.`), { status: 400 });
  const now = Date.now();
  const { series } = await fetchSeries(new Budget(WEIGHT_PER_MIN), listed.coin, now, await storedSeries(listed.coin));
  if (series["1h"].length === 0) throw Object.assign(new Error("Hyperliquid sent no candles for it."), { status: 502 });
  keepSeries(listed.coin, series);
  await screenerStore.saveSeries(listed.coin, series["1h"], series["1d"]);
  const settings = { ...before, pinned: Array.from(new Set([...before.pinned, listed.coin])) };
  await screenerStore.saveSettings(settings);
  return { coin: listed.coin, settings };
}

type Snap = Map<string, { openInterest: number | null; mark: number | null }>;

/**
 * The market a coin is measured against: BTC, or for a stock, a company not
 * yet listed or an index, the venue's broad stock index (and for that index
 * itself, the other one). "BTC" when the venue lists no such index.
 */
export function benchmarkCoin(coin: string, picks: { main: string | null; other: string | null }): string {
  if (benchmarkKindOf(coin) === "btc") return "BTC";
  return (coin === picks.main ? picks.other : picks.main) ?? "BTC";
}

/**
 * One coin measured on every timeframe, before the universe-wide flags:
 * the venue's numbers, the positioning from the hourly snapshots, and each
 * timeframe's RS, price readings and RSI extremes. The hourly run and a
 * scan of a single coin both measure through here, so they agree.
 */
function measureRow(
  c: AssetCtx,
  alt: Series | undefined,
  ctx: {
    btc: Series;
    /** What this market is measured against, when it is not BTC: the venue's stock index, for a stock. */
    bench?: { coin: string; series: Series } | null;
    eth: Series | null;
    basket: Series;
    dayPartial: number;
    snaps: { h1: Snap; h4: Snap; d1: Snap };
    pinned: boolean;
    error: string | null;
    /** All the venue's 24h volume now, and each coin's and the total about a week ago: the coin's share of the tape. */
    volume?: { total: number; was: Map<string, number> | null; wasTotal: number | null };
  },
): ScreenerRow {
  const pos = (snap: Snap) => {
    const was = snap.get(c.coin);
    return { oi: oiChange(c.openInterest, was?.openInterest ?? null), px: c.markPx != null && was?.mark ? c.markPx / was.mark - 1 : null };
  };
  const d1 = pos(ctx.snaps.d1);
  const positioning: Positioning = {
    oi1h: pos(ctx.snaps.h1).oi,
    oi4h: pos(ctx.snaps.h4).oi,
    oi1d: d1.oi,
    px1d: d1.px,
    read: oiRead(d1.px, d1.oi),
    premium: c.markPx != null && c.oraclePx ? c.markPx / c.oraclePx - 1 : null,
    fundingPct: null,
  };
  // The yardstick: BTC, unless this market has one of its own.
  const yard = ctx.bench?.series ?? ctx.btc;
  const base: ScreenerRow = {
    coin: c.coin,
    ...(ctx.bench ? { benchmark: ctx.bench.coin } : {}),
    ...(ctx.pinned ? { pinned: true } : {}),
    mark: c.markPx,
    volume24h: c.dayNtlVlm,
    fundingHourly: c.funding,
    fundingAnnual: c.funding != null ? annualizeFunding(c.funding) : null,
    openInterest: c.openInterest,
    // Over a day, or four hours until a day of snapshots exists. It was measured against the newest snapshot,
    // which since the hourly schedule is minutes old (seconds, after a wake): the change read as nothing, and
    // "leverage-driven" — OI up by the setting with top-decile funding — could not fire.
    oiChange: positioning.oi1d ?? positioning.oi4h,
    leverageDriven: false,
    tf: emptyMetrics(),
    flags: emptyFlags(),
    price: emptyPrice(),
    signals: emptySignals(),
    positioning,
    error: ctx.error,
    bars: { "1h": 0, "1d": 0 },
  };
  if (alt) {
    base.bars = { "1h": alt["1h"].length, "1d": alt["1d"].length };
    base.tf = coinMetrics(alt, yard, ctx.dayPartial);
    const peaks = {} as Record<Timeframe, number | null>;
    const troughs = {} as Record<Timeframe, number | null>;
    // The ratio to ETH and to the basket is one series per base: made once, read on each of that base's timeframes.
    type Ratio = ReturnType<typeof ratioSeries>;
    const toEth: { "1h"?: Ratio; "1d"?: Ratio } = {};
    const toBasket: { "1h"?: Ratio; "1d"?: Ratio } = {};
    for (const tf of TIMEFRAMES) {
      const b = TF_SPEC[tf].base;
      // Against ETH and the alt basket is a crypto reading: a stock has neither.
      const vsEth = !ctx.bench && ctx.eth && c.coin !== "ETH" ? rsOver((toEth[b] ??= ratioSeries(alt[b], ctx.eth[b])), tf) : null;
      const vsBasket = !ctx.bench && ctx.basket[b].length ? rsOver((toBasket[b] ??= ratioSeries(alt[b], ctx.basket[b])), tf) : null;
      base.price[tf] = priceReadings(alt[b], tf, vsEth, vsBasket);
      const ex = rsiExtremes(alt[b], tf);
      peaks[tf] = ex.peak;
      troughs[tf] = ex.trough;
    }
    base.rsiPeak = peaks;
    base.rsiTrough = troughs;
    // Strength beyond the ratio: beta, what is left of each timeframe's move without it, and the capture on BTC's green and red hours.
    const strength = strengthOf(alt, yard);
    for (const tf of TIMEFRAMES) base.price[tf].alpha = alphaOver(alt[TF_SPEC[tf].base], yard[TF_SPEC[tf].base], TF_SPEC[tf].bars, strength.beta);
    const v = ctx.volume;
    if (v && v.total > 0 && c.dayNtlVlm != null) strength.volShare = c.dayNtlVlm / v.total;
    const was = v?.was?.get(c.coin);
    if (v && was != null && v.wasTotal != null && v.wasTotal > 0) strength.volShareWas = was / v.wasTotal;
    base.strength = strength;
  }
  return base;
}

/** How old a run may be and still answer for a coin asked about now. */
const RUN_FRESH_MS = 2 * HOUR_MS;
/** BTC, ETH and the stock index as the scans of this hour read them: a handful, dropped when the hour turns. */
let yardsticks: { hour: number; read: Map<string, Series> } = { hour: 0, read: new Map() };

/** One coin on every timeframe, as the scan returns it. */
export interface CoinScan {
  coin: string;
  /** From the latest run's table, or measured now because the run did not read it. */
  source: "run" | "scanned";
  /** When the readings were taken, and the last completed hour they measure to. */
  at: string;
  barsTo: number;
  row: ScreenerRow;
  /** The structure stop per timeframe, from the stop lookback in the settings. */
  stops: Record<Timeframe, { stop: number | null; distance: number | null }>;
  /** How many coins its flags were ranked against. */
  universe: number;
}

/**
 * Any listed coin on every timeframe at once. A coin a run of the last two
 * hours read is its row from that run; any other — an older run's, under the volume line, listed since —
 * has its candles read now and is measured exactly as the run would have,
 * against the same BTC and ETH, with its flags ranked against the run's
 * universe. The alt basket is the run's own and is not rebuilt for one coin,
 * so RS against the basket is left out for a scanned coin.
 */
export const scanCoin = async (asked: string): Promise<CoinScan> => (await scanWithSeries(asked)).scan;

/** The scan, and the series it was measured on. */
export async function scanWithSeries(asked: string): Promise<{ scan: CoinScan; series: Series }> {
  const run = await latestScreenerRun();
  if (!run) throw Object.assign(new Error("No run yet; update the screener first."), { status: 409 });
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (NOT_AN_ALT.test(asked)) throw Object.assign(new Error("BTC and the dollar-pegged coins are not alts; the screener measures the rest against BTC."), { status: 400 });
  const settings = await screenerSettings();
  const stopsFor = (alt: Series, row: ScreenerRow): CoinScan["stops"] => {
    const out = {} as CoinScan["stops"];
    for (const tf of TIMEFRAMES) {
      const plan = exitPlan(alt[TF_SPEC[tf].base], tf, row.mark, row.tf[tf], null, settings);
      out[tf] = { stop: plan.structureStop, distance: plan.stopDistance };
    }
    return out;
  };

  // The run's own row while it speaks for now. An older run's mark and stop are of another day: the coin is read again.
  const inRun = run.rows.find((r) => same(r.coin, asked) && !r.error);
  const fromRun = Date.now() - new Date(run.at).getTime() < RUN_FRESH_MS ? inRun : undefined;
  if (fromRun) {
    const to = run.barsTo;
    const alt = measuredSeries(await storedSeries(fromRun.coin), to);
    return { scan: { coin: fromRun.coin, source: "run", at: run.at, barsTo: to, row: fromRun, stops: stopsFor(alt, fromRun), universe: run.rows.length }, series: alt };
  }

  const budget = new Budget(WEIGHT_PER_MIN);
  const listed = await universeCtxs(budget, asked.includes(":"));
  const c = listed.find((x) => same(x.coin, asked) && !x.delisted);
  if (!c) throw Object.assign(new Error("Not on Hyperliquid's perp list. Tokens often trade under another name — Lighter is LIT."), { status: 404 });
  const now = Date.now();
  const { series } = await fetchSeries(budget, c.coin, now, await storedSeries(c.coin));
  if (series["1h"].length === 0) throw Object.assign(new Error("Hyperliquid sent no candles for it."), { status: 502 });
  // Stored only for a coin outside the run. The run's charts are drawn from its coins' series to its own hour, and
  // a series read now has let go of the oldest hours those charts begin with.
  if (!inRun) {
    keepSeries(c.coin, series);
    await screenerStore.saveSeries(c.coin, series["1h"], series["1d"]);
  }
  // Measured to the last completed hour, whatever the run's age: a run is as old as the last update, and a stop
  // from its hour against the price now would be days apart.
  const to = Math.floor(now / HOUR_MS) * HOUR_MS;
  /** A yardstick to the same hour: as stored when the run is that fresh, else read now and kept for the hour's other scans. */
  const yardstick = async (coin: string): Promise<Series> => {
    const stored = await storedSeries(coin);
    // Only a store that holds the hour now forming: its last bar is always one half done, and in an older store that
    // is an hour since finished at another price.
    if ((stored["1h"].at(-1)?.t ?? 0) >= to) return measuredSeries(stored, to);
    if (yardsticks.hour !== to) yardsticks = { hour: to, read: new Map() };
    // This hour's, held on to: the clock can turn while the read is out.
    const kept = yardsticks.read;
    const hit = kept.get(coin);
    if (hit) return hit;
    const { series: read } = await fetchSeries(budget, coin, now, stored);
    const upTo = measuredSeries(read, to);
    if (upTo["1h"].length) kept.set(coin, upTo);
    return upTo;
  };
  const alt = measuredSeries(series, to);
  const btc = await yardstick("BTC");
  if (btc["1h"].length === 0) throw Object.assign(new Error("Hyperliquid sent no BTC candles to measure against."), { status: 502 });
  const ethRead = await yardstick("ETH").catch(() => null);
  const eth = ethRead?.["1h"].length ? ethRead : null;
  const dayPartial = Math.max(1 / 24, ((to - Math.floor(to / DAY_MS) * DAY_MS) / DAY_MS) || 1);
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const [h1, h4, d1] = await Promise.all([
    screenerStore.snapshotNear(ago(HOUR_MS), ago(2.5 * HOUR_MS)),
    screenerStore.snapshotNear(ago(4 * HOUR_MS), ago(6 * HOUR_MS)),
    screenerStore.snapshotNear(ago(DAY_MS), ago(DAY_MS + 6 * HOUR_MS)),
  ]);
  // Its kind's yardstick: for a stock the venue's index, found on the list just read, since a crypto run holds none.
  const benchName = benchmarkCoin(c.coin, pickIndexBenchmarks(listed.filter((x) => !x.delisted).map((x) => ({ coin: x.coin, volume: x.dayNtlVlm }))));
  const benchStored = benchName === "BTC" ? null : await yardstick(benchName);
  const bench = benchStored && benchStored["1h"].length ? { coin: benchName, series: benchStored } : null;
  const measured = measureRow(c, alt, { btc, bench, eth, basket: { "1h": [], "1d": [] }, dayPartial, snaps: { h1, h4, d1 }, pinned: settings.pinned.includes(c.coin), error: null, volume: await volumeCtx(listed, now) });
  // Ranked against the run's universe: "moving fast" and "weakest" are places in it, not properties of the coin.
  const others = run.rows.filter((r) => r.coin !== c.coin);
  const row = flagRows([...others, measured], settings)[others.length];
  return { scan: { coin: c.coin, source: "scanned", at: new Date(now).toISOString(), barsTo: to, row, stops: stopsFor(alt, row), universe: others.length + 1 }, series: alt };
}

export async function unpinCoin(coin: string): Promise<ScreenerSettings> {
  const before = await screenerSettings();
  const settings = { ...before, pinned: before.pinned.filter((c) => c.toLowerCase() !== coin.toLowerCase()) };
  await screenerStore.saveSettings(settings);
  return settings;
}

/**
 * A run, one at a time. A second call while one is on gets the same
 * promise; a call inside the cooldown is refused unless `force`.
 */
export function runScreener(opts: { force?: boolean; now?: () => number; markets?: ScreenerMarkets } = {}): Promise<ScreenerRun> {
  if (current) return current;
  const nowFn = opts.now ?? Date.now;
  if (!opts.force && lastRunAt && nowFn() - lastRunAt < COOLDOWN_MS) {
    return Promise.reject(Object.assign(new Error("Updated less than five minutes ago."), { status: 429, retryAt: new Date(lastRunAt + COOLDOWN_MS).toISOString() }));
  }
  current = run(nowFn, opts.markets ?? "crypto").finally(() => {
    current = null;
  });
  return current;
}

/**
 * A run's arithmetic gives everything else a turn after this many milliseconds of it. The run shares its process
 * with the pages and with the loop that watches the live account's stops, and the basket, the breadth and the rows
 * of five hundred markets made in one go held all of that up for as long as they took: seconds on half a core.
 */
let turnEveryMs = 8;
/** For tests: 0 gives a turn at every step. */
export const setScreenerTurnEvery = (ms: number): void => void (turnEveryMs = ms);
/** A turn for whatever else is waiting (requests, answers, timers) once the arithmetic has gone on long enough; nothing to wait for otherwise. */
function turns(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < turnEveryMs) return undefined;
    return new Promise<void>((resolve) =>
      setImmediate(() => {
        since = performance.now();
        resolve();
      }),
    );
  };
}
/** A calculation written in steps (shared/screener.ts), with a turn between steps when one is due. */
async function inTurns<T>(steps: Generator<void, T>, turn: () => Promise<void> | undefined): Promise<T> {
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
    const wait = turn();
    if (wait) await wait;
  }
}

async function run(nowFn: () => number, markets: ScreenerMarkets): Promise<ScreenerRun> {
  const t0 = nowFn();
  const now = t0;
  // The instant every coin is measured at: the last completed hour.
  const barsTo = Math.floor(now / HOUR_MS) * HOUR_MS;
  lastRunAt = t0;
  status.running = true;
  status.startedAt = new Date(t0).toISOString();
  status.progress = null;
  status.lastError = null;
  const at = new Date(t0).toISOString();
  try {
    const settings = await screenerSettings();
    const budget = new Budget(WEIGHT_PER_MIN);
    const ctxs = await universeCtxs(budget, markets === "all");
    if (ctxs.length === 0) throw new Error("metaAndAssetCtxs answered with no universe");
    // Over the volume line, or pinned by hand from the search whatever its volume.
    const pinned = new Set(settings.pinned);
    // Each kind of market over its own volume line: the builder books' markets are thinner than the venue's own.
    const lineFor = (coin: string) => (coin.includes(":") ? settings.minVolumeBooks : settings.minVolume);
    const alts = ctxs.filter((c) => !c.delisted && !NOT_AN_ALT.test(c.coin) && ((c.dayNtlVlm ?? 0) >= lineFor(c.coin) || pinned.has(c.coin)));
    status.progress = { done: 0, total: alts.length + 1 };
    status.phase = "Hyperliquid candles";

    let fullReads = 0;
    const read = async (coin: string): Promise<Series> => {
      const { series, full } = await fetchSeries(budget, coin, now, await storedSeries(coin));
      if (full) fullReads++;
      keepSeries(coin, series);
      await screenerStore.saveSeries(coin, series["1h"], series["1d"]);
      return series;
    };
    const btcRaw = await read("BTC");
    if (btcRaw["1h"].length === 0 || btcRaw["1d"].length === 0) throw new Error("BTC candles came back empty; nothing to measure against");
    const btc = measuredSeries(btcRaw, now);
    // The daily series' last bar is today's, built from the completed hours: how much of the day that is.
    const dayPartial = Math.max(1 / 24, ((barsTo - Math.floor(barsTo / DAY_MS) * DAY_MS) / DAY_MS) || 1);
    status.progress.done = 1;

    // Positioning: the hourly snapshots an hour, four hours and a day back (Stage B keeps one an hour).
    const ago = (ms: number) => new Date(t0 - ms).toISOString();
    const [snap1h, snap4h, snap1d] = await Promise.all([
      screenerStore.snapshotNear(ago(HOUR_MS), ago(2.5 * HOUR_MS)),
      screenerStore.snapshotNear(ago(4 * HOUR_MS), ago(6 * HOUR_MS)),
      screenerStore.snapshotNear(ago(DAY_MS), ago(DAY_MS + 6 * HOUR_MS)),
    ]);

    // Every coin's series first, so the alt basket and ETH are in hand before anything is measured against them.
    // Shelved as plain numbers while they wait: as bars, every market's series at once was most of the server's memory for the whole run.
    const shelf = new BarShelf(alts.length * SHELF_BARS);
    const measured = new Map<string, ShelvedSeries>();
    const failed = new Map<string, string>();
    for (const c of alts) {
      try {
        measured.set(c.coin, shelf.putSeries(measuredSeries(await read(c.coin), now)));
      } catch (err: any) {
        const msg = String(err?.message ?? err).slice(0, 200);
        failed.set(c.coin, msg);
        console.error(`[screener] ${c.coin}: ${msg}`);
      }
      status.progress.done++;
    }
    const weightOf = new Map(alts.map((c) => [c.coin, c.dayNtlVlm ?? 0]));
    // The alt basket and the breadth of the tape are the crypto market's: a stock index is not an alt.
    const cryptoOnly = Array.from(measured).filter(([coin]) => assetClassOf(coin) === "crypto");
    // The arithmetic below reads nothing another request can change while it has its turn: the bars are the shelf's,
    // the yardsticks, snapshots, volumes and settings are this run's own. So the turns given change no number.
    const turn = turns();
    const basket: Series = { "1h": [], "1d": [] };
    for (const base of ["1h", "1d"] as const) {
      // A coin's bars are made as the basket reads them, and let go once it has that coin's closes.
      basket[base] = await inTurns(basketSteps(cryptoOnly.map(([coin, s]) => ({ get candles() { return shelf.get(s[base]); }, weight: weightOf.get(coin) ?? 0 }))), turn);
    }
    const ethAt = measured.get("ETH");
    const eth = ethAt ? shelf.getSeries(ethAt) : null;
    // Every coin is read against these few series: their closes are looked up from one index each, not one made per coin and reading.
    for (const yard of [btc, eth, basket]) if (yard) (["1h", "1d"] as const).forEach((base) => holdCloses(yard[base]));
    // The breadth reads a ratio's last 21 days and whether there are that many: only those are kept, a coin at a time.
    const lastDays: { t: number; r: number }[][] = [];
    for (const [, s] of cryptoOnly) {
      lastDays.push(ratioSeries(shelf.get(s["1d"]), btc["1d"]).slice(-21));
      await turn();
    }
    const breadth = breadthOf(lastDays);

    const volume = await volumeCtx(ctxs, t0);
    // Stocks and indices are measured against the stock index this run read, not against BTC.
    const picks = pickIndexBenchmarks(alts.filter((c) => measured.has(c.coin)).map((c) => ({ coin: c.coin, volume: c.dayNtlVlm })));
    // The one or two stock indices are every stock's yardstick: made into bars once.
    const benchSeries = new Map<string, Series>();
    const benchOf = (coin: string) => {
      const b = benchmarkCoin(coin, picks);
      const at = b === "BTC" ? undefined : measured.get(b);
      if (!at) return null;
      if (!benchSeries.has(b)) {
        const series = shelf.getSeries(at);
        holdCloses(series["1h"]);
        holdCloses(series["1d"]);
        benchSeries.set(b, series);
      }
      return { coin: b, series: benchSeries.get(b)! };
    };
    const rows: ScreenerRow[] = [];
    for (const c of alts) {
      const at = measured.get(c.coin);
      rows.push(measureRow(c, at && shelf.getSeries(at), { btc, bench: benchOf(c.coin), eth, basket, dayPartial, snaps: { h1: snap1h, h4: snap4h, d1: snap1d }, pinned: pinned.has(c.coin), error: failed.get(c.coin) ?? null, volume }));
      await turn();
    }
    // The rows are made: nothing below reads a series, and the passes that follow can take an hour.
    shelf.clear();
    measured.clear();
    cryptoOnly.length = 0;
    benchSeries.clear();
    // Binance's flow through the relay, then Hyperliquid's liquidation map. Each pass's failure is its own.
    const readable = rows.filter((r) => !r.error).map((r) => ({ coin: r.coin, mark: r.mark, fundingHourly: r.fundingHourly }));
    // Spot taker flow first: the server reads it itself, so it is there whether or not a relay is.
    status.phase = "Binance spot flow";
    status.progress = { done: 0, total: readable.length };
    const spotPass = await readSpotFlow(readable, (done, total) => (status.progress = { done, total })).catch((err) => ({ status: { coins: 0, failed: 0, error: String(err?.message ?? err) } as SpotStatus, byCoin: new Map() }));
    status.phase = "Binance flow";
    status.progress = { done: 0, total: readable.length };
    const marksNow = async () => new Map(parseMetaAndAssetCtxs(await ask(budget, 20, { type: "metaAndAssetCtxs" })).map((c) => [c.coin, { mark: c.markPx, funding: c.funding }]));
    const midsNow = async () => {
      const mids = (await ask(budget, 2, { type: "allMids" })) as Record<string, string>;
      const out = new Map<string, number>();
      for (const [coin, px] of Object.entries(mids && typeof mids === "object" ? mids : {})) if (Number(px) > 0) out.set(coin, Number(px));
      return out;
    };
    const flowPass = await readBinanceFlow(readable, (done, total) => (status.progress = { done, total }), marksNow).catch((err) => ({ status: { source: "none", account: null, outdated: false, coins: 0, failed: 0, error: String(err?.message ?? err) } as FlowStatus, byCoin: new Map() }));
    status.phase = "Liquidation map";
    status.progress = { done: 0, total: 0 };
    // Only when it is switched on (screener settings): it is the 800 largest accounts read every run.
    const liqOff = { status: { accounts: 0, failed: 0, error: null, off: true } as LiqStatus, byCoin: new Map(), topByCoin: new Map<string, TopAccounts>(), fineByCoin: new Map() };
    const liqPass = !settings.liqMap ? liqOff : await readLiqMap(readable, (done, total) => (status.progress = { done, total }), midsNow).catch((err) => ({ status: { accounts: 0, failed: 0, error: String(err?.message ?? err) } as LiqStatus, byCoin: new Map(), topByCoin: new Map<string, TopAccounts>(), fineByCoin: new Map() }));
    // Kept per run for the Terminal's liquidation heatmap; a failure here never fails the run.
    if (liqPass.fineByCoin.size)
      await Promise.resolve()
        .then(() => screenerStore.saveLiqHistory(at, liqPass.status.accounts, Array.from(liqPass.fineByCoin, ([coin, f]) => ({ coin, mark: f.mark, cells: f.cells }))))
        .catch((err) => console.warn("[screener] liquidation history:", err?.message ?? err));
    // Where the largest accounts stood a day ago, from that day's run: the change is the reading.
    const topWas = liqPass.topByCoin.size ? await topAccountsNear(new Date(t0 - DAY_MS).toISOString(), new Date(t0 - DAY_MS - 12 * HOUR_MS).toISOString()) : new Map<string, number>();
    for (const r of rows) {
      r.flow = flowPass.byCoin.get(r.coin) ?? null;
      r.spot = spotPass.byCoin.get(r.coin) ?? null;
      r.liq = liqPass.byCoin.get(r.coin) ?? null;
      const top = liqPass.topByCoin.get(r.coin);
      r.top = top ? { ...top, netWas: topWas.get(r.coin) ?? null } : null;
    }
    const flagged = await inTurns(flagSteps(rows, settings), turn);
    const anomalies = findAnomalies(
      flagged.map((r) => ({ coin: r.coin, oi24hHl: r.positioning?.oi1d ?? null, px24h: r.positioning?.px1d ?? null, flow: r.flow ?? null, liq: r.liq ?? null, divergence: r.signals["1D"]?.divergence ?? null, spot: r.spot ?? null, top: r.top ?? null })),
    );
    const btcD = btc["1d"];
    const btcMove = { d1: btcD.length > 1 ? btcD[btcD.length - 1].c / btcD[btcD.length - 2].c - 1 : null, w1: btcD.length > 7 ? btcD[btcD.length - 1].c / btcD[btcD.length - 8].c - 1 : null };
    const tookMs = nowFn() - t0;
    const errors = flagged.filter((r) => r.error).length;
    // The body a row at a time, the rows last as they always were: the same text as the whole written at once.
    const rowTexts: string[] = [];
    for (const r of flagged) {
      rowTexts.push(JSON.stringify(r) ?? "null");
      await turn();
    }
    const body = `${JSON.stringify({ barsTo, fullReads, breadth, btc: btcMove, flowStatus: flowPass.status, liqStatus: liqPass.status, spotStatus: spotPass.status, anomalies }).slice(0, -1)},"rows":[${rowTexts.join(",")}]}`;
    rowTexts.length = 0;
    const id = await screenerStore.saveRun({ at, tookMs, body, errors, universe: flagged.length, settings: JSON.stringify(settings) });
    // The coins strongest against BTC, for the TradingView task's RS watchlist. A failure here never fails the run.
    await import("./storage")
      .then(async ({ callSheetStore }) => {
        const { rsWatchlist } = await import("@shared/rs-watchlist");
        await callSheetStore.set("meta", "rsWatchlist", JSON.stringify(rsWatchlist(flagged, new Date(at).toISOString())), new Date().toISOString());
      })
      .catch((err) => console.error(`[screener] rs watchlist: ${String(err?.message ?? err)}`));
    // The whole snapshot is kept — every perp, filtered or not — so OI history exists before a coin crosses the volume line. After the run, so a failed one leaves none.
    await screenerStore.saveSnapshot(
      at,
      ctxs.map((c) => ({ coin: c.coin, funding: c.funding, openInterest: c.openInterest, volume: c.dayNtlVlm, mark: c.markPx, oracle: c.oraclePx })),
    );
    snapshotAt = Math.max(snapshotAt ?? 0, t0);
    // What this run flagged, written down for the track record: a failure here costs the record a run, never the run.
    await logFlags(at, t0, flagged).catch((err) => console.error(`[screener] flag log: ${String(err?.message ?? err).slice(0, 160)}`));
    await housekeep(t0);
    console.log(`[screener] ${flagged.length} coins in ${(tookMs / 1000).toFixed(1)}s, ${fullReads} full reads, ${errors} could not be read, ${ctxs.length} perps listed`);
    latest = { id, at, barsTo, tookMs, errors, universe: flagged.length, fullReads, breadth, btc: btcMove, flowStatus: flowPass.status, liqStatus: liqPass.status, spotStatus: spotPass.status, anomalies, settings, rows: flagged };
    notifyAll("screener");
    return latest;
  } catch (err: any) {
    status.lastError = String(err?.message ?? err).slice(0, 300);
    console.error(`[screener] run failed: ${status.lastError}`);
    // The page is told of a failure too: it polls the status while a run is on, and nothing else would stop it.
    setTimeout(() => notifyAll("screener"), 0);
    throw err;
  } finally {
    status.running = false;
    status.progress = null;
    status.phase = null;
  }
}

/**
 * A coin's series as measured: the completed hours only (the bar still
 * forming is left out, so every coin is read at the same instant), and
 * the days as the stored completed days plus the days those hours make —
 * today's bar ending on the same hour for every coin. The routes use the
 * same view with the run's `barsTo`, so the drawer's numbers are the
 * table's.
 */
export function measuredSeries(s: Series, now: number): Series {
  return { "1h": completeBars(s["1h"], HOUR_MS, now), "1d": dailyTo(s, now) };
}

/**
 * The measured series of a run while they wait for the rest of the universe: every bar's six numbers in a row in
 * one block of memory, under a third of what the bars themselves take (a bar is an object and six boxed numbers),
 * and outside the heap that Node caps at about half the host's memory. One block and not one a coin: it goes back
 * to the system whole when the run lets go of it. A double holds any number exactly, so the bars read back are the
 * bars put in. Bars that hold anything but numbers (none are written so) are kept as they are.
 */
export class BarShelf {
  private buf: Float64Array;
  private used = 0;
  constructor(bars: number) {
    this.buf = new Float64Array(Math.max(1, bars) * 6);
  }
  put(bars: ScreenerCandle[]): ShelvedBars {
    const isNum = (x: unknown): boolean => typeof x === "number";
    if (!bars.every((b) => isNum(b.t) && isNum(b.o) && isNum(b.h) && isNum(b.l) && isNum(b.c) && isNum(b.v))) return bars;
    const from = this.used;
    const to = from + bars.length * 6;
    if (to > this.buf.length) {
      const bigger = new Float64Array(Math.max(to, Math.ceil(this.buf.length * 1.5)));
      bigger.set(this.buf.subarray(0, from));
      this.buf = bigger;
    }
    let k = from;
    for (const b of bars) {
      this.buf[k++] = b.t;
      this.buf[k++] = b.o;
      this.buf[k++] = b.h;
      this.buf[k++] = b.l;
      this.buf[k++] = b.c;
      this.buf[k++] = b.v;
    }
    this.used = to;
    return { from, to };
  }
  get(at: ShelvedBars): ScreenerCandle[] {
    if (Array.isArray(at)) return at;
    const f = this.buf;
    const out: ScreenerCandle[] = [];
    for (let k = at.from; k < at.to; k += 6) out.push({ t: f[k], o: f[k + 1], h: f[k + 2], l: f[k + 3], c: f[k + 4], v: f[k + 5] });
    return out;
  }
  putSeries(s: Series): ShelvedSeries {
    return { "1h": this.put(s["1h"]), "1d": this.put(s["1d"]) };
  }
  getSeries(at: ShelvedSeries): Series {
    return { "1h": this.get(at["1h"]), "1d": this.get(at["1d"]) };
  }
  /** Lets the block go; nothing put can be read after. */
  clear(): void {
    this.buf = new Float64Array(0);
    this.used = 0;
  }
}
type ShelvedBars = { from: number; to: number } | ScreenerCandle[];
type ShelvedSeries = { "1h": ShelvedBars; "1d": ShelvedBars };

function dailyTo(s: Series, now: number): ScreenerCandle[] {
  const hours = completeBars(s["1h"], HOUR_MS, now);
  const derived = deriveDaily(s["1d"], hours, -Infinity);
  if (derived) return derived;
  // No bridge from the store: the venue's days, the one still forming replaced by the hours' version.
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const done = s["1d"].filter((d) => d.t < today);
  const todays = hours.filter((h) => h.t >= today);
  if (todays.length === 0) return done;
  const [t] = deriveDailyTail(todays);
  return [...done, t];
}
const deriveDailyTail = (hours: ScreenerCandle[]): ScreenerCandle[] => {
  const t = Math.floor(hours[0].t / DAY_MS) * DAY_MS;
  return [{ t, o: hours[0].o, h: Math.max(...hours.map((x) => x.h)), l: Math.min(...hours.map((x) => x.l)), c: hours[hours.length - 1].c, v: hours.reduce((s, x) => s + x.v, 0) }];
};

const oiChange = (now: number | null, before: number | null) => (now != null && before != null && before > 0 ? now / before - 1 : null);

/** The venue's whole 24h volume now, and each coin's and the total about a week ago (within a day of it). */
async function volumeCtx(ctxs: AssetCtx[], now: number): Promise<{ total: number; was: Map<string, number> | null; wasTotal: number | null }> {
  const total = ctxs.reduce((s, c) => s + (c.dayNtlVlm ?? 0), 0);
  const was = await screenerStore.volumesNear(new Date(now - 7 * DAY_MS).toISOString(), new Date(now - 8 * DAY_MS).toISOString()).catch(() => new Map<string, number>());
  if (was.size === 0) return { total, was: null, wasTotal: null };
  let wasTotal = 0;
  was.forEach((v) => (wasTotal += v));
  return { total, was, wasTotal };
}

/** Each coin's net among the largest accounts in the run nearest a moment: what "a day ago" is compared against. */
async function topAccountsNear(target: string, floor: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const r = await screenerStore.runNear(target, floor).catch(() => null);
  if (!r) return out;
  try {
    const body = JSON.parse(r.body);
    for (const row of Array.isArray(body?.rows) ? body.rows : []) if (typeof row?.coin === "string" && typeof row?.top?.net === "number") out.set(row.coin, row.top.net);
  } catch {
    /* an unreadable run is no history */
  }
  return out;
}

/* ------------------------------- the track record ------------------------------- */

/** A coin is written down for a kind when it qualifies and was not written down for it in the last day. */
async function logFlags(at: string, t0: number, rows: ScreenerRow[]): Promise<void> {
  const recent = new Set((await screenerStore.flagsSince(new Date(t0 - FLAG_REPEAT_MS).toISOString())).map((e) => `${e.kind}|${e.coin}`));
  const fresh: { coin: string; kind: string }[] = [];
  for (const r of rows) for (const kind of flagsOf(r)) if (!recent.has(`${kind}|${r.coin}`)) fresh.push({ coin: r.coin, kind });
  await screenerStore.logFlags(at, fresh);
  trackCache = null;
}

const TRACK_DAYS = 30;
const TRACK_TTL_MS = 10 * 60_000;
/** Coins read from the database at a time: more in one go, and unpacking them holds up everything else the server is doing. */
const TRACK_BATCH = 10;
let trackCache: { at: number; value: FlagTrack } | null = null;

/**
 * How the flags of the last thirty days did against BTC. Priced from the
 * hourly snapshots (every perp, whenever a run or the hourly tick wrote
 * one) and the stored hourly candles' closes, together: the snapshots
 * cover a coin that has since left the table, the candles cover the hours
 * the server was asleep.
 */
export async function flagTrackRecord(nowFn: () => number = Date.now): Promise<FlagTrack> {
  const now = nowFn();
  if (trackCache && now - trackCache.at < TRACK_TTL_MS) return trackCache.value;
  const since = new Date(now - TRACK_DAYS * DAY_MS).toISOString();
  const log = await screenerStore.flagsSince(since);
  const coins = Array.from(new Set([...log.map((e) => e.coin), "BTC"]));
  const series = new Map<string, PricePoint[]>();
  for (const m of await screenerStore.marksSince(since, coins)) {
    if (!series.has(m.coin)) series.set(m.coin, []);
    series.get(m.coin)!.push({ at: new Date(m.at).getTime(), mark: m.mark });
  }
  const from = new Date(since).getTime();
  const addCloses = (coin: string, hourly: ScreenerCandle[]): void => {
    // An hour's close is the price at the end of the hour.
    const closes = completeBars(hourly, HOUR_MS, now).filter((b) => b.t + HOUR_MS >= from && b.c > 0).map((b) => ({ at: b.t + HOUR_MS, mark: b.c }));
    if (closes.length) series.set(coin, [...(series.get(coin) ?? []), ...closes].sort((a, b) => a.at - b.at));
  };
  // More coins are flagged in a month than the cache holds, so this only looks in it: read through it, they would
  // push out the coins being looked at. The rest come a batch at a time, and only their closes are kept.
  const unread: string[] = [];
  for (const coin of coins) {
    const hit = seriesCache.get(coin);
    if (hit) addCloses(coin, hit["1h"]);
    else unread.push(coin);
  }
  for (let i = 0; i < unread.length; i += TRACK_BATCH) {
    const batch = unread.slice(i, i + TRACK_BATCH);
    const bodies = await screenerStore.seriesFor(batch, "1h");
    for (const coin of batch) addCloses(coin, parseSeries(bodies.get(coin) ?? null));
  }
  const value = summarizeFlags(log, series, now, since);
  trackCache = { at: now, value };
  return value;
}

/* ------------------------------- the hourly snapshot ------------------------------- */

/**
 * What is past keeping, gone: old snapshots, flags, runs and liquidation maps, and the snapshots past a week
 * thinned. After each run and each hourly snapshot, since weeks can pass between runs. A failure costs nothing.
 */
async function housekeep(t0: number): Promise<void> {
  await screenerStore.prune(new Date(t0 - KEEP_DAYS * DAY_MS).toISOString(), new Date(t0 - RUNS_KEEP_DAYS * DAY_MS).toISOString()).catch(() => {});
  await screenerStore.pruneLiqHistory(new Date(t0 - LIQ_KEEP_DAYS * DAY_MS).toISOString()).catch(() => {});
  if (t0 - thinnedAt <= THIN_EVERY_MS) return;
  thinnedAt = t0;
  await screenerStore
    .thinSnapshots(new Date(t0 - HOURLY_SNAPSHOT_DAYS * DAY_MS).toISOString(), THIN_STEP_MS)
    .then((n) => n && console.log(`[screener] thinned ${n} snapshots older than a week to one per 4h`))
    .catch((err) => console.error(`[screener] thin: ${String(err?.message ?? err).slice(0, 160)}`));
}

/** When the last snapshot was written, in memory; null until first asked. A run sets it too. */
let snapshotAt: number | null = null;
/** A little over the hour, so a slow tick does not put two in one. */
const SNAPSHOT_GAP_MS = 65 * 60_000;

/**
 * Open interest, funding, mark and oracle for every perp, once an hour:
 * one request (20 of the venue's 1200 weight a minute). Hyperliquid keeps
 * no OI history, so these rows are the history the positioning read is
 * made from. The venue's own perps only: the builder books' markets have
 * open interest from the updates that read them.
 */
export function takeSnapshot(nowFn: () => number = Date.now): Promise<{ at: string; perps: number } | null> {
  // One at a time: the read can wait minutes for its turn at the venue, and the clock asks again every minute.
  snapshotOn ??= snapshot(nowFn).finally(() => (snapshotOn = null));
  return snapshotOn;
}
let snapshotOn: Promise<{ at: string; perps: number } | null> | null = null;

async function snapshot(nowFn: () => number): Promise<{ at: string; perps: number } | null> {
  const now = nowFn();
  // Remembered between ticks: asked of the database every minute it was a read a minute for an answer that changes hourly.
  if (snapshotAt == null) {
    const last = await screenerStore.latestSnapshotAt();
    snapshotAt = last ? new Date(last).getTime() : 0;
  }
  // A run writes its own snapshot, so this skips the hour after one.
  if (snapshotAt && now - snapshotAt < SNAPSHOT_GAP_MS) return null;
  const ctxs = parseMetaAndAssetCtxs(await hlInfo({ type: "metaAndAssetCtxs" }, 20_000, { lane: "background" }));
  if (ctxs.length === 0) return null;
  const at = new Date(now).toISOString();
  await screenerStore.saveSnapshot(
    at,
    ctxs.map((c) => ({ coin: c.coin, funding: c.funding, openInterest: c.openInterest, volume: c.dayNtlVlm, mark: c.markPx, oracle: c.oraclePx })),
  );
  snapshotAt = now;
  await housekeep(now);
  return { at, perps: ctxs.length };
}

/* ------------------------------- the clock ------------------------------- */

/**
 * The owner's portfolio read once an hour, so its chart fills in with the
 * page closed. Timed in memory: asked of the database every minute it was
 * two reads a minute for nothing, and while one source was down (so no
 * snapshot could be written) it re-read every wallet every minute. After
 * any attempt the next is at least a quarter of an hour on.
 */
let portfolioNextAt = 0;
async function ownerPortfolioTick(now = Date.now()): Promise<void> {
  if (now < portfolioNextAt) return;
  portfolioNextAt = now + 15 * 60_000;
  const { accounts, portfolioStore } = await import("./storage");
  const owner = await accounts.owner();
  if (!owner) return;
  // Nothing followed: nothing to read, and no reason to ask again soon.
  if ((await portfolioStore.addresses(owner.id)).length === 0) return void (portfolioNextAt = now + 60 * 60_000);
  const last = await portfolioStore.lastSnapshotAt(owner.id);
  const lastMs = last ? new Date(last).getTime() : 0;
  if (lastMs && now - lastMs < 60 * 60_000) return void (portfolioNextAt = lastMs + 60 * 60_000);
  const { readPortfolio } = await import("./portfolio");
  await readPortfolio(owner.id, { fresh: true });
}

/** The clock: a minute's tick for what is read on its own. It never starts a screener run. `SCREENER_CLOCK_MS=0` is off (tests). */
export function startScreenerClock(everyMs = Number(process.env.SCREENER_CLOCK_MS ?? "60000")): void {
  if (!(everyMs > 0)) return;
  const tick = async () => {
    // The macro and earnings calendar, downloaded once a day.
    await import("./calendar").then((m) => m.calendarTick()).catch((err) => console.error(`[calendar] ${String(err?.message ?? err)}`));
    // The owner's portfolio value, an hour at most apart, so its chart fills in with the page closed.
    await ownerPortfolioTick().catch((err) => console.error(`[portfolio] ${String(err?.message ?? err)}`));
    // The Astekz portfolio, read from its public page every hour.
    await import("./astekz").then((m) => m.astekzTick()).catch((err) => console.error(`[astekz] ${String(err?.message ?? err)}`));
    // The Call Sheet's prices, every ten minutes while there is anything on it.
    await import("./call-sheet-prices").then((m) => m.callSheetPricesTick()).catch((err) => console.error(`[call-sheet] ${String(err?.message ?? err)}`));
    // The paper pilot: every coach trade followed on a paper account. Not waited for.
    void import("./pilot").then((m) => m.pilotTick()).catch((err) => console.error(`[pilot] ${String(err?.message ?? err)}`));
    // The same calls as Propr orders, in test mode: written down, never sent.
    void import("./propr").then((m) => m.proprTick()).catch((err) => console.error(`[propr] ${String(err?.message ?? err)}`));
    // The coaches' posts: the Discord bot and YouTube feeds polled, and anything waiting read into calls.
    // Not waited for: a batch of model reads must not hold up the snapshot. It keeps its own guard against running twice.
    void import("./call-sheet-intake").then((m) => m.intakeTick()).catch((err) => console.error(`[intake] ${String(err?.message ?? err)}`));
    void import("./playbook-review").then(m => m.playbookTick()).catch(() => console.error("[playbook] Review unavailable"));
    // While a run is on too: a long one would leave hours without a reading.
    await takeSnapshot().catch((err) => console.error(`[screener] snapshot: ${String(err?.message ?? err)}`));
  };
  /*
   * The first tick two minutes up, not at once: it was landing in the middle
   * of the first page load of whoever had just woken the service.
   */
  setTimeout(() => void tick(), Number(process.env.SCREENER_CATCHUP_MS ?? "120000")).unref?.();
  setInterval(() => void tick(), everyMs).unref?.();
}
