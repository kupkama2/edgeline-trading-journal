import { entryRange, isInferred, ownOf, tradeLadders, tradeLead, tradeTime } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";
import { namedTf, reclaimSays, triggerOf } from "./propr";

// A display projection only. A complete record does not prove a direct quote or an execution.
export function tradeReading(t: CoachTrade) {
  const own = ownOf(t);
  const ladder = tradeLadders(t);
  const levels = ["entry", "stop", "target"] as const;
  const missing = levels.filter(k => k === "entry" ? !Number.isFinite(t.entry) && !entryRange(t) && !ladder.length
    : k === "target" ? tradeLead(t).target == null : !Number.isFinite(t.stop));
  const edits: string[] = levels.filter(k => Number.isFinite(own[k]));
  const inferred: string[] = levels.filter(k => !edits.includes(k) && !missing.includes(k) && isInferred(t, k));
  const flags = Array.isArray(t.inferred) ? t.inferred : [];
  const trigger = typeof t.trigger === "string" ? t.trigger.trim() : "";
  const rule = triggerOf(t);
  const conditional = !!(trigger || t.triggerImplied === true || Number.isFinite(t.triggerPrice) || t.condBad || flags.includes("trigger"));
  if (t.condBy === "you") edits.push("condition");
  else {
    if (flags.includes("trigger") || t.triggerImplied === true) inferred.push("condition");
    if (flags.includes("tf")) inferred.push("timeframe");
  }
  const check = rule && !t.condBad ? rule.close
    ? reclaimSays(rule.close, String(rule.price), rule.dir)
    : "price " + rule.dir + " " + rule.price : null;
  const fallback = rule?.close && t.condBy !== "you" && !namedTf(trigger + " " + (typeof t.tf === "string" ? t.tf : ""));
  const label = [
    conditional && !inferred.includes("condition") && "Conditional",
    inferred.length && "Inferred " + inferred.join(", "),
    edits.length && "Your " + edits.join(", "),
    missing.length && "Missing " + missing.join(", "),
  ].filter(Boolean).join(" · ") || "Levels complete";
  return { label, trigger, check, fallback, ladder, inferred, conditional };
}

export function recentResults(trades: CoachTrade[], id: string) {
  return trades.filter(t => t.source === id && ["win", "loss", "be"].includes(t.status))
    .sort((a,b) => (tradeTime(b) || 0) - (tradeTime(a) || 0));
}
