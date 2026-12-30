import { parseTerminalRef } from "@shared/terminal";
import { parseEntryContext } from "@shared/entry-context";
import { closedTrades, computeMetrics } from "@shared/metrics";
import { parseReplay, replayable } from "@shared/placement";
import { bySetup } from "@shared/breakdowns";
import { managementEdge } from "@shared/management";
import type { Factor } from "@shared/stats-answer";
import type { TradeWithTags } from "@shared/schema";

/** Measure the original ticket against the logged entry, never against a later stop.
 * A moved entry is intentional repricing, so distinguish it from the fill difference. */
export function executionRead(t: TradeWithTags) {
  const ref = parseTerminalRef(t.terminal);
  const plan = ref?.idea;
  // Of a trade the tracker follows, the plan was written from the fill: what was ordered is not known.
  if (!ref || ref.tracked || !plan || !ref.entryOrderId || ref.env !== "live" || t.paper || t.scalp || t.pairId ||
      !["open","closed"].includes(t.status) || !Number.isFinite(t.entryPrice) || t.entryPrice <= 0 ||
      !Number.isFinite(plan.entry) || plan.entry <= 0 || !plan.stop || !Number.isFinite(plan.stop) ||
      !["long","short"].includes(t.direction) || ref.positionSide !== t.direction.toUpperCase()) return null;
  const sign = t.direction === "long" ? 1 : -1;
  const unit = sign * (plan.entry - plan.stop);
  if (!(unit > 0) || plan.stop <= 0) return null;
  // A netted or added position cannot establish the opening order's fill in isolation.
  if (ref.addOrderIds?.length || t.fills?.some(f => f.kind === "add")) return null;
  const moves = Array.isArray(ref.moves) ? ref.moves : [];
  const changed = moves.filter(m => m.kind === "entry");
  const limit = changed.length ? changed.at(-1)?.to : plan.entry;
  if (!limit || !Number.isFinite(limit) || limit<=0) return null;
  const fill = sign * (t.entryPrice - limit);
  return {
    entry: plan.entry, limit, logged:t.entryPrice,
    fillBps:10000*fill/limit, fillR:fill/unit, repricedR:sign*(limit-plan.entry)/unit,
    stops:moves.filter(m=>m.kind==="stop").length,
    targets:moves.filter(m=>m.kind==="target").length,
  };
}

/** Keep historical fallback targets out of both sides of the comparison. */
export function pairedResult(t: TradeWithTags) {
  if (!replayable(t) || t.pairId || t.scalp || t.targetSource === "default" || !t.initialTarget || !t.initialStop) return null;
  const dir = t.direction === "long" ? 1 : -1;
  const risk = (t.entryPrice-t.initialStop)*dir;
  const reward = (t.initialTarget-t.entryPrice)*dir/risk;
  if (!(risk>0 && reward>0 && reward<30)) return null;
  const f=parseReplay(t.replay);
  if (!f || (f.how!=="target" && f.how!=="stop") || !Number.isFinite(f.T) ||
      Math.abs(f.T-reward)>.00051 || f.held!==(f.how==="target" ? f.T : -1)) return null;
  const {grossPnL,riskDollars}=computeMetrics(t);
  if (grossPnL == null || !Number.isFinite(grossPnL) || !(riskDollars>0)) return null;
  return {trade:t,f,actual:grossPnL/riskDollars,short:dir<0};
}

export function evidenceLabels(t:TradeWithTags):string[] {
  const c=parseEntryContext(t.entryContext);
  if (!c || c.side!==t.direction) return [];
  const s=c.setup;
  const labels:string[]=[];
  if (s?.ratio) {
    labels.push(s.ratio + " retracement");
    if (s.touch) labels.push(s.ratio + (s.touch==="untested" ? " · first test pending" : " · already tested"));
  } else if (!s?.avwap && !s?.profile && c.on?.kind==="fib") {
    // Nothing but the drawn level itself: its visibility and touch history are not recorded.
    labels.push("Recorded Fib · " + c.on.name);
  }
  if (s?.avwap) labels.push("Anchored VWAP");
  if (s?.profile) labels.push("Fixed range profile");
  if (s?.higherTf) labels.push("Higher timeframe · "+s.higherTf);
  if (s?.ratio && (s.avwap || s.profile)) labels.push(s.ratio+" + VWAP or profile");
  return labels;
}

export function evidenceGroups(trades:TradeWithTags[]) {
  const groups = new Map<string,TradeWithTags[]>();
  for (const t of closedTrades(trades)) {
    const labels=evidenceLabels(t);
    for (const label of labels.length ? labels : ["No setup evidence"]) {
      const group=groups.get(label) ?? [];
      group.push(t);
      groups.set(label,group);
    }
  }
  return [...groups].sort(([a],[b])=> Number(a==="No setup evidence")-Number(b==="No setup evidence") || a.localeCompare(b));
}

export function factorTrades(trades:TradeWithTags[], factor:Factor) {
  const measured=closedTrades(trades).filter(t=>computeMetrics(t).actualR!=null);
  const key=factor.id.slice(factor.kind.length+1);
  if (factor.kind==="management") {
    const mgmt=managementEdge(measured);
    const ids=new Set([...mgmt.edges,...mgmt.leaks].find(b=>b.id===key)?.tradeIds);
    return measured.filter(t=>ids.has(t.id));
  }
  return measured.filter(t=>{
    switch (factor.kind) {
      case "setup":return bySetup([t]).some(s=>s.key===key);
      case "symbol":return t.symbol===key;
      case "entry":return t.entryType===key;
      case "hour":return new Date(t.entryTime).getHours()===Number(key);
      case "habit":return key==="tilt" ? t.tilt===true : t.mistakeTagIds.includes(Number(key));
    }
  });
}
