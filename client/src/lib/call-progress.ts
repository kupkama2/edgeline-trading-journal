import { withOwn, rAt, tradeLadders, isInferred, ownOf, partialsOf, tradeEvents } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";

/** Multi-leg sizing and changes to base quantity have no reliable
 * denominator in the coach feed. Never use the reader's partials here. */
function uncertainSize(t: CoachTrade) {
  return tradeLadders(t).length > 1 || !!t.adds ||
    tradeEvents(t).some(e => /\b(add(ed|ing)?|scaled? in|reloaded)\b/i.test(e.text ?? ""));
}

export function coachReturn(t: CoachTrade, mark: number | null) {
  const plan = coachSetup(t);
  const move = mark != null && Number.isFinite(mark) && mark > 0 && plan.status === "open" ? rAt(plan, mark) : null;
  const takes = tradeEvents(t).filter(e => e.kind === "tp");
  if (move == null || !takes.length || uncertainSize(t) || isInferred(plan,"entry") || isInferred(plan,"stop"))
    return { move, estimate: null };
  let taken = 0, banked = 0;
  for (const e of takes) {
    if (!e.pct || e.pct <= 0 || !e.price || e.price <= 0 || (taken += e.pct) >= 100) return { move, estimate: null };
    const at = rAt(plan,e.price);
    if (at == null) return { move, estimate: null };
    banked += at * e.pct / 100;
  }
  const floating = move * (100 - taken) / 100;
  return { move, estimate: { banked, floating, total:banked + floating } };
}

export function cleanCommentary(value: string) {
  return value.replace(/\(?\btrades\/[\w./-]+\)?/g, "").replace(/â†’/g, "→").trim();
}

// The sheet can override a fill, condition or initial stop as well as today's
// prices. Keep the unedited record off the serializable trade and write path.
const sources = new WeakMap<CoachTrade, CoachTrade>();
export function withSheetEdits(raw: CoachTrade) {
  const edited = withOwn(raw);
  if (edited !== raw) sources.set(edited, raw);
  return edited;
}

/** Read the coach's saved levels before local corrections. */
export function coachSetup(t: CoachTrade): CoachTrade {
  const raw = sources.get(t);
  if (raw) return { ...raw, own: undefined };
  const level = (key: string, fallback?: number | null) => (key in t ? (typeof t[key] === "number" ? t[key] : null) : fallback);
  return { ...t, entry: level("coachEntry", t.entry), stop: level("coachStop", t.stop), target: level("coachTarget", t.target), own: undefined };
}

/** V5's lists show the coach's own setup. A call the owner filled, keeps running or gave its entry is the owner's: the coach's record can't be measured. */
export function listedSetup(t: CoachTrade): CoachTrade {
  const coach = coachSetup(t);
  return t.filledBy === "you" || t.keptOpen || coach.entry == null ? t : coach;
}

type Touches = { stopHit?: number | null; tgtHit?: number | null };
export function callProgress(t: CoachTrade, touches?: Touches | null) {
  const levels = coachSetup(t);
  const events = tradeEvents(t);
  const takes = events.filter((e) => e.kind === "tp");
  const taken = takes.reduce((sum, e) => sum + (e.pct ?? 0), 0);
  const known = !uncertainSize(t) && takes.every((e) => e.pct != null && e.pct > 0) && taken <= 100;
  const open = t.status === "open";
  const be = levels.stop != null && levels.entry != null && Math.abs(levels.stop - levels.entry) <= Math.abs(levels.entry) * 1e-6;
  const state = [
    open && takes.length && (known ? Number((100 - taken).toFixed(2)) + "% remaining" : "Profit taken · size unknown"),
    open && (be ? "Stop at BE" : levels.stop == null ? "Stop unknown" : events.some((e) => e.kind === "stop") && "Stop moved"),
    touches?.tgtHit && "Target touched",
    touches?.stopHit && "Stop touched",
  ]
    .filter(Boolean)
    .join(" · ");
  const timeline: { time: number; what: string; price?: number | null; source: string; text?: string }[] = [];
  const add = (time: number, what: string, source: string, price?: number | null, text?: string) => {
    if (Number.isFinite(time)) timeline.push({ time, what, source, price, text });
  };
  if (t.openedAt)
    add(
      Date.parse(t.openedAt),
      t.status === "planned" ? "Planned" : "Entry",
      t.filledBy === "you" ? "You" : isInferred(levels, "entry") ? "Inferred" : "Call",
      t.filledBy === "you" ? t.entry : levels.entry,
    );
  for (const e of events)
    add(
      Date.parse(e.at),
      e.kind === "tp" ? "Took profit" + (e.pct != null ? " " + e.pct + "%" : "") : e.kind === "stop" ? "Stop moved" : e.kind === "close" ? "Closed" : "Update",
      e.kind === "tp" && e.price != null ? "Coach · price unverified" : "Coach",
      e.price,
      e.text,
    );
  if (typeof t.stopMovedAt === "string" && !events.some((e) => e.kind === "stop")) add(Date.parse(t.stopMovedAt), "Stop moved", "Sheet", levels.stop);
  for (const e of partialsOf(t)) add(Date.parse(e.at), "Took profit " + e.pct + "%", "You", e.price, e.label);
  for (const e of ownOf(t).stops ?? []) if (e.by === "you") add(Date.parse(e.at), "Stop moved", "You", e.price);
  if (t.closedAt && !open && !events.some((e) => e.kind === "close"))
    add(Date.parse(t.closedAt), "Closed", t.closedBy ? "You" : "Sheet", typeof t.exit === "number" ? t.exit : null);
  if (touches?.tgtHit) add(touches.tgtHit * 1000, "Target touched", "Candle", levels.target);
  if (touches?.stopHit) add(touches.stopHit * 1000, "Stop touched", "Candle");
  return { state, timeline: timeline.sort((a, b) => a.time - b.time) };
}
