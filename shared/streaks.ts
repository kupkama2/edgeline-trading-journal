/**
 * Streaks, drawdown, and the shape of the equity curve.
 *
 * Expectancy tells you what a trade is worth on average; it says nothing about
 * the path. Two systems with identical expectancy can differ entirely in
 * whether you could actually sit through them — and the number that decides
 * that is peak-to-trough drawdown, not the average.
 *
 * Drawdown is measured in R as well as dollars, and R is the one to trust: it
 * is comparable across a period where size changed, which dollars are not.
 */
import type { TradeWithTags } from "./schema";
import { computeMetrics } from "./metrics";
import { closedTrades, dailyResults, type DayResult } from "./breakdowns";

export interface Streaks {
  longestWin: number;
  longestLoss: number;
  /** Signed: positive means N wins running right now, negative means N losses. */
  current: number;
}

/**
 * Streaks over trades in the order they were REALISED, not the order they were
 * entered — a streak is a psychological run, and what you feel is the sequence
 * of results landing.
 */
export function streaks(trades: TradeWithTags[]): Streaks {
  const rs = closedTrades(trades)
    .slice()
    .sort((a, b) =>
      (a.exitTime ?? a.entryTime).localeCompare(b.exitTime ?? b.entryTime),
    )
    .map((t) => computeMetrics(t).actualR)
    // A trade without R is neither a win nor a loss, so it neither extends a
    // run nor breaks one.
    .filter((r): r is number => r != null);

  let longestWin = 0;
  let longestLoss = 0;
  let run = 0;

  for (const r of rs) {
    const win = r > 0;
    // A run continues while the sign holds; any flip restarts it at one.
    if (run === 0 || win !== run > 0) run = win ? 1 : -1;
    else run += win ? 1 : -1;

    if (run > longestWin) longestWin = run;
    if (-run > longestLoss) longestLoss = -run;
  }

  return { longestWin, longestLoss, current: run };
}

/** The falls of one running total, by day: in R or in dollars, each from its own peaks. */
export interface Fall {
  /** Deepest peak-to-trough fall, as a positive number. */
  max: number;
  /** The day the trough was reached, so it can be looked up and read about. */
  troughDay: string | null;
  /** How many days the deepest fall lasted from peak to trough. */
  days: number;
  /** Whether the total has since recovered past that peak. */
  recovered: boolean;
  /** How far below its peak it is now. */
  current: number;
}

export interface DrawdownStats {
  r: Fall;
  /** Its own peak and trough: a trade without a stop, or of another size, moves dollars and R apart. */
  pnl: Fall;
  bestDay: DayResult | null;
  worstDay: DayResult | null;
  /** Cumulative R after each trading day, for drawing the curve. */
  equityR: { day: string; cumulativeR: number; cumulativePnL: number }[];
}

const NO_FALL: Fall = { max: 0, troughDay: null, days: 0, recovered: false, current: 0 };
const EMPTY: DrawdownStats = { r: NO_FALL, pnl: NO_FALL, bestDay: null, worstDay: null, equityR: [] };

/** Sums of cents drift by less than this; a fall this small is none. */
const DRIFT = 1e-9;

/**
 * Walk one total once, tracking the running peak. Drawdown is measured
 * from the highest equity seen SO FAR — a later, higher peak does not retro-
 * actively deepen an earlier decline.
 */
function fallOf(points: { day: string; total: number }[]): Fall {
  let peak = 0;
  let peakDay = points[0].day;
  let out = NO_FALL;
  for (const { day, total } of points) {
    if (total >= peak - DRIFT) {
      // A new high ends whatever decline preceded it.
      if (out.troughDay) out = { ...out, recovered: true };
      peak = Math.max(peak, total);
      peakDay = day;
    } else if (peak - total > out.max) {
      // The deepest hole so far, not climbed out of until a new high after it.
      out = { ...out, max: peak - total, troughDay: day, days: daysBetween(peakDay, day), recovered: false };
    }
  }
  const now = peak - points[points.length - 1].total;
  return { ...out, current: now > DRIFT ? now : 0 };
}

/**
 * Daily rather than per-trade: a day is the unit you actually experience, and
 * measuring intra-day peaks would report drawdowns you never sat through.
 */
export function drawdown(trades: TradeWithTags[]): DrawdownStats {
  const days = dailyResults(trades);
  if (!days.length) return EMPTY;

  let cumR = 0;
  let cumPnL = 0;
  const equityR = days.map((d) => {
    cumR += d.r;
    cumPnL += d.pnl;
    return { day: d.day, cumulativeR: cumR, cumulativePnL: cumPnL };
  });

  const sortedByPnL = days.slice().sort((a, b) => a.pnl - b.pnl);

  return {
    r: fallOf(equityR.map((p) => ({ day: p.day, total: p.cumulativeR }))),
    pnl: fallOf(equityR.map((p) => ({ day: p.day, total: p.cumulativePnL }))),
    bestDay: sortedByPnL[sortedByPnL.length - 1] ?? null,
    worstDay: sortedByPnL[0] ?? null,
    equityR,
  };
}

function daysBetween(a: string, b: string): number {
  const ms = new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime();
  return Math.max(0, Math.round(ms / 86400000));
}
