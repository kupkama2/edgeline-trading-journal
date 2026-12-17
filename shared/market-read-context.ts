/**
 * The lower rows of Market Read: the line saying what to do, price against
 * the higher-timeframe averages, the weekly band and the daily cross, and
 * how wild the market is. Written from market_read_v6.pine.
 *
 * Context, not score: none of this moves a tile's number. Pure: bars in,
 * words and numbers out.
 */
import { ema, sma as smaLine, type Bar } from "./indicators";
import { weeklyBars, type TfRead } from "./market-read";

const sma = (v: number[], len: number, at = v.length - 1): number | null => {
  if (at + 1 < len || at >= v.length) return null;
  let s = 0;
  for (let i = at - len + 1; i <= at; i++) s += v[i];
  return s / len;
};
const lastOf = (v: number[]): number | null => {
  const x = v[v.length - 1];
  return x == null || Number.isNaN(x) ? null : x;
};
/** Standard deviation over the whole population, as Pine's `ta.stdev`. */
const stdev = (v: number[], len: number, at: number): number | null => {
  const m = sma(v, len, at);
  if (m == null) return null;
  let s = 0;
  for (let i = at - len + 1; i <= at; i++) s += (v[i] - m) ** 2;
  return Math.sqrt(s / len);
};
/** The share of the `len` values before `at` that are no higher than the one at `at`, as Pine's `ta.percentrank`. */
const percentRank = (v: (number | null)[], len: number, at: number): number | null => {
  const x = v[at];
  if (x == null || at < len) return null;
  let n = 0;
  for (let i = at - len; i < at; i++) {
    const y = v[i];
    if (y == null) return null;
    if (y <= x) n++;
  }
  return (n / len) * 100;
};

/**
 * The line under the title: what the chart's own reading and the next higher
 * timeframe's add up to. `chart` is the open chart's reading, `higher` the
 * next one up (1h under 15m, 4h under 4h, 1D under a day), named `hName`.
 *
 * In a range TradingView places price against the range's value area and
 * counts the pushes into each edge; that needs volume, so here the edge is
 * the top or bottom quarter of the last 50 bars and no count is given.
 */
export function advice(chart: TfRead | null, higher: TfRead | null, hName: string): string | null {
  if (!chart || !higher) return null;
  if (chart.reg === -1) {
    if (chart.rpos >= 0.75) return `Range top${higher.score <= -40 ? `, ${hName} is down: shorts fit` : higher.score >= 40 ? `, ${hName} is up: may break up` : ": don't chase longs"}`;
    if (chart.rpos <= 0.25) return `Range bottom${higher.score >= 40 ? `, ${hName} is up: longs fit` : higher.score <= -40 ? `, ${hName} is down: may break down` : ": don't chase shorts"}`;
    return "In a range, mid-range: wait for an edge";
  }
  const head = 0.4 * chart.score + 0.6 * higher.score;
  if (chart.reg === 1 && head >= 50) return "Uptrend: buy pullbacks to the band";
  if (chart.reg === 1 && head <= -50) return "Downtrend: sell rallies to the band";
  if (head >= 50) return "Long bias, messy trend: be picky";
  if (head <= -50) return "Short bias, messy trend: be picky";
  return "No clear edge: wait";
}

/** Which reading sits above a chart interval, as on TradingView: 1h under 15m, 4h under 4h, 1D under a day, the week above. */
export const higherOf = (interval: string): "1h" | "4h" | "1D" | "1W" => (interval === "1m" || interval === "5m" ? "1h" : interval === "15m" || interval === "1h" ? "4h" : interval === "4h" ? "1D" : "1W");

export interface MaContext {
  /** Price at or above each average; null when there is too little history for it. */
  h4200: boolean | null;
  d21: boolean | null;
  d50: boolean | null;
  d200: boolean | null;
  /** Price against the weekly 20 SMA / 21 EMA band. */
  band: "up" | "down" | "in" | null;
  nUp: number;
  nDown: number;
  nKnown: number;
  /** Price against the daily 200, in percent. */
  p200: number | null;
  /** Price against the weekly 200, in percent. */
  p200w: number | null;
  /** The daily 50 over the 200 (golden) or under it (death), and the days since they crossed; null days = before the history starts. */
  cross: { golden: boolean; days: number | null } | null;
  /** Price over the daily 200. */
  mayer: number | null;
  /** Price at or above this week's and this month's open. */
  weekOpen: boolean | null;
  monthOpen: boolean | null;
  /** The prices behind the row, so they can be drawn; null where the history is too short. */
  at: { h4200: number | null; d21: number | null; d50: number | null; d200: number | null; w20: number | null; w21: number | null; w200: number | null; weekOpen: number | null; monthOpen: number | null };
}

/** Price against the averages many traders watch. `daily` may reach back years: the weekly 200 needs about four. */
export function maContext(h4: Bar[], daily: Bar[]): MaContext | null {
  if (!daily.length) return null;
  const close = daily[daily.length - 1].c;
  const dc = daily.map((k) => k.c);
  const h4E = lastOf(ema(h4.map((k) => k.c), 200));
  const d21 = lastOf(ema(dc, 21));
  const d50 = sma(dc, 50);
  const d200 = sma(dc, 200);
  const weeks = weeklyBars(daily);
  const wc = weeks.map((k) => k.c);
  const w20 = sma(wc, 20);
  const w21 = lastOf(ema(wc, 21));
  const w200 = sma(wc, 200);
  const band = w20 == null || w21 == null ? null : close > Math.max(w20, w21) ? "up" : close < Math.min(w20, w21) ? "down" : "in";
  const above = (ma: number | null) => (ma == null ? null : close >= ma);
  const sides = [above(h4E), above(d21), above(d50), above(d200)];
  let cross: MaContext["cross"] = null;
  if (d50 != null && d200 != null) {
    const golden = d50 >= d200;
    let days: number | null = null;
    // Walk back to the day the 50 last crossed the 200 the way it now stands.
    for (let i = dc.length - 1; i >= 200; i--) {
      const a = sma(dc, 50, i)!;
      const b = sma(dc, 200, i)!;
      const pa = sma(dc, 50, i - 1)!;
      const pb = sma(dc, 200, i - 1);
      if (pb == null) break;
      if (golden ? a > b && pa <= pb : a < b && pa >= pb) {
        days = dc.length - 1 - i;
        break;
      }
    }
    cross = { golden, days };
  }
  // The month's open: the first day bar of the newest bar's month (UTC).
  const now = new Date(daily[daily.length - 1].t);
  const first = daily.find((k) => k.t >= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return {
    h4200: sides[0],
    d21: sides[1],
    d50: sides[2],
    d200: sides[3],
    band,
    nUp: sides.filter((s) => s === true).length + (band === "up" ? 1 : 0),
    nDown: sides.filter((s) => s === false).length + (band === "down" ? 1 : 0),
    nKnown: sides.filter((s) => s != null).length + (band ? 1 : 0),
    p200: d200 == null ? null : (close / d200 - 1) * 100,
    p200w: w200 == null ? null : (close / w200 - 1) * 100,
    cross,
    mayer: d200 == null || d200 === 0 ? null : close / d200,
    weekOpen: weeks.length ? close >= weeks[weeks.length - 1].o : null,
    monthOpen: first ? close >= first.o : null,
    at: { h4200: h4E, d21, d50, d200, w20, w21, w200, weekOpen: weeks.length ? weeks[weeks.length - 1].o : null, monthOpen: first ? first.o : null },
  };
}

export type VolWord = "quiet" | "normal" | "wild";
export interface VolState {
  word: VolWord;
  /** Rising or falling against ten bars ago. */
  turn: "↑" | "↓" | "";
  /** The 20-bar Bollinger width is in the lowest tenth of its last 200 bars. */
  squeeze: boolean;
}

/** How big the candles are against this market's own last 200: ATR as a share of price, ranked. Null on fewer than about 225 bars. */
export function volState(bars: Bar[]): VolState | null {
  const n = bars.length;
  if (n < 226) return null;
  const pct: (number | null)[] = new Array(n).fill(null);
  let atr = 0;
  for (let i = 0; i < n; i++) {
    const k = bars[i];
    const tr = i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - bars[i - 1].c), Math.abs(k.l - bars[i - 1].c));
    if (i < 14) {
      atr += tr / 14;
      if (i < 13) continue;
    } else atr = (atr * 13 + tr) / 14;
    pct[i] = (atr / k.c) * 100;
  }
  const rk = percentRank(pct, 200, n - 1);
  const rk0 = percentRank(pct, 200, n - 11);
  if (rk == null) return null;
  const close = bars.map((k) => k.c);
  const bbw: (number | null)[] = close.map((_, i) => {
    const sd = stdev(close, 20, i);
    const m = sma(close, 20, i);
    return sd == null || !m ? null : (4 * sd) / m;
  });
  const bbRk = percentRank(bbw, 200, n - 1);
  return { word: rk <= 20 ? "quiet" : rk >= 80 ? "wild" : "normal", turn: rk0 == null ? "" : rk - rk0 >= 15 ? "↑" : rk - rk0 <= -15 ? "↓" : "", squeeze: bbRk != null && bbRk <= 10 };
}

/** Realized volatility: the spread of the last 30 daily returns in yearly terms, percent. Crypto trades 365 days a year, the rest 252. */
export function realizedVol(daily: Bar[], crypto: boolean): number | null {
  if (daily.length < 31) return null;
  const r = daily.map((k, i) => (i ? Math.log(k.c / daily[i - 1].c) : 0));
  const sd = stdev(r, 30, r.length - 1);
  return sd == null ? null : sd * Math.sqrt(crypto ? 365 : 252) * 100;
}


/** An average drawn as it moved, one point per bar of its own timeframe: for the chart to step onto its bars. */
export interface MaCurve {
  label: string;
  /** Its timeframe's bar length. */
  ms: number;
  dotted?: boolean;
  points: { t: number; v: number }[];
}
const curveOf = (bars: Bar[], values: number[], label: string, ms: number, dotted = false): MaCurve[] => {
  const points = bars.map((k, i) => ({ t: k.t, v: values[i] })).filter((p) => Number.isFinite(p.v));
  return points.length ? [{ label, ms, dotted, points }] : [];
};
/** The MAs row as curves: the 4h 200 EMA and the daily 21 EMA, 50 and 200. */
export function maCurves(h4: Bar[], daily: Bar[]): MaCurve[] {
  const dc = daily.map((k) => k.c);
  return [
    ...curveOf(h4, ema(h4.map((k) => k.c), 200), "4h 200", 4 * 3_600_000),
    ...curveOf(daily, ema(dc, 21), "21D", 86_400_000, true),
    ...curveOf(daily, smaLine(dc, 50), "50D", 86_400_000),
    ...curveOf(daily, smaLine(dc, 200), "200D", 86_400_000),
  ];
}
/** The weekly row's averages as curves: the 20 and 21 band, and the 200 where asked. */
export function weeklyCurves(weeks: Bar[], with200: boolean): MaCurve[] {
  const wc = weeks.map((k) => k.c);
  const ms = 7 * 86_400_000;
  return [...curveOf(weeks, smaLine(wc, 20), "W 20", ms), ...curveOf(weeks, ema(wc, 21), "W 21", ms, true), ...(with200 ? curveOf(weeks, smaLine(wc, 200), "200W", ms) : [])];
}
