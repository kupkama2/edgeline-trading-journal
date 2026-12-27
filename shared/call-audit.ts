import { delayedSignal, LATE_SIGNAL } from "./intake-delay";
import type { CoachTrade } from "./call-sheet-view";
import type { ParsedPost, StoredPost } from "./call-sheet-intake";
import { pilotPlan, pilotTakes, type PilotDoc } from "./pilot";
import type { ProprLive } from "./propr-live";
import { PROPR_LIMITS, saidSec } from "./propr";

export type Revision = { at: string; text: string; images: number };
export type SourcePost = Pick<StoredPost, "author" | "coach" | "attribution" | "channelName" | "postedAt" | "text" | "url" | "model" | "parsedAt" | "result" | "source" | "editedAt"> & {
  receivedAt?: string;
  queuedAt?: string;
  finishedAt?: string;
  edits: Revision[];
  images: number;
  reading?: Pick<ParsedPost, "headline" | "items" | "trades">;
};
export type Outcome = {
  status: string;
  detail: string;
  at?: number;
  recorded?: number;
  filled?: number;
  closed?: number;
  resultR?: number;
  pnl?: number;
  stop?: number;
  target?: number | null;
};
export type CallAudit = {
  posts: SourcePost[];
  records: Array<{
    label: string;
    entry?: number | null;
    stop?: number | null;
    target?: number | null;
    note?: string;
    inferred?: string[];
    pilot: Outcome;
    propr: Outcome;
  }>;
};

export function pilotOutcome(id: string, t: CoachTrade | undefined, doc: PilotDoc | null, enabled: boolean, now: number): Outcome {
  const p = doc?.positions?.find(p => p.id === id);
  if (p) {
    const via = p.strategy ?? (p.via === "trigger" ? "condition" : p.via === "stop" ? "breakout" : p.via);
    const reason = p.strategy ? "Level strategy" : p.tier === 2 ? "Inferred levels" : "Coach levels";
    return {
      status: p.state === "done" ? p.filledAt ? "Closed" : "Unfilled" : p.state === "open" ? "Filled" : "Waiting",
      detail: [reason, via, p.how].filter(Boolean).join(" · "),
      recorded:p.seenAt && p.seenAt*1000, filled:p.filledAt && p.filledAt*1000, closed:p.closedAt && p.closedAt*1000,
      resultR:p.state === "done" && p.filledAt ? p.r : undefined,
      at: (p.closedAt ?? p.filledAt ?? p.seenAt) * 1000, stop: p.stop, target: p.target,
    };
  }
  // Pilot persists positions, not historical rejection reasons.
  let detail = "No position recorded";
  if (!enabled) detail = "Pilot is currently off";
  else if (!doc) detail = "No Pilot record available";
  else if (t) {
    if (delayedSignal(t)) detail = LATE_SIGNAL;
    else if (!pilotPlan(t)) detail = "Current plan needs a side, entry and valid initial stop";
    else if (!pilotTakes(t, doc.from, now)) detail = t.status === "planned" ? "Plan has now expired" : t.status === "open" ? "Missing post time or predates Pilot" : "Call is no longer active";
    else detail = "Eligible now. No position recorded yet";
  }
  return { status: "No record", detail };
}

export function proprOutcome(id: string, t: CoachTrade | undefined, doc: ProprLive | null, enabled: boolean, now: number): Outcome {
  const trade = doc?.trades?.find(x => x.id === id);
  const d = doc?.decisions?.find(x => x.id === id);
  const w = doc?.waiting?.find(x => x.id === id);
  if (trade) return {
    status: trade.state === "done" ? trade.filledAt ? "Closed" : "Unfilled" : trade.state === "open" ? "Filled" : "Order recorded",
    detail: [trade.ticket.market ? "Market" : "Limit", trade.how, trade.mine?.stop != null && "Your stop", trade.mine?.target != null && "Your target", trade.soft && "Candle-close rule"].filter(Boolean).join(" · "),
    recorded:trade.at, filled:trade.filledAt, closed:trade.closedAt,
    pnl:trade.state === "done" && trade.filledAt ? trade.pnl : undefined,
    at: trade.closedAt ?? trade.filledAt ?? trade.at,
    stop: trade.mine?.stop ?? trade.stop, target: trade.mine?.target ?? (trade.noTarget ? null : trade.ticket.target),
  };
  if (d) return { status: d.ticket ? "Approved" : "Skipped", detail: d.why || (d.ticket ? "Ticket recorded. No fill record" : "No reason saved"), at: Date.parse(d.at) };
  if (w) return { status: "Last waiting", detail: w.cond || (w.off != null ? (w.off * 100).toFixed(1) + "% from entry" : "Awaiting entry conditions") };
  const posted = t && saidSec(t);
  const detail = !doc ? "No live record available" : !enabled || !doc.on ? doc.halted || "Automation is currently off"
    : t && delayedSignal(t) ? LATE_SIGNAL : t?.wallet ? "Wallet calls are excluded" : t && posted == null ? "Missing post time"
    : posted != null && now - posted * 1000 >= PROPR_LIMITS.staleWaitMs ? "Outside the current entry window" : "No saved decision or waiting reason";
  return { status: "No record", detail };
}
