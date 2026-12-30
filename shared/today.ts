/**
 * The Today page's figures: what is open and what it risks, and what the day,
 * the week and the month have made. Worked in R throughout: R needs no
 * account size, and it is the one unit safe to show with amounts hidden.
 *
 * Pure, so the page and its tests read the same numbers.
 */
import type { Trade, TradeFill } from "./schema";
import { computeMetrics, isSettled } from "./metrics";
import { bookedSoFar, positionLedger } from "./fills";
import { initialRiskOnTrade, openRisk, restingRisk, type RestingRisk } from "./exposure";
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
  /** Unrealised on what is left, in R of the opening risk, as openUsd is in dollars. Null without a live price or a stop. */
  openR: number | null;
  /** How far price itself is from the average entry, in R, whatever was taken off. The bar's scale. */
  priceR?: number | null;
  /** The same two in dollars: banked by takes, and unrealised on what is left at the live price. */
  bookedUsd: number | null;
  openUsd: number | null;
  /** Distance to the stop in force and to the target, in R. */
  toStopR: number | null;
  toTargetR: number | null;
  /** Price is through the stop or the target and the trade is still open. */
  crossed: "stop" | "target" | null;
  entryType: string | null;
  /** The pair trade it is a leg of, if any. */
  pairId?: string | null;
  /** How far it has gone each way since the entry, in R: the best (its way) and the worst (against it). */
  bestR?: number | null;
  worstR?: number | null;
}

export interface TodayBoard {
  open: OpenLine[];
  pending: number;
  /** Sum of the open lines that could be priced; null when none could. */
  openR: number | null;
  bookedR: number;
  /** The same two in dollars; open is null when nothing could be priced. */
  openUsd: number | null;
  bookedUsd: number;
  /** What every working stop hit at once would cost, in R, and how many open trades have no stop. */
  atRiskR: number;
  /** The same in dollars. */
  atRiskDollars: number;
  unpriced: number;
  /** Orders waiting for a fill, and what they would add if all filled. */
  waiting: RestingRisk;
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
  /** Net result in dollars. */
  usd: number;
}

const startOfDay = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
/** Monday, local. */
const startOfWeek = (now: Date) => startOfDay(now) - ((now.getDay() + 6) % 7) * 86400_000;
const startOfMonth = (now: Date) => new Date(now.getFullYear(), now.getMonth(), 1).getTime();

/** The stop's distance from the average entry, in R: what a price's own distance to the stop is measured against. */
const rAtEntry = (t: T, avgEntry: number) => (avgEntry > 0 ? standingOf(t, avgEntry).toStopR : null);

export function todayBoard(trades: T[], marks: Record<number, { price: number; hi?: number; lo?: number }> | undefined, now: Date = new Date()): TodayBoard {
  const open: OpenLine[] = [];
  let openR = 0;
  let bookedR = 0;
  let openUsd = 0;
  let bookedUsd = 0;
  let anyUsd = false;
  for (const t of trades) {
    if (t.status !== "open") continue;
    const mark = marks?.[t.id];
    const s = mark ? standingOf(t, mark.price) : null;
    const led = positionLedger(t);
    const entryR = rAtEntry(t, led.avgEntry);
    // The high and low since the entry, read as R the same way the live price is.
    const short = t.direction === "short";
    const rAt = (px: number | undefined) => {
      if (typeof px !== "number" || !(px > 0)) return null;
      const at = standingOf(t, px);
      return at.toStopR != null && entryR != null ? at.toStopR - entryR : at.currentR;
    };
    const priceR = s?.toStopR != null && entryR != null ? s.toStopR - entryR : (s?.currentR ?? null);
    const bestR = rAt(short ? mark?.lo : mark?.hi);
    const worstR = rAt(short ? mark?.hi : mark?.lo);
    const b = bookedSoFar(t);
    const risk = initialRiskOnTrade(t);
    const booked = b && risk && risk > 0 ? b.booked / risk : b ? null : 0;
    // What the takes banked is counted beside it, not in it.
    const left = s?.currentR == null ? null : s.currentR - (booked ?? 0);
    if (left != null) openR += left;
    if (booked) bookedR += booked;
    const oUsd = mark && led.openQty > 0 ? (mark.price - led.avgEntry) * led.openQty * (t.pointValue ?? 1) * (t.direction === "short" ? -1 : 1) : mark ? 0 : null;
    const bUsd = b ? b.booked : 0;
    if (oUsd != null) {
      openUsd += oUsd;
      anyUsd = true;
    }
    bookedUsd += bUsd;
    open.push({
      id: t.id,
      symbol: t.symbol,
      direction: t.direction,
      leftPct: b ? b.leftPct : 100,
      bookedR: booked,
      openR: left,
      priceR,
      bookedUsd: bUsd,
      openUsd: oUsd,
      toStopR: s?.toStopR ?? null,
      toTargetR: s?.toTargetR ?? null,
      crossed: s?.crossedStop ? "stop" : s?.crossedTarget ? "target" : null,
      entryType: t.entryType ?? null,
      pairId: t.pairId ?? null,
      bestR: bestR != null && priceR != null ? Math.max(bestR, priceR) : bestR,
      worstR: worstR != null && priceR != null ? Math.min(worstR, priceR) : worstR,
    });
  }
  // The trade nearest its stop first: it is the one that needs looking at.
  open.sort((a, b) => (a.toStopR ?? Infinity) - (b.toStopR ?? Infinity));

  const settled = trades
    .filter((t) => isSettled(t) && t.exitTime)
    .map((t) => {
      const m = computeMetrics(t);
      return { t, at: new Date(t.exitTime as string).getTime(), r: m.actualR, usd: m.actualPnL ?? m.grossPnL ?? 0 };
    })
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => b.at - a.at);
  const tally = (from: number): Tally => {
    let n = 0;
    let r = 0;
    let usd = 0;
    for (const x of settled) {
      if (x.at < from) break;
      n++;
      r += x.r ?? 0;
      usd += x.usd;
    }
    return { trades: n, r, usd };
  };
  const last30 = settled.slice(0, 30).filter((x) => x.r != null);
  const wins = last30.filter((x) => (x.r as number) > 0).length;
  const risk = openRisk(trades);

  return {
    open,
    pending: trades.filter((t) => t.status === "pending").length,
    openR: open.some((t) => t.openR != null) ? openR : null,
    bookedR,
    openUsd: anyUsd ? openUsd : null,
    bookedUsd,
    atRiskR: risk.r,
    atRiskDollars: risk.dollars,
    unpriced: risk.unpriced,
    waiting: restingRisk(trades),
    today: tally(startOfDay(now)),
    week: tally(startOfWeek(now)),
    month: tally(startOfMonth(now)),
    recent: { trades: last30.length, wins, winRate: last30.length ? wins / last30.length : null },
    lastClosed: settled.slice(0, 6).map((x) => ({ id: x.t.id, symbol: x.t.symbol, direction: x.t.direction, exitTime: x.t.exitTime as string, r: x.r ?? null, entryType: x.t.entryType ?? null })),
  };
}

/**
 * Where price stands between an open trade's stop and its target, as
 * fractions of that span: the stop is 0 and the target is 1. Null without
 * both a stop and a target in force, or without a live price.
 */
export function standingBar(t: Pick<OpenLine, "openR" | "priceR" | "toStopR" | "toTargetR" | "bestR" | "worstR">): { price: number; entry: number | null; best: number | null; worst: number | null } | null {
  if (t.toStopR == null || t.toTargetR == null) return null;
  const span = t.toStopR + t.toTargetR;
  if (!(span > 0)) return null;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const gone = t.priceR ?? t.openR;
  const entry = gone == null ? null : (t.toStopR - gone) / span;
  // How far it went each way since the entry, on the same scale: the entry plus that many R of the span.
  const at = (r: number | null | undefined) => (entry == null || r == null ? null : clamp(entry + r / span));
  return { price: clamp(t.toStopR / span), entry: entry == null ? null : clamp(entry), best: at(t.bestR), worst: at(t.worstR) };
}

export interface Need {
  id: "near-stop" | "review" | "outcome" | "missing" | "moves" | "export" | "plan";
  /** How many things are waiting; shown as the row's number. */
  n: number;
  what: string;
  why: string;
  /** The word on the row's link, and where it goes. */
  act: string;
  href: string;
}

/**
 * Everything that is waiting on the owner, as one list in the order to deal
 * with it: money at risk first, then the record, then the portfolios
 * followed. An item with nothing waiting is left out, so an empty list
 * means nothing is.
 */
export function needsYou(v: {
  open: OpenLine[];
  /** Closed and not reviewed, with the oldest such day (a label, already worded). */
  unreviewed: number;
  oldestUnreviewed: string | null;
  /** Where to go to review: a day's page. */
  reviewHref: string;
  /** Closed with no word on whether the target or the stop came first. */
  noOutcome: number;
  /** Trades with a field the statistics need left empty. */
  missing: number;
  /** Position changes in the followed portfolios in the last few days; null when not followed. */
  freshMoves: number | null;
  /** Days since the fund export was last loaded; null when there is none, or it is not followed. */
  exportAgeDays: number | null;
  planWritten: boolean;
}): Need[] {
  const out: Need[] = [];
  const s = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const near = v.open.filter((t) => t.crossed === "stop" || (t.toStopR != null && t.toStopR < 0.25));
  if (near.length) {
    const first = near[0];
    out.push({
      id: "near-stop",
      n: near.length,
      what: first.crossed === "stop" ? `${first.symbol} is through its stop and still open` : `${first.symbol} is ${Math.max(0, first.toStopR as number).toFixed(1)}R from its stop`,
      why: near.length > 1 ? `and ${near.length - 1} more within a quarter R` : "The nearest of what is open",
      act: "Open",
      href: `/trade/${first.id}`,
    });
  }
  if (v.unreviewed > 0)
    out.push({ id: "review", n: v.unreviewed, what: s(v.unreviewed, "Closed trade not reviewed", "Closed trades not reviewed"), why: v.oldestUnreviewed ? `Oldest from ${v.oldestUnreviewed}` : "Each one waits for its review", act: "Review", href: v.reviewHref });
  if (v.noOutcome > 0)
    out.push({ id: "outcome", n: v.noOutcome, what: s(v.noOutcome, "Trade with no word on how it ended", "Trades with no word on how they ended"), why: "Target or stop: which came first?", act: "Answer", href: "/journal" });
  if (v.missing > 0) out.push({ id: "missing", n: v.missing, what: s(v.missing, "Trade with a field left empty", "Trades with a field left empty"), why: "The statistics leave these out", act: "Fill in", href: "/journal" });
  if (v.freshMoves != null && v.freshMoves > 0)
    out.push({ id: "moves", n: v.freshMoves, what: s(v.freshMoves, "New move in the portfolios you follow", "New moves in the portfolios you follow"), why: "Opened, added, cut or closed in the last 3 days", act: "Look", href: "/portfolio/following" });
  if (v.exportAgeDays != null && v.exportAgeDays >= 2)
    out.push({ id: "export", n: v.exportAgeDays, what: `The Sigil export is ${v.exportAgeDays} days old`, why: "Its moves are only as fresh as the last file", act: "Upload", href: "/portfolio/following" });
  if (!v.planWritten) out.push({ id: "plan", n: 1, what: "No plan written for today", why: "Bias, what would change it, and your limits", act: "Write", href: "/" });
  return out;
}

/**
 * A trade waiting for a fill against the live price: how far price is from the entry (a share of price),
 * and where entry and price sit between the stop and the target (0 at the stop, 1 at the target), as the
 * open trades' bar draws them. Price beyond either end is pinned to it.
 */
export function waitingStanding(
  t: { direction?: string | null; entryPrice: number; initialStop?: number | null; initialTarget?: number | null },
  price: number | null | undefined,
  range?: { hi?: number; lo?: number },
): { away: number | null; bar: { entry: number; price: number | null; best: number | null; worst: number | null } | null } {
  const live = typeof price === "number" && price > 0 ? price : null;
  const away = live != null && t.entryPrice > 0 ? Math.abs(live - t.entryPrice) / live : null;
  const stop = t.initialStop;
  const target = t.initialTarget;
  if (stop == null || target == null || stop === target) return { away, bar: null };
  const long = t.direction !== "short";
  const span = long ? target - stop : stop - target;
  if (!(span > 0)) return { away, bar: null };
  const at = (x: number) => Math.max(0, Math.min(1, (long ? x - stop : stop - x) / span));
  // How far price went since the order was placed: toward the target (best) and toward the stop (worst).
  const px = (x: number | undefined) => (typeof x === "number" && x > 0 ? at(x) : null);
  const best = px(long ? range?.hi : range?.lo);
  const worst = px(long ? range?.lo : range?.hi);
  return { away, bar: { entry: at(t.entryPrice), price: live != null ? at(live) : null, best, worst } };
}
