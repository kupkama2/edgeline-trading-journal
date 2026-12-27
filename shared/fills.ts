/**
 * The position ledger — what a trade's fills add up to.
 *
 * A trade with fills is one idea executed in pieces: the entry, maybe adds,
 * maybe partials, then the close. This module walks those pieces in time
 * order and answers the questions the flat trade row no longer can on its
 * own: what is the average entry now, how much is still on, and how much is
 * already banked.
 *
 * Two conventions, chosen deliberately and used everywhere:
 *
 *  - Adds move the WEIGHTED AVERAGE entry, and partials realise against that
 *    average — cash-flow accounting, the same maths the broker uses.
 *  - 1R is what everything that went on risked against the ORIGINAL stop:
 *    the opening fill and every add, each from its own price. A ladder that
 *    fills one small limit first and the rest after is one trade, and its
 *    whole planned loss is 1R, not the first fill's. A stop moved later does
 *    not change it: that shows as more or less than 1R at risk.
 */
import { parseExtraTargets } from "./trade-helpers";
import type { Trade, TradeFill } from "./schema";

/** A trade whose fills came along for the ride (TradeWithTags satisfies this). */
export type TradeWithFills = Trade & { fills?: TradeFill[] };

/**
 * 1R in dollars: the opening fill and every add, each from its price to the
 * original stop. An add already through that stop adds nothing. Null with no
 * stop, or when nothing was at risk.
 */
export function plannedRisk(t: TradeWithFills): number | null {
  if (t.initialStop == null) return null;
  const stop = t.initialStop;
  const sign = t.direction === "short" ? -1 : 1;
  let d = Math.abs(t.entryPrice - stop) * baseQty(t.size, t.sizeUnit, t.entryPrice);
  for (const f of t.fills ?? []) {
    if (f.kind !== "add") continue;
    d += Math.max(0, sign * (f.price - stop)) * baseQty(f.size, t.sizeUnit, f.price);
  }
  const out = d * (t.pointValue ?? 1);
  return out > 0 && Number.isFinite(out) ? out : null;
}

/** Convert a size in the trade's unit into base units (contracts/coins). */
export function baseQty(size: number, unit: string, price: number): number {
  if (unit === "quote") return price > 0 ? size / price : 0;
  return size;
}

export interface PositionLedger {
  /** Weighted average entry across the opening fill and every add. */
  avgEntry: number;
  /** Base-unit quantity still open after all partials. */
  openQty: number;
  /** Base-unit quantity of the original entry alone. */
  initialQty: number;
  /** P&L already banked by partials, in dollars. */
  realizedPnL: number;
  /** Count of each kind, for the UI's little chips. */
  adds: number;
  partials: number;
}

/**
 * Walk the fills in time order and produce the ledger.
 *
 * A partial larger than what is open is clamped rather than driven negative —
 * the journal records what happened, and "sold more than you had" is a data
 * entry slip, not a short position materialising mid-trade.
 */
export function positionLedger(t: TradeWithFills): PositionLedger {
  return walkFills(t);
}

/** Intermediate quantities for a chart, using the exact same ledger as P&L. */
export function fillHistory(t: TradeWithFills) {
  const rows: {fill:TradeFill; avgEntry:number; left:number | null}[] = [];
  walkFills(t,(fill,avgEntry,qty,added)=>rows.push({fill,avgEntry,left:added>0 ? qty/added : null}));
  return rows;
}

function walkFills(t:TradeWithFills, visit?:(fill:TradeFill,avg:number,qty:number,added:number)=>void):PositionLedger {
  const sign = t.direction === "long" ? 1 : -1;
  const pv = t.pointValue ?? 1;
  const initialQty = baseQty(t.size, t.sizeUnit, t.entryPrice);

  let added = initialQty;
  let qty = initialQty;
  let avgEntry = t.entryPrice;
  let realized = 0;
  let adds = 0;
  let partials = 0;

  const ordered = [...(t.fills ?? [])].sort((a, b) => a.time.localeCompare(b.time));
  for (const f of ordered) {
    const fq = baseQty(f.size, t.sizeUnit, f.price);
    if (f.kind === "add") {
      // New average = total cost / total quantity.
      avgEntry = qty + fq > 0 ? (avgEntry * qty + f.price * fq) / (qty + fq) : avgEntry;
      qty += fq;
      added += fq;
      adds += 1;
    } else {
      const closing = Math.min(fq, qty);
      realized += sign * (f.price - avgEntry) * closing * pv;
      qty -= closing;
      partials += 1;
    }
    visit?.(f,avgEntry,qty,added);
  }

  return { avgEntry, openQty: qty, initialQty, realizedPnL: realized, adds, partials };
}

/**
 * Total P&L for a closed trade with fills: everything the partials banked,
 * plus the remainder settled at the exit price.
 *
 * The exit price here is the price the LAST slice came off at, not the
 * average across the whole position — see `residualFromAverage` for the
 * conversion, and for why the difference is worth being strict about.
 */
/**
 * What an open trade has already banked, and how much of it is still on.
 *
 * Null until something has been taken off: a trade with no partials has
 * nothing booked and all of it left, and saying so on every row is noise.
 * "Left" is against everything that went on, the entry and every add, so a
 * trade scaled into and then trimmed reads as the share of the whole that
 * remains, never above a hundred.
 */
export function bookedSoFar(t: TradeWithFills): { booked: number; leftPct: number; partials: number } | null {
  const led = positionLedger(t);
  if (led.partials === 0) return null;
  const added = (t.fills ?? []).filter((f) => f.kind === "add").reduce((s, f) => s + baseQty(f.size, t.sizeUnit, f.price), 0);
  const total = led.initialQty + added;
  if (!(total > 0)) return null;
  return { booked: led.realizedPnL, leftPct: Math.max(0, Math.min(100, (led.openQty / total) * 100)), partials: led.partials };
}

export function totalPnLWithFills(t: TradeWithFills): number | null {
  if (t.exitPrice == null) return null;
  const sign = t.direction === "long" ? 1 : -1;
  const led = positionLedger(t);
  return led.realizedPnL + sign * (t.exitPrice - led.avgEntry) * led.openQty * (t.pointValue ?? 1);
}

/**
 * Flatten a scaled trade back into a single entry and a single exit.
 *
 * Sometimes the scaling is noise: you took three pieces, the broker reports
 * one average, and you would rather the journal said the same. This computes
 * the one-in/one-out trade that settles for EXACTLY the same money — total
 * quantity, the volume-weighted average of everything bought, and the
 * volume-weighted average of everything sold.
 *
 * That equality is not an approximation. Once a position is flat, P&L is
 * cash-flow: proceeds minus cost. Average-cost bookkeeping and a single
 * averaged round trip agree on both sides of that subtraction, so collapsing
 * the fills cannot move the number — only the story of how it got there.
 *
 * R is a different matter, and only when the trade was scaled IN. This app
 * measures R against the original planned risk — entry-to-stop on the size
 * you opened with — so folding adds into the entry and size necessarily
 * rebases the denominator: a trade that risked $20 by plan and became a $60
 * position reports the same dollars against a larger 1R. Collapsing a trade
 * that was only scaled OUT touches neither entry nor size, so its R is
 * untouched too. Callers should say so before doing it to a scaled-in trade.
 *
 * Returns null when there is nothing to collapse (no fills, or the trade has
 * not been closed, so there is no final sell to average against).
 */
export function collapseFills(
  t: TradeWithFills,
): { size: number; entryPrice: number; exitPrice: number } | null {
  if (!t.fills?.length || t.exitPrice == null) return null;

  let boughtQty = baseQty(t.size, t.sizeUnit, t.entryPrice);
  let boughtCost = boughtQty * t.entryPrice;
  let soldQty = 0;
  let soldProceeds = 0;

  for (const f of [...t.fills].sort((a, b) => a.time.localeCompare(b.time))) {
    const q = baseQty(f.size, t.sizeUnit, f.price);
    if (f.kind === "add") {
      boughtQty += q;
      boughtCost += q * f.price;
    } else {
      // Clamp for the same reason positionLedger does: a partial bigger than
      // the position is a typo, not a reversal.
      const closing = Math.min(q, boughtQty - soldQty);
      soldQty += closing;
      soldProceeds += closing * f.price;
    }
  }

  // Whatever is still open settles at the recorded exit.
  const rest = Math.max(0, boughtQty - soldQty);
  soldQty += rest;
  soldProceeds += rest * t.exitPrice;

  if (!(boughtQty > 0) || !(soldQty > 0)) return null;
  const entryPrice = boughtCost / boughtQty;
  const exitPrice = soldProceeds / soldQty;

  return {
    // Quote-sized trades store notional, and notional/entry must still give
    // back the same base quantity, so the size travels through the new entry.
    size: t.sizeUnit === "quote" ? boughtQty * entryPrice : boughtQty,
    entryPrice,
    exitPrice,
  };
}

/**
 * Convert a size typed in one unit into the trade's own unit, at the fill
 * price. Fills are STORED in the trade's unit — this exists so the dialog can
 * accept "take $2,750 off" on a coin-sized position (or "take 0.05 BTC" on a
 * notional-sized one) and hand the ledger the number it already speaks.
 * Crossing units needs a price; without one there is no conversion, so null.
 */
export function convertFillSize(
  size: number,
  from: "base" | "quote",
  to: "base" | "quote",
  price: number,
): number | null {
  if (!isFinite(size) || size <= 0) return null;
  if (from === to) return size;
  if (!isFinite(price) || price <= 0) return null;
  return to === "base" ? size / price : size * price;
}

/**
 * Equal-split suggestion for the next partial: what's still on, divided by
 * the planned TP levels not yet taken. Returned in the trade's own size unit
 * (USD for quote-sized trades, converted at the given price, falling back to
 * the next planned TP). Futures suggest whole contracts; coins split
 * fractionally.
 *
 * Null when no hint applies: one level (or none) left — that piece is the
 * exit and belongs to Close — or a position too small to split, like a 1-lot.
 * The last taker naturally inherits whatever rounding left behind, because
 * the suggestion is recomputed from what actually remains each time.
 */
export function suggestPartialSize(
  t: TradeWithFills,
  price?: number | null,
): number | null {
  const led = positionLedger(t);
  const tps = [t.initialTarget, ...parseExtraTargets(t.extraTargets)].filter(
    (x): x is number => x != null,
  );
  const remaining = tps.length - led.partials;
  if (remaining < 2 || led.openQty <= 0) return null;
  const base = led.openQty / remaining;

  if (t.sizeUnit === "quote") {
    const px = price && price > 0 ? price : (tps[led.partials] ?? t.entryPrice);
    const usd = Math.round(base * px);
    return usd > 0 ? usd : null;
  }
  const s =
    (t.pointValue ?? 1) !== 1
      ? Math.max(1, Math.round(base))
      : Math.round(base * 1e4) / 1e4;
  return s > 0 && s < led.openQty - 1e-9 ? s : null;
}

/**
 * Can this fill be applied? Returns an error message, or null when fine.
 *
 * A partial that would flatten the position entirely is refused on purpose:
 * the LAST piece is the exit, and it belongs in the close flow where the exit
 * reason, MAE/MFE and demons get recorded. Letting a partial zero the trade
 * would leave an "open" position of nothing, invisible to every closing ritual
 * the journal is built around.
 */
export function validateFill(
  t: TradeWithFills,
  fill: { kind: "add" | "partial"; price: number; size: number },
): string | null {
  // Open OR closed. Scaling used to be a live-management feature, so this
  // refused anything that was not still running — which meant a trade logged
  // after the fact could never record what actually happened inside it. "I
  // took two partials and then the rest stopped out" is an ordinary trade and
  // an important one: it is the difference between a −1R and a small winner,
  // and the ledger has always computed it correctly. Only the gate was wrong.
  if (t.status !== "open" && t.status !== "closed") {
    return "This trade never held a position, so there is nothing to scale.";
  }
  if (!(fill.price > 0) || !(fill.size > 0)) return "Price and size must be positive.";

  if (fill.kind === "partial") {
    const led = positionLedger(t);
    const fq = baseQty(fill.size, t.sizeUnit, fill.price);
    if (fq >= led.openQty - 1e-9) {
      // The last piece is the exit, in both directions. On a running trade it
      // belongs in the close flow, where the reason and the path get recorded.
      // On a closed one the remainder is what the recorded exit price settles,
      // so flattening it here would leave the trade claiming an exit that
      // priced none of it.
      return t.status === "closed"
        ? "That closes the whole position — leave the last piece for the recorded exit, or log this one smaller."
        : "That would close the whole position — use Close instead, so the exit gets recorded properly.";
    }
  }
  return null;
}

/**
 * Did this fill happen while the trade was on?
 *
 * A warning rather than a refusal, deliberately. Nothing downstream breaks —
 * the ledger only cares about the order fills fall in relative to each other,
 * never about the trade's own timestamps — so a fill dated an hour late is a
 * typo worth pointing at, not a reason to stop someone recording what they
 * did. Null when there is nothing to check against.
 */
export function fillOutsideTrade(
  t: { entryTime?: string | null; exitTime?: string | null; status?: string },
  time: string | null | undefined,
): string | null {
  if (!time) return null;
  if (t.entryTime && time < t.entryTime) return "That is before the trade was opened.";
  if (t.status === "closed" && t.exitTime && time > t.exitTime) {
    return "That is after the trade was closed.";
  }
  return null;
}

/**
 * How much of the position the logged exits account for, and what the rest
 * must have come off at.
 *
 * The flow this exists for: the exchange's average close is the one number
 * that is always easy to copy and always right, so it is the one worth
 * trusting. The individual exits are not equally easy — a limit clip is one
 * tidy row, a market close is a dozen prints — so a trader reasonably logs
 * the tidy ones and stops.
 *
 * That leaves a gap, and the trade's exit price is not the answer to it. Here
 * the exit price means the price the LAST slice came off at, which is what
 * the ledger settles the remainder at; the exchange's figure is the average
 * across the whole position. The two are different numbers and nothing in the
 * data says which one got typed in — so rather than guess, the average is
 * asked for and the remainder solved from it.
 *
 * Given an average that is known to be right there is exactly one price the
 * rest can have come off at, and once it is in the exit field the total is
 * the one the exchange printed.
 */
export interface ExitCoverage {
  /** Base-unit quantity the partials account for. */
  coveredQty: number;
  /** Everything that had to come off: the entry plus any adds. */
  totalQty: number;
  /** Still carried by the trade's own exit price. */
  residualQty: number;
  /** 0..1, how much of the position the partials cover. */
  covered: number;
}

export function exitCoverage(t: TradeWithFills): ExitCoverage | null {
  const fills = t.fills ?? [];
  const partials = fills.filter((f) => f.kind !== "add");
  if (partials.length === 0) return null;

  const totalQty =
    baseQty(t.size, t.sizeUnit, t.entryPrice) +
    fills
      .filter((f) => f.kind === "add")
      .reduce((n, f) => n + baseQty(f.size, t.sizeUnit, f.price), 0);
  const coveredQty = partials.reduce((n, f) => n + baseQty(f.size, t.sizeUnit, f.price), 0);

  return {
    coveredQty,
    totalQty,
    residualQty: totalQty - coveredQty,
    covered: totalQty > 0 ? coveredQty / totalQty : 0,
  };
}

export interface ResidualSolve {
  /** The price the unlogged remainder must have come off at. */
  price: number | null;
  /** Why there is no price, in words worth showing. */
  problem: string | null;
}

/**
 * Solve the remainder from an average that is known to be right.
 *
 * It refuses rather than guesses when the arithmetic comes out absurd. A
 * mistyped partial size produces a perfectly computable price that is nowhere
 * near the trade, and a number like that written into the exit field as fact
 * is worse than the gap it filled.
 */
export function residualFromAverage(t: TradeWithFills, average: number): ResidualSolve {
  const cov = exitCoverage(t);
  if (!cov || !(average > 0)) return { price: null, problem: null };

  if (cov.coveredQty > cov.totalQty * 1.005) {
    return { price: null, problem: "These exits already come to more than the position." };
  }
  if (cov.residualQty <= cov.totalQty * 0.005) {
    return {
      price: null,
      problem: "These exits already cover the position — there is no remainder to price.",
    };
  }

  const partials = (t.fills ?? []).filter((f) => f.kind !== "add");
  const proceeds = partials.reduce(
    (n, f) => n + f.price * baseQty(f.size, t.sizeUnit, f.price),
    0,
  );
  const price = (average * cov.totalQty - proceeds) / cov.residualQty;

  if (!Number.isFinite(price) || price <= 0) {
    return { price: null, problem: "No positive price for the rest would give that average." };
  }
  /*
   * Believable is measured against THIS TRADE, not against the average that
   * was typed. Anchoring on the average lets a wrong average vouch for the
   * price it produces — type 400 into a trade that ran from 100 to 110 and
   * the solved 841 sits comfortably inside a band drawn around 400, while
   * being nowhere near anything that happened.
   */
  const seen = [t.entryPrice, ...partials.map((f) => f.price)].filter((n) => n > 0);
  const ceiling = Math.max(...seen) * 5;
  const floor = Math.min(...seen) * 0.2;
  if (price > ceiling || price < floor) {
    return {
      price: null,
      problem: `That average puts the rest at ${price.toFixed(4)}, nowhere near this trade — check the average and the sizes.`,
    };
  }

  const dp = Math.min(
    8,
    Math.max(...partials.map((f) => String(f.price).split(".")[1]?.length ?? 0), 2),
  );
  return { price: Number(price.toFixed(dp)), problem: null };
}

/* ------------------------- a fill from the new totals ------------------------- */

/**
 * The fill implied by what the venue shows AFTER it, rather than the fill.
 *
 * Mid-trade, the position panel says the new size and the new average entry;
 * the individual fills are three screens away and there may have been
 * several. One add at the implied price moves the ledger to exactly those
 * totals, which is all the ledger needs — the R, the average and every
 * partial after it come out the same as if each fill had been typed.
 *
 * The same for profit taken: the size left and the profit booked imply how
 * much came off and where.
 *
 * Sizes are in `unit`. A USD size is read against the AVERAGE entry — the
 * cost of what is on — so it means the same before and after a move in price.
 */
export type FromTotals =
  | { ok: true; kind: "add" | "partial"; price: number; size: number; qty: number }
  | { ok: false; problem: string };

const qtyOf = (size: number, unit: "base" | "quote", at: number) => (unit === "quote" ? size / at : size);
const sizeIn = (qty: number, unit: string, price: number) => (unit === "quote" ? qty * price : qty);

export function addFromTotals(
  t: TradeWithFills,
  totals: { size: number; avgEntry: number },
  unit: "base" | "quote" = t.sizeUnit === "quote" ? "quote" : "base",
): FromTotals {
  const { size, avgEntry } = totals;
  if (!(size > 0) || !(avgEntry > 0)) return { ok: false, problem: "Enter the new total size and the new average entry." };
  const led = positionLedger(t);
  const now = qtyOf(size, unit, avgEntry);
  const added = now - led.openQty;
  if (added <= 1e-12) return { ok: false, problem: "That is no bigger than what is on now — nothing was added." };
  const price = (avgEntry * now - led.avgEntry * led.openQty) / added;
  if (!(price > 0) || !Number.isFinite(price))
    return { ok: false, problem: "Those two do not add up: no price for the added size gives that average." };
  return { ok: true, kind: "add", price, size: sizeIn(added, t.sizeUnit, price), qty: added };
}

export function partialFromTotals(
  t: TradeWithFills,
  totals: { size: number; booked: number },
  unit: "base" | "quote" = t.sizeUnit === "quote" ? "quote" : "base",
): FromTotals {
  const { size, booked } = totals;
  if (!(size >= 0) || !Number.isFinite(booked)) return { ok: false, problem: "Enter the size left and the profit booked." };
  const led = positionLedger(t);
  const left = qtyOf(size, unit, led.avgEntry);
  const closed = led.openQty - left;
  if (left <= 1e-12) return { ok: false, problem: "Nothing left is the whole position — close the trade instead." };
  if (closed <= 1e-12) return { ok: false, problem: "That is no smaller than what is on now — nothing was taken." };
  const sign = t.direction === "short" ? -1 : 1;
  const price = led.avgEntry + booked / (sign * closed * (t.pointValue ?? 1));
  if (!(price > 0) || !Number.isFinite(price))
    return { ok: false, problem: "That profit on that size would mean a price below zero — check the two numbers." };
  return { ok: true, kind: "partial", price, size: sizeIn(closed, t.sizeUnit, price), qty: closed };
}

/**
 * The profit already taken off an open trade, one row per take: a venue that fills one close in several pieces
 * (the same price within a few seconds) reads as the one take it was. Each with its share of everything that went
 * on, and what it banked against the average entry at the time.
 */
export function takenParts(t: TradeWithFills): { price: number; size: number; pct: number; pnl: number; time: string }[] {
  const sign = t.direction === "long" ? 1 : -1;
  const pv = t.pointValue ?? 1;
  let qty = baseQty(t.size, t.sizeUnit, t.entryPrice);
  let avg = t.entryPrice;
  let total = qty;
  const out: { price: number; size: number; pnl: number; time: string; at: number }[] = [];
  for (const f of [...(t.fills ?? [])].sort((a, b) => a.time.localeCompare(b.time))) {
    const fq = baseQty(f.size, t.sizeUnit, f.price);
    if (f.kind === "add") {
      avg = qty + fq > 0 ? (avg * qty + f.price * fq) / (qty + fq) : avg;
      qty += fq;
      total += fq;
      continue;
    }
    const closing = Math.min(fq, qty);
    qty -= closing;
    const pnl = sign * (f.price - avg) * closing * pv;
    const at = Date.parse(f.time);
    const prev = out[out.length - 1];
    if (prev && prev.price === f.price && Math.abs(at - prev.at) <= 5_000) {
      prev.size += closing;
      prev.pnl += pnl;
    } else out.push({ price: f.price, size: closing, pnl, time: f.time, at });
  }
  return out.map(({ at: _, ...p }) => ({ ...p, size: Number(p.size.toPrecision(10)), pct: total > 0 ? (p.size / total) * 100 : 0 }));
}
