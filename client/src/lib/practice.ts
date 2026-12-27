import { gradeOf, GRADE_META, MIN_GRADED, type Axis } from "@shared/grades";
import type { Trade } from "@shared/schema";
import type { Candle } from "@/components/chart/bits";

type Setup = Pick<Trade, "direction" | "entryPrice" | "initialStop" | "initialTarget"> & Partial<Pick<Trade,"targetSource">>;
export function practicePlan(t: Setup) {
  const sign = t.direction === "short" ? -1 : 1;
  const entry = t.entryPrice, stop = t.initialStop, target = t.initialTarget;
  if (t.targetSource === "default" || !stop || !target || ![entry,stop,target].every(x => Number.isFinite(x) && x > 0)) return null;
  const risk = sign * (entry - stop);
  return risk > 0 && sign * (target - entry) > 0 ? {entry,stop,target,risk,sign} : null;
}

type Plan = NonNullable<ReturnType<typeof practicePlan>>;
export function practiceTouch(plan: Plan, bar: Candle) {
  const sl = plan.sign === 1 ? bar.l <= plan.stop : bar.h >= plan.stop;
  const tp = plan.sign === 1 ? bar.h >= plan.target : bar.l <= plan.target;
  if (sl && tp) return { label:"Both levels touched · order unknown", price:null };
  if (sl) return { label:"Stop touched", price:plan.stop };
  if (tp) return { label:"Target touched", price:plan.target };
  return null;
}

/** What the trade stands at on this bar, in R: at the level it touched, else at the close. */
export function practiceMark(plan: Plan, bar: Candle) {
  const touch = practiceTouch(plan, bar);
  const price = touch ? touch.price : bar.c;
  return { touch, score: price == null ? null : plan.sign * (price - plan.entry) / plan.risk };
}
/** `n` bars on, stopping at the first that touches a level, or at the last there is. */
export function practiceStep(plan: Plan, bars: Candle[], from: number, n: number) {
  let i = from;
  while (n-- > 0 && i < bars.length - 1) if (practiceTouch(plan, bars[++i])) break;
  return i;
}

// Start after the entry candle. Its extremes may predate the fill.
export function practiceStart(bars:Candle[], at:number, plan:Plan) {
  const next = bars.findIndex(b => b.t > at);
  if (next < 1 || at < bars[0].t) return -1;
  const bar = bars[next-1];
  if (bar.l > plan.entry || bar.h < plan.entry || practiceTouch(plan,bar)) return -1;
  return next-1;
}

const prompts:Record<string,string> = {
  "entry.early":"Write down the trigger before entering. Check whether it actually occurred.",
  "entry.late":"Compare the planned trigger with the fill. Record why you waited.",
  "stop.tight":"Mark invalidation before entry. Review where the stop sat relative to it.",
  "stop.wide":"Compare the original stop with the level that invalidated the setup.",
  "exit.early":"Before exiting, name what changed. Compare that reason with the original plan.",
  "exit.late":"Record the first exit signal and the reason you stayed in.",
};
export function weeklyFocus(trades:Trade[]) {
  const rows = trades.filter(t => t.status === "closed" && !t.paper);
  const candidates = (["entry","stop","exit"] as Axis[]).flatMap(axis => {
    const grades = rows.map(t => gradeOf(t,axis)).filter(Boolean);
    if (grades.length < MIN_GRADED) return [];
    return GRADE_META[axis].filter(meta => meta.tone === "miss").map(meta => ({
      axis, label:meta.label, count:grades.filter(g => g === meta.grade).length,
      graded:grades.length, prompt:prompts[axis+"."+meta.grade],
    }));
  });
  return candidates.filter(c => c.count >= 3).sort((a,b) => b.count-a.count || b.count/b.graded-a.count/a.graded)[0] ?? null;
}
