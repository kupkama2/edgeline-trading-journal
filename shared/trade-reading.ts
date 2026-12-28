import { entryRange, initialStop, isInferred, ownOf, tradeLadders, tradeLead } from "./call-sheet-trades";
import { fmtCallPrice, type CoachTrade } from "./call-sheet-view";
import { firstOf, voidOf } from "./pilot";
import { namedTf, reclaimSays, triggerOf } from "./propr";

/**
 * Where a trade's levels come from, for display only: worked out, the owner's, or missing. A complete record does not
 * prove a direct quote, so it says nothing. The condition counts while the call waits: once filled, it is history.
 */
export function tradeReading(t: CoachTrade) {
  const own = ownOf(t);
  const ladder = tradeLadders(t);
  const waiting = t.status === "planned";
  const levels = ["entry", "stop", "target"] as const;
  // The edges of a range and the steps of a ladder are the coach's own prices, however the middle was come by.
  const given = !!entryRange(t) || ladder.length > 0;
  const missing = levels.filter((k) => (k === "entry" ? !Number.isFinite(t.entry) && !given : k === "target" ? tradeLead(t).target == null : initialStop(t) == null));
  const edits: string[] = levels.filter((k) => Number.isFinite(own[k]));
  const inferred: string[] = levels.filter((k) => !edits.includes(k) && !missing.includes(k) && !(k === "entry" && given) && isInferred(t, k));
  const flags = Array.isArray(t.inferred) ? t.inferred : [];
  // His own condition that does not read holds the call: the coach's is not what it waits for.
  const unread = waiting && !!t.condBad;
  const asks = waiting && !unread;
  const trigger = asks && typeof t.trigger === "string" ? t.trigger.trim() : "";
  const rule = asks ? triggerOf(t) : null;
  const first = asks ? firstOf(t) : null;
  if (asks && t.condBy === "you") edits.push("condition");
  else if (asks) {
    if (flags.includes("trigger") || t.triggerImplied === true) inferred.push("condition");
    if (flags.includes("tf")) inferred.push("timeframe");
  }
  const P = (n: number) => fmtCallPrice(n, t.instrument);
  const end = first ? voidOf(t) : null;
  const check = [first && `first ${first.dir} ${P(first.price)}${end ? ` before ${P(end.price)}` : ""}`, rule && (rule.close ? reclaimSays(rule.close, P(rule.price), rule.dir) : `${rule.dir} ${P(rule.price)}`)].filter(Boolean).join(", then ");
  const label = [
    inferred.length && "Inferred " + inferred.join(", "),
    edits.length && "Your " + edits.join(", "),
    missing.length && "Missing " + missing.join(", "),
  ].filter(Boolean).join(" · ");
  return {
    label,
    ladder,
    trigger,
    check,
    /** Something is waited for before the entry counts. Words alone are not checked: such a call trades as a limit. */
    conditional: !!(rule || first || unread),
    unread,
    /** The coach named no timeframe: the rule uses the usual one. */
    fallback: !!rule?.close && t.condBy !== "you" && !namedTf(trigger + " " + (typeof t.tf === "string" ? t.tf : "")),
  };
}
