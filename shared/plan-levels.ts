/**
 * The day's plan, as levels on a chart.
 *
 * A plan written as "long above 97,200" is a number to misread: the same
 * figure means nothing without the price around it. So a level is never
 * typed and never listed on its own. It is clicked onto the chart of the
 * symbol it belongs to, drawn there as a labelled line, and read there.
 *
 * A day can hold a plan for several symbols; each keeps its own levels, and
 * the one touched last is the one the page opens on.
 */
import * as z from "zod";

export const PLAN_KINDS = ["long-above", "short-below", "target", "invalid", "watch"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

export const MAX_PLAN_LEVELS = 12;
export const MAX_PLAN_SYMBOLS = 8;
export const MAX_PLAN_LABEL = 24;

export interface PlanLevel {
  /** Stable within a plan: the chart drags and removes a level by it. */
  id: string;
  price: number;
  kind: PlanKind;
  /** A few words of the owner's own, in place of the kind's. */
  label?: string;
}

export interface DayPlan {
  symbol: string;
  levels: PlanLevel[];
  updatedAt: string;
}

/** What each kind says on its line when the owner has not said it in their own words. */
export const PLAN_KIND_WORDS: Record<PlanKind, string> = {
  "long-above": "long above",
  "short-below": "short below",
  target: "target",
  invalid: "invalid past here",
  watch: "watch",
};

const symbol = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Za-z0-9._/-]+$/, "A ticker: letters and digits")
  .transform((s) => s.toUpperCase());

const level = z.object({
  id: z
    .string()
    .min(1)
    .max(24)
    .regex(/^[A-Za-z0-9_-]+$/),
  price: z.number().finite().positive().max(1e12),
  kind: z.enum(PLAN_KINDS),
  label: z.string().trim().max(MAX_PLAN_LABEL).optional(),
});

export const planSymbolSchema = symbol;
export const savePlanSchema = z.object({
  symbol,
  levels: z.array(level).max(MAX_PLAN_LEVELS),
});

/** The words on a level's line: the owner's label, else the kind's. */
export function planLevelTitle(l: Pick<PlanLevel, "kind" | "label">): string {
  const own = (l.label ?? "").trim();
  return own || PLAN_KIND_WORDS[l.kind];
}

/**
 * Levels as they are kept: no two with one id, an empty label dropped, the
 * highest price first (the order the lines stand in on the chart), and no
 * more than the cap. The newest are kept when there are too many.
 */
export function cleanPlanLevels(levels: PlanLevel[]): PlanLevel[] {
  const seen = new Set<string>();
  const out: PlanLevel[] = [];
  for (let i = levels.length - 1; i >= 0; i--) {
    const l = levels[i];
    if (!l || seen.has(l.id) || !(Number.isFinite(l.price) && l.price > 0)) continue;
    seen.add(l.id);
    const label = (l.label ?? "").trim().slice(0, MAX_PLAN_LABEL);
    out.push(label ? { id: l.id, price: l.price, kind: l.kind, label } : { id: l.id, price: l.price, kind: l.kind });
    if (out.length === MAX_PLAN_LEVELS) break;
  }
  return out.sort((a, b) => b.price - a.price);
}

/**
 * The level a pointer is on: the nearest one within `reach`, both measured
 * in the same unit (the chart passes pixels, having turned each price into
 * its height on the canvas). Null when none is that close.
 */
export function nearestPlanLevel<T>(levels: T[], at: number, where: (l: T) => number | null, reach: number): T | null {
  let best: T | null = null;
  let gap = Infinity;
  for (let i = 0; i < levels.length; i++) {
    const y = where(levels[i]);
    if (y == null || !Number.isFinite(y)) continue;
    const d = Math.abs(y - at);
    if (d <= reach && d < gap) {
      best = levels[i];
      gap = d;
    }
  }
  return best;
}

/**
 * What a new level most likely is, from where it was clicked: above the last
 * price it is somewhere to be long above, below it somewhere the idea is
 * wrong. One click to place, and the kind is a choice away on its line.
 */
export function guessPlanKind(price: number, last: number | null): PlanKind {
  if (last == null || !(last > 0)) return "watch";
  return price >= last ? "long-above" : "invalid";
}

/** A price rounded to what a chart of that size can show: five significant figures. */
export function roundPlanPrice(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return price;
  return Number(price.toPrecision(5));
}

/** The coin a ticker names: BTCUSDT, BTC-PERP and BTC are all BTC. */
export function planCoin(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  return s.replace(/[-_/]?(USDT|USDC|USD|PERP)$/, "") || s;
}

/**
 * The symbol the plan opens on when the day has none yet: what is open now,
 * else what the journal has traded most of late, else BTC.
 */
export function defaultPlanSymbol(trades: { symbol: string; status: string; entryTime?: string | null }[]): string {
  const open = trades.filter((t) => t.status === "open");
  if (open.length) return planCoin(open[0].symbol);
  const recent = trades
    .slice()
    .sort((a, b) => String(b.entryTime ?? "").localeCompare(String(a.entryTime ?? "")))
    .slice(0, 60);
  const count = new Map<string, number>();
  let best = "BTC";
  let most = 0;
  recent.forEach((t) => {
    const s = planCoin(t.symbol);
    if (!s) return;
    const n = (count.get(s) ?? 0) + 1;
    count.set(s, n);
    if (n > most) {
      most = n;
      best = s;
    }
  });
  return best;
}

/** The plan to open on: the one touched last. */
export function currentPlan(plans: DayPlan[]): DayPlan | null {
  if (!plans.length) return null;
  return plans.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
}
