/**
 * Liquidation heatmaps for the Terminal's chart, from two sources that are
 * not the same kind of thing, so they are kept and drawn apart:
 *
 * - The estimate (`modelLiqHeat`): how Coinglass-style heatmaps are made.
 *   Every rise in open interest is a new long and a new short opened at the
 *   bar's typical price; each is spread over assumed leverage (10x, 25x, 50x,
 *   100x) to the price it would be liquidated at. A level is gone once price
 *   trades through it, and falling OI shrinks every level still standing (no
 *   source says which positions closed). It only knows the OI built inside
 *   the bars it is given, and the leverage mix is a guess: it shows where
 *   liquidations would cluster if the guess holds, not where they are.
 * - Hyperliquid's real positions (`liqFineOf`, `hlLiqHeat`): positions there
 *   are public, each with its own liquidation price. Edgeline reads the
 *   largest accounts with each screener update and keeps the result, so this
 *   one is real but covers only those accounts, at those moments.
 */
import type { FlowBar, OiPoint } from "./terminal-flow";
import { oiOnBars } from "./terminal-flow";

/** One column of a heatmap: from `t` until `to` (ms; null = to the chart's right edge), USD per price bin. */
export interface HeatCol {
  t: number;
  to: number | null;
  /** [bin, usd]: the bin's low is bin × step. */
  cells: [number, number][];
}

export interface Heat {
  /** Price per bin. */
  step: number;
  cols: HeatCol[];
  /** The USD that draws at full strength: a high percentile of all cells, so one outlier does not wash out the rest. */
  ref: number;
}

/** The leverage mix assumed for the estimate, with each tier's share of new positions. A guess, stated as one. */
export const LEVERAGE_MIX = [
  { lev: 10, w: 0.35 },
  { lev: 25, w: 0.3 },
  { lev: 50, w: 0.2 },
  { lev: 100, w: 0.15 },
] as const;
/** Maintenance margin taken off the distance: the position is closed before its margin is all gone. */
export const MAINT = 0.005;

/** Where a position opened at `entry` with leverage `lev` would be liquidated. */
export function liqPrice(entry: number, lev: number, side: "long" | "short"): number {
  const d = 1 / lev - MAINT;
  return side === "long" ? entry * (1 - d) : entry * (1 + d);
}

/** A price step for the bins: about 150 across the bars' range, never finer than 0.05% of price. */
export function heatStep(bars: { h: number; l: number; c: number }[]): number {
  if (!bars.length) return 0;
  let hi = -Infinity;
  let lo = Infinity;
  for (const k of bars) {
    if (k.h > hi) hi = k.h;
    if (k.l < lo) lo = k.l;
  }
  const last = bars[bars.length - 1].c;
  const raw = Math.max((hi - lo) / 150, last * 0.0005);
  // A round number, so bins line up with the price axis: 1, 2 or 5 × a power of ten.
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function refOf(cols: HeatCol[]): number {
  const v: number[] = [];
  for (const c of cols) for (const [, usd] of c.cells) if (usd > 0) v.push(usd);
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(v.length * 0.97))];
}

function binned(levels: { price: number; usd: number }[], step: number): [number, number][] {
  const m = new Map<number, number>();
  for (const l of levels) {
    if (!(l.usd > 0) || !(l.price > 0)) continue;
    const b = Math.floor(l.price / step);
    m.set(b, (m.get(b) ?? 0) + l.usd);
  }
  return Array.from(m.entries()).sort((a, b) => a[0] - b[0]);
}

/**
 * The estimate, bar by bar: OI is put on the bars as the flow pane does
 * (each bar's last reading), then, in each bar, levels price traded through
 * are cleared, the bar's OI change is applied, and what stands is a column.
 */
export function modelLiqHeat(bars: FlowBar[], barMs: number, oi: OiPoint[], step: number): Heat {
  const out: Heat = { step, cols: [], ref: 0 };
  if (!bars.length || !oi.length || !(step > 0)) return out;
  const change = new Map(oiOnBars(bars, barMs, oi).map((b) => [b.t, { change: b.change, usd: b.usd }]));
  let live: { price: number; side: "long" | "short"; usd: number }[] = [];
  for (let i = 0; i < bars.length; i++) {
    const k = bars[i];
    // Reached: a long's level at or above the bar's low, a short's at or below its high, was liquidated.
    if (live.length) live = live.filter((p) => (p.side === "long" ? p.price < k.l : p.price > k.h));
    const o = change.get(k.t);
    if (o && o.change > 0) {
      const entry = (k.h + k.l + k.c) / 3;
      // Every new contract has a buyer and a seller: half the new OI is longs, half shorts.
      const each = o.change / 2;
      for (const { lev, w } of LEVERAGE_MIX) {
        live.push({ price: liqPrice(entry, lev, "long"), side: "long", usd: each * w });
        live.push({ price: liqPrice(entry, lev, "short"), side: "short", usd: each * w });
      }
    } else if (o && o.change < 0 && live.length) {
      // Positions closed, nobody says which: every level keeps its share of what is left.
      const was = o.usd - o.change;
      const f = was > 0 ? Math.max(0, o.usd / was) : 0;
      for (const p of live) p.usd *= f;
      live = live.filter((p) => p.usd > 1);
    }
    out.cols.push({ t: k.t, to: i === bars.length - 1 ? null : k.t + barMs, cells: binned(live, step) });
  }
  out.ref = refOf(out.cols);
  return out;
}

/** Hyperliquid's liquidation prices at fine resolution: [price, usd], price the middle of a 0.25% bin, usd < 0 for longs. */
export type FineLiq = [number, number][];

export const FINE_STEP = 0.0025;
export const FINE_SPAN = 0.2;

/**
 * Positions summed into 0.25% bins around the mark, longs negative. A
 * liquidation price on the wrong side of the mark (already past it, or a
 * stale read) or more than 20% away is left out.
 */
export function liqFineOf(mark: number, positions: { szi: number; liquidationPx: number | null }[]): FineLiq {
  const bins = new Map<number, number>();
  if (!(mark > 0)) return [];
  for (const p of positions) {
    if (p.liquidationPx == null || !(p.liquidationPx > 0) || !p.szi) continue;
    const at = p.liquidationPx / mark - 1;
    if (p.szi > 0 ? at >= 0 : at <= 0) continue;
    if (Math.abs(at) > FINE_SPAN) continue;
    const b = Math.round(at / FINE_STEP) || (p.szi > 0 ? -1 : 1);
    const usd = Math.abs(p.szi) * mark;
    bins.set(b, (bins.get(b) ?? 0) + (p.szi > 0 ? -usd : usd));
  }
  const sig = (x: number) => Number(x.toPrecision(6));
  return Array.from(bins.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([b, usd]) => [sig(mark * (1 + b * FINE_STEP)), Math.round(usd)]);
}

/** Hyperliquid's reads as a heatmap: each read stands until the next (the last to the right edge while it is recent). */
export function hlLiqHeat(reads: { at: number; cells: FineLiq }[], step: number, from = -Infinity, now = Date.now()): Heat {
  const out: Heat = { step, cols: [], ref: 0 };
  if (!(step > 0)) return out;
  const rs = reads.filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  for (let i = 0; i < rs.length; i++) {
    const to = i === rs.length - 1 ? null : rs[i + 1].at;
    if (to != null && to < from) continue;
    // A gap of more than three hours is not one read standing: it stops after an hour.
    const end = (to ?? now) - rs[i].at > 3 * 3_600_000 ? rs[i].at + 3_600_000 : to;
    out.cols.push({ t: rs[i].at, to: end, cells: binned(rs[i].cells.map(([price, usd]) => ({ price, usd: Math.abs(usd) })), step) });
  }
  out.ref = refOf(out.cols);
  return out;
}

/**
 * A heatmap as rectangles to paint: each bin's run of columns at the same
 * strength (`levels` steps) is one rectangle, so a level standing for a
 * hundred bars is one fill, not a hundred.
 */
export function heatRects(h: Heat, levels = 10): { t0: number; t1: number | null; bin: number; level: number }[] {
  const out: { t0: number; t1: number | null; bin: number; level: number }[] = [];
  if (!h.ref || !h.cols.length) return out;
  const open = new Map<number, { t0: number; level: number; last: number }>();
  const lv = (usd: number) => Math.min(levels, Math.ceil((usd / h.ref) * levels));
  for (let ci = 0; ci < h.cols.length; ci++) {
    const c = h.cols[ci];
    const here = new Map<number, number>();
    for (const [bin, usd] of c.cells) {
      const l = lv(usd);
      if (l >= 1) here.set(bin, l);
    }
    // A run ends where its bin is gone, changes strength, or the previous column stopped short of this one.
    const prev = ci > 0 ? h.cols[ci - 1] : null;
    const joined = prev != null && prev.to === c.t;
    for (const [bin, run] of Array.from(open)) {
      if (!joined || here.get(bin) !== run.level) {
        out.push({ t0: run.t0, t1: prev!.to, bin, level: run.level });
        open.delete(bin);
      }
    }
    for (const [bin, level] of Array.from(here)) if (!open.has(bin)) open.set(bin, { t0: c.t, level, last: ci });
  }
  const last = h.cols[h.cols.length - 1];
  for (const [bin, run] of Array.from(open)) out.push({ t0: run.t0, t1: last.to, bin, level: run.level });
  return out;
}
