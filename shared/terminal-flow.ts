/**
 * Market flow under the Terminal's chart: open interest, who is opening and
 * closing, cumulative volume delta, funding and liquidations.
 *
 * What the free sources actually give, so nothing here pretends otherwise:
 * - Open interest history: Binance has it per bar (5m and up, the last 30
 *   days). Hyperliquid keeps none; Edgeline's screener snapshots every perp
 *   once an hour, so on Hyperliquid OI is hourly at best.
 * - Taker buy volume (the aggressor side), and so CVD: Binance's klines carry
 *   it. Hyperliquid's candles do not, so no CVD there.
 * - "Longs / shorts opening" is not published anywhere. It is read here from
 *   OI change against which side was aggressive in the bar (taker delta, or
 *   the candle's direction where there is no delta): an inference, the same
 *   one the usual charting tools draw.
 * - Liquidations: Binance streams them live (at most one per symbol per
 *   second, so a cascade is undercounted) and keeps no history. Hyperliquid
 *   publishes no liquidation feed; the screener estimates where its largest
 *   accounts would be liquidated (the liquidation map), which is drawn as
 *   levels, not as events.
 */

export interface OiPoint {
  t: number;
  /** Open interest in USD. */
  usd: number;
}

export interface FundingPoint {
  t: number;
  /** The settled rate for its interval, as a fraction (0.0001 = 0.01%). */
  rate: number;
}

export interface LiqLevel {
  price: number;
  usd: number;
  side: "long" | "short";
}

export interface FlowData {
  venue: "binance" | "hyperliquid";
  oi: OiPoint[];
  /** The OI series' own step, ms (Binance: the chart's; Hyperliquid snapshots: an hour). */
  oiStepMs: number;
  funding: FundingPoint[];
  /** Funding settles this often, ms. */
  fundingEveryMs: number;
  /** Where Hyperliquid's largest accounts would be liquidated, from the last screener run; empty when none. */
  liqLevels: LiqLevel[];
  liqAt: string | null;
  /** Hyperliquid's hourly reads of the largest accounts' liquidation prices, the last two weeks: the real heatmap. */
  liqHistory?: { at: number; cells: [number, number][] }[];
  /** How many accounts the latest of those reads covered. */
  liqAccounts?: number;
  /** Why a series is missing, in a few words, when one is. */
  notes: string[];
}

export interface FlowBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
  /** Taker buy volume, base asset. */
  tb?: number;
}

/** Per bar: taker buys minus taker sells (base asset), where the feed gives the split; NaN where it does not. */
export function barDelta(bars: FlowBar[]): number[] {
  return bars.map((k) => (k.v != null && k.tb != null && Number.isFinite(k.v) && Number.isFinite(k.tb) ? 2 * k.tb - k.v : NaN));
}

/** Cumulative volume delta from the first bar with a split; bars without one carry the last value. */
export function cvd(bars: FlowBar[]): number[] {
  const d = barDelta(bars);
  const out = new Array<number>(bars.length).fill(NaN);
  let sum = NaN;
  for (let i = 0; i < d.length; i++) {
    if (Number.isFinite(d[i])) sum = (Number.isFinite(sum) ? sum : 0) + d[i];
    out[i] = sum;
  }
  return out;
}

/** Who moved open interest in a bar: OI up = positions opened, OI down = closed; the aggressive side says whose. */
export type OiState = "longs-open" | "shorts-open" | "longs-close" | "shorts-close" | "flat";

export interface OiBar {
  t: number;
  /** Open interest at the bar's close, USD. */
  usd: number;
  /** Change since the previous bar, USD. */
  change: number;
  state: OiState;
}

/**
 * Open interest put on the chart's bars: each bar takes the last OI reading
 * at or before its close, and its change is against the bar before. Who
 * opened or closed is read from the bar's taker delta when it has one, else
 * from the candle's direction.
 */
export function oiOnBars(bars: FlowBar[], barMs: number, oi: OiPoint[]): OiBar[] {
  const out: OiBar[] = [];
  if (!oi.length) return out;
  const pts = [...oi].sort((a, b) => a.t - b.t);
  const delta = barDelta(bars);
  let j = -1;
  let prev: number | null = null;
  for (let i = 0; i < bars.length; i++) {
    const end = bars[i].t + barMs;
    while (j + 1 < pts.length && pts[j + 1].t <= end) j++;
    if (j < 0) continue;
    // A reading far older than the bar (a gap in the history) is not this bar's.
    if (end - pts[j].t > Math.max(barMs, 3_600_000) * 2) {
      prev = null;
      continue;
    }
    const usd = pts[j].usd;
    const change = prev == null ? 0 : usd - prev;
    prev = usd;
    const up = Number.isFinite(delta[i]) ? delta[i] > 0 : bars[i].c >= bars[i].o;
    const state: OiState = change > 0 ? (up ? "longs-open" : "shorts-open") : change < 0 ? (up ? "shorts-close" : "longs-close") : "flat";
    out.push({ t: bars[i].t, usd, change, state });
  }
  return out;
}

/** One liquidation as Binance streams it: a SELL order closes a long, a BUY order closes a short. */
export interface LiqEvent {
  t: number;
  side: "long" | "short";
  usd: number;
}

/** Liquidations summed per bar: longs liquidated and shorts liquidated, USD. */
export function liqOnBars(bars: { t: number }[], barMs: number, events: LiqEvent[]): { t: number; longs: number; shorts: number }[] {
  const by = new Map<number, { longs: number; shorts: number }>();
  if (!bars.length) return [];
  const first = bars[0].t;
  for (const e of events) {
    if (e.t < first) continue;
    const t = first + Math.floor((e.t - first) / barMs) * barMs;
    const b = by.get(t) ?? { longs: 0, shorts: 0 };
    if (e.side === "long") b.longs += e.usd;
    else b.shorts += e.usd;
    by.set(t, b);
  }
  return Array.from(by.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => ({ t, ...b }));
}

/** Parse one Binance `forceOrder` stream message: `{ o: { S, q, ap, p, T } }`. */
export function parseForceOrder(msg: unknown): LiqEvent | null {
  const o = (msg as { o?: Record<string, unknown> } | null)?.o;
  if (!o) return null;
  const qty = Number(o.z ?? o.q);
  const px = Number(o.ap) > 0 ? Number(o.ap) : Number(o.p);
  const t = Number(o.T);
  if (!(qty > 0) || !(px > 0) || !Number.isFinite(t)) return null;
  return { t, side: o.S === "SELL" ? "long" : "short", usd: qty * px };
}

/** Binance's openInterestHist periods: the chart's interval where it exists, else the nearest finer one. */
export function oiPeriodFor(interval: string): string {
  const ok = ["5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d"];
  return ok.includes(interval) ? interval : interval === "1m" || interval === "3m" ? "5m" : "1h";
}

/** Funding as a yearly rate: the settled rate times how many intervals fit in a year. */
export function fundingYearly(rate: number, everyMs: number): number {
  return rate * ((365 * 24 * 3_600_000) / Math.max(3_600_000, everyMs));
}

/** Yearly funding at or above this (either way) counts as crowded: longs paying 30%+ a year, or shorts paying 30%+. */
export const FUNDING_CROWDED = 0.3;

/**
 * Funding put on the chart's bars: each bar takes the last settled rate at
 * or before its close (as a yearly rate), so the line adds no times of its
 * own to the chart. Bars before the first settlement are left out.
 */
export function fundingOnBars(bars: { t: number }[], barMs: number, funding: FundingPoint[], everyMs: number): { t: number; yearly: number }[] {
  const pts = [...funding].sort((a, b) => a.t - b.t);
  const out: { t: number; yearly: number }[] = [];
  let j = -1;
  for (const k of bars) {
    const end = k.t + barMs;
    while (j + 1 < pts.length && pts[j + 1].t <= end) j++;
    if (j < 0) continue;
    // A settlement far older than the bar is a gap in the history, not this bar's rate.
    if (end - pts[j].t > Math.max(everyMs, barMs) * 2) continue;
    out.push({ t: k.t, yearly: fundingYearly(pts[j].rate, everyMs) });
  }
  return out;
}
