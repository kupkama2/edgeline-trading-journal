/**
 * The Today page's figures: what is open and what it risks, and what the day,
 * the week and the month have made. Worked in R throughout: R needs no
 * account size, and it is the one unit safe to show with amounts hidden.
 *
 * Pure, so the page and its tests read the same numbers.
 */
import type { Trade, TradeFill } from "./schema";
import { computeMetrics, isSettled } from "./metrics";
import { bookedSoFar } from "./fills";
import { initialRiskOnTrade, openRisk } from "./exposure";
import { standingOf } from "./marks";

type T = Trade & { fills?: TradeFill[] };

export interface OpenLine {
  id: number;
  symbol: string;
  direction: string;
  /** Percent of the position still on. */
  leftPct: number;
  /** Banked by takes so far, in R of the opening risk. Null when the risk is unknown. */
  bookedR: number | null;
  /** Unrealised on what is left, in R. Null without a live price or a stop. */
  openR: number | null;
  /** Distance to the stop in force and to the target, in R. */
  toStopR: number | null;
  toTargetR: number | null;
  /** Price is through the stop or the target and the trade is still open. */
  crossed: "stop" | "target" | null;
  entryType: string | null;
}

export interface TodayBoard {
  open: OpenLine[];
  pending: number;
  /** Sum of the open lines that could be priced; null when none could. */
  openR: number | null;
  bookedR: number;
  /** What every working stop hit at once would cost, in R, and how many open trades have no stop. */
  atRiskR: number;
  unpriced: number;
  today: Tally;
  week: Tally;
  month: Tally;
  /** Of the last thirty settled trades. */
  recent: { trades: number; wins: number; winRate: number | null };
  lastClosed: { id: number; symbol: string; direction: string; exitTime: string; r: number | null; entryType: string | null }[];
}

export interface Tally {
  trades: number;
  r: number;
}

const startOfDay = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
/** Monday, local. */
const startOfWeek = (now: Date) => startOfDay(now) - ((now.getDay() + 6) % 7) * 86400_000;
const startOfMonth = (now: Date) => new Date(now.getFullYear(), now.getMonth(), 1).getTime();

export function todayBoard(trades: T[], marks: Record<number, { price: number }> | undefined, now: Date = new Date()): TodayBoard {
  const open: OpenLine[] = [];
  let openR = 0;
  let bookedR = 0;
  for (const t of trades) {
    if (t.status !== "open") continue;
    const mark = marks?.[t.id];
    const s = mark ? standingOf(t, mark.price) : null;
    const b = bookedSoFar(t);
    const risk = initialRiskOnTrade(t);
    const booked = b && risk && risk > 0 ? b.booked / risk : b ? null : 0;
    if (s?.currentR != null) openR += s.currentR;
    if (booked) bookedR += booked;
    open.push({
      id: t.id,
      symbol: t.symbol,
      direction: t.direction,
      leftPct: b ? b.leftPct : 100,
      bookedR: booked,
      openR: s?.currentR ?? null,
      toStopR: s?.toStopR ?? null,
      toTargetR: s?.toTargetR ?? null,
      crossed: s?.crossedStop ? "stop" : s?.crossedTarget ? "target" : null,
      entryType: t.entryType ?? null,
    });
  }
  // The trade nearest its stop first: it is the one that needs looking at.
  open.sort((a, b) => (a.toStopR ?? Infinity) - (b.toStopR ?? Infinity));

  const settled = trades
    .filter((t) => isSettled(t) && t.exitTime)
    .map((t) => ({ t, at: new Date(t.exitTime as string).getTime(), r: computeMetrics(t).actualR }))
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => b.at - a.at);
  const tally = (from: number): Tally => {
    let n = 0;
    let r = 0;
    for (const x of settled) {
      if (x.at < from) break;
      n++;
      r += x.r ?? 0;
    }
    return { trades: n, r };
  };
  const last30 = settled.slice(0, 30).filter((x) => x.r != null);
  const wins = last30.filter((x) => (x.r as number) > 0).length;
  const risk = openRisk(trades);

  return {
    open,
    pending: trades.filter((t) => t.status === "pending").length,
    openR: open.some((t) => t.openR != null) ? openR : null,
    bookedR,
    atRiskR: risk.r,
    unpriced: risk.unpriced,
    today: tally(startOfDay(now)),
    week: tally(startOfWeek(now)),
    month: tally(startOfMonth(now)),
    recent: { trades: last30.length, wins, winRate: last30.length ? wins / last30.length : null },
    lastClosed: settled.slice(0, 6).map((x) => ({ id: x.t.id, symbol: x.t.symbol, direction: x.t.direction, exitTime: x.t.exitTime as string, r: x.r ?? null, entryType: x.t.entryType ?? null })),
  };
}
