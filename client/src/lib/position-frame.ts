import { distance } from "./price-range";

type Plan = { entry: number; range?: {lo:number;hi:number}|null; stop?: number | null; target?: number | null };

/** Measure to the first edge reached from the current quote, not the midpoint. */
export function entryPointer(plan:Plan, mark:number, project:(p:number)=>number|null, height:number) {
  const low = plan.range?.lo ?? plan.entry, high = plan.range?.hi ?? plan.entry;
  const top = project(high), bottom = project(low);
  if (top == null || bottom == null || !(bottom < 0 || top > height)) return null;
  const nearest = Math.min(high,Math.max(low,mark));
  const pct = distance(nearest,mark);
  const gap = pct ? " · "+pct : "";
  return (bottom < 0 ? "↑ " : "↓ ") + (plan.range ? "Entry zone" : "Entry") + gap;
}

export function openingInterval(fromMs: number | null, plan: Plan, now = Date.now()) {
  const hours = fromMs == null ? 0 : (now - fromMs) / 3600000;
  // Aim for at most 48 bars since the fill. A waiting order has no fill age.
  if (hours > 192) return "1d";
  if (hours > 48) return "4h";
  const distance = plan.stop != null && plan.stop > 0 && plan.entry > 0
    ? Math.abs(plan.entry - plan.stop) / plan.entry : 0;
  if (hours > 12 || distance >= 0.03) return "1h";
  if (hours <= 4 && distance > 0 && distance <= 0.005) return "5m";
  return "15m";
}

export function distantTarget(plan: Plan) {
  if (plan.stop == null || plan.target == null) return false;
  const risk = Math.abs(plan.entry - plan.stop);
  return Math.abs(plan.target - plan.entry) > 2 * risk;
}

// Keep the visible candles and entry. Leave extra room beyond the stop, including
// a trailing stop that has moved through entry. The chart adds its normal margins.
export function positionScale(lo: number, hi: number, plan: Plan, full: boolean) {
  let minValue = Math.min(lo, plan.entry);
  let maxValue = Math.max(hi, plan.entry);
  if (plan.stop != null) {
    const risk = Math.abs(plan.entry - plan.stop);
    const pad = Math.max(risk * 0.15, (hi - lo) * 0.06);
    minValue = Math.min(minValue, Math.max(plan.stop * 0.01, plan.stop - pad));
    maxValue = Math.max(maxValue, plan.stop + pad);
  }
  if (plan.target != null && (full || !distantTarget(plan))) {
    minValue = Math.min(minValue, plan.target);
    maxValue = Math.max(maxValue, plan.target);
  }
  return { minValue, maxValue };
}

export function openingRange(bars: readonly {t:number; h:number; l:number}[], width: number, plan: Plan, fromMs: number | null, ahead: number) {
  const n = bars.length;
  const count = Math.max(22, Math.min(64, Math.round(width / 14) - ahead));
  const fill = fromMs == null ? -1 : bars.findIndex(b => b.t >= fromMs);
  // Preserve a few bars before a recent fill. Very old entries retain their price line.
  const context = fill < 0 ? 0 : Math.min(count + 12, n - fill + 8);
  const minimum = Math.max(Math.min(count, 24), context);
  let start = Math.max(0, n - Math.max(count, context));
  const risk = plan.stop == null ? 0 : Math.abs(plan.entry - plan.stop);
  if (risk > 0) {
    let high = plan.entry, low = plan.entry;
    for (let i = n - 1; i >= start; i--) {
      high = Math.max(high, bars[i].h);
      low = Math.min(low, bars[i].l);
      if (n - i > minimum && high - low > 3 * risk) {
        start = i + 1;
        break;
      }
    }
  }
  return { from: start, to: n + ahead };
}

export type PositionFrame = "price" | "risk" | "full";
export function openingFrame(bars: readonly {h:number;l:number}[], plan:Plan): PositionFrame {
  const recent = bars.slice(-36);
  const lo = Math.min(...recent.map(b=>b.l)), hi = Math.max(...recent.map(b=>b.h));
  const span = positionScale(lo,hi,{...plan,target:null},false);
  return hi > lo && span.maxValue-span.minValue > 3*(hi-lo) ? "price" : "risk";
}

export function framedScale(lo:number, hi:number, plan:Plan, mode:PositionFrame, levels:readonly {price:number;label:string}[]) {
  if (mode === "price") return { minValue:lo, maxValue:hi };
  const range = positionScale(lo, hi, mode === "full" ? plan : {...plan,target:null}, mode === "full");
  if (plan.range) {
    range.minValue = Math.min(range.minValue,plan.range.lo);
    range.maxValue = Math.max(range.maxValue,plan.range.hi);
  }
  for (const l of levels) {
    if (mode !== "full" && !/^entry\b/i.test(l.label)) continue;
    range.minValue = Math.min(range.minValue,l.price);
    range.maxValue = Math.max(range.maxValue,l.price);
  }
  return range;
}

type FramedLevel = { price: number; label: string; guest?: boolean; changed?: boolean };
/** The lines a framed trade answers for: beside a chart's own orders, the trade's alone. */
export const framedLevels = <L extends FramedLevel>(levels: readonly L[], guest?: boolean) => (guest ? levels.filter((l) => l.guest) : levels);

/**
 * A trade framed beside a chart's own orders: the chart's own come into view as they do without it, those near the
 * candles, and one with a change waiting wherever it is.
 */
export function guestScale(lo: number, hi: number, plan: Plan, mode: PositionFrame, levels: readonly FramedLevel[]) {
  const range = framedScale(lo, hi, plan, mode, framedLevels(levels, true));
  const reach = Math.max(hi - lo, Math.abs(hi) * 0.002);
  for (const l of levels) {
    if (l.guest || !(l.changed || (l.price >= lo - reach && l.price <= hi + reach))) continue;
    range.minValue = Math.min(range.minValue, l.price);
    range.maxValue = Math.max(range.maxValue, l.price);
  }
  return range;
}
