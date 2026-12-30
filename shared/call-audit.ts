import type { CoachTrade } from "./call-sheet-view";
import type { ParsedPost, StoredPost } from "./call-sheet-intake";
import { pilotPlan, pilotTakes, type PilotDoc } from "./pilot";
import type { ProprLive } from "./propr-live";
import { saidSec, tooOld } from "./propr";
import { fmtR } from "./metrics";

export type Revision = { seenAt?: string; at: string; text: string; images: number };
export type SourcePost = Pick<StoredPost, "author" | "coach" | "attribution" | "channelName" | "postedAt" | "text" | "url" | "model" | "parsedAt" | "result" | "source" | "editedAt"> & {
  origin?: "Original" | "Follow-up";
  reworded?: string;
  archived?: boolean;
  receivedAt?: string;
  queuedAt?: string;
  finishedAt?: string;
  edits: Revision[];
  images: number;
  reading?: Pick<ParsedPost, "headline" | "items" | "trades">;
};
/** How a call stands in Pilot or Propr, in one word (LINK_WORD). No record of it: "none". */
export type LinkState = "waiting" | "order" | "open" | "closed" | "unfilled" | "skipped" | "sent" | "off" | "none";
export type Outcome = {
  state: LinkState;
  /** Recorded execution, in the instrument's chart coordinates only. */
  box?: { from: number; to?: number; entry: number; stop: number | null; target: number | null; ahead: boolean; riskUnit?: number; exit?: number };
  status: string;
  detail: string;
  at?: number;
  decisionAt?: number;
  /** Confirmed entry in the venue's prices, independent of the chart conversion. */
  execution?: { order:number; fill:number; costBps:number };
  recorded?: number;
  filled?: number;
  closed?: number;
  resultR?: number;
  pnl?: number;
  stop?: number;
  target?: number | null;
};
export type CallAudit = {
  callPostId?: string;
  posts: SourcePost[];
  records: Array<{
    tradeId?: string;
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

export function paperBox(p: PilotDoc["positions"][number]): Outcome["box"] {
  if (p.state !== "waiting" && !p.filledAt) return;
  const entry = p.filledAt ? p.entry : p.want ?? p.entry;
  return { from:(p.filledAt ?? p.seenAt)*1000, to:p.closedAt && p.closedAt*1000,
    entry, riskUnit:p.stop0 > 0 ? Math.abs(entry - p.stop0) : undefined, stop:p.stop, target:p.target,
    ahead:!p.filledAt, exit:p.exit };
}

export function pilotOutcome(id: string, t: CoachTrade | undefined, doc: PilotDoc | null, enabled: boolean, now: number): Outcome {
  const p = doc?.positions?.find(p => p.id === id);
  if (p) {
    const via = p.strategy ?? (p.via === "trigger" ? "condition" : p.via === "stop" ? "breakout" : p.via);
    const reason = p.strategy ? "Level strategy" : p.tier === 2 ? "Inferred levels" : "Coach levels";
    return {
      // Switched off, a trade that waits is waited for by nobody.
      state: p.state === "done" ? p.filledAt ? "closed" : "unfilled" : p.state === "waiting" && !enabled ? "off" : p.state,
      box:paperBox(p),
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
    if (!pilotPlan(t)) detail = "Current plan needs a side, entry and valid initial stop";
    else if (!pilotTakes(t, doc.from, now)) detail = t.status === "planned" ? "Plan has now expired" : t.status === "open" ? "Missing post time or predates Pilot" : "Call is no longer active";
    else detail = "Eligible now. No position recorded yet";
  }
  return { state: "none", status: "No record", detail };
}

/** What is read of the record of an account that Edgeline sends to: Propr's, or one kept in the same words. */
export type LiveRecord = Pick<ProprLive, "on" | "halted" | "trades" | "decisions" | "waiting">;
export function proprOutcome(id: string, t: CoachTrade | undefined, doc: LiveRecord | null, enabled: boolean, now: number): Outcome {
  const trade = doc?.trades?.find(x => x.id === id);
  const d = doc?.decisions?.find(x => x.id === id);
  const w = doc?.waiting?.find(x => x.id === id);
  const gap = trade?.gap ?? 0;
  const target = trade?.mine?.target ?? (trade?.noTarget ? null : trade?.ticket.target);
  if (trade) return {
    state: trade.state === "done" ? trade.filledAt ? "closed" : "unfilled" : trade.state === "open" ? "open" : "order",
    box: (trade.state === "done" && !trade.filledAt) || (trade.state !== "resting" && trade.fill == null) ? undefined : {
      from:trade.filledAt ?? trade.at, to:trade.closedAt,
      entry:(trade.fill ?? trade.ticket.entry) + gap, stop:(trade.mine?.stop ?? trade.stop) + gap,
      riskUnit:trade.ticket.stop > 0 ? Math.abs((trade.fill ?? trade.ticket.entry) - trade.ticket.stop) : undefined,
      target:target == null ? null : target + gap, ahead:trade.state === "resting",
    },
    status: trade.state === "done" ? trade.filledAt ? "Closed" : "Unfilled" : trade.state === "open" ? "Filled" : "Order out",
    detail: [trade.ticket.market ? "Market" : "Limit", trade.how, trade.mine?.stop != null && "Your stop", trade.mine?.target != null && "Your target", trade.soft && "Candle-close rule"].filter(Boolean).join(" · "),
    decisionAt:d?.ticket && Date.parse(d.at)===trade.at ? trade.at : undefined,
    // A market order is priced past the market so that it fills: its price says nothing about the entry.
    execution:!trade.ticket.market && trade.filledAt && trade.fill && trade.fill>0 && trade.ticket.entry>0 && !trade.shared && !trade.ticket.rungs?.length
      ? {order:trade.ticket.entry,fill:trade.fill,costBps:(trade.ticket.side==="long"?1:-1)*10_000*(trade.fill-trade.ticket.entry)/trade.ticket.entry}
      : undefined,
    recorded:trade.at, filled:trade.filledAt, closed:trade.closedAt,
    pnl:trade.state === "done" && trade.filledAt ? trade.pnl : undefined,
    at: trade.closedAt ?? trade.filledAt ?? trade.at,
    stop: trade.mine?.stop ?? trade.stop, target: trade.mine?.target ?? (trade.noTarget ? null : trade.ticket.target),
  };
  if (d) return { decisionAt:Date.parse(d.at), state: d.ticket ? "sent" : "skipped", status: d.ticket ? "Approved" : "Skipped", detail: d.why || (d.ticket ? "Ticket recorded. No fill record" : "No reason saved"), at: Date.parse(d.at) };
  // Switched off, nothing is waited for: the list is as it was when it stopped.
  const works = enabled && !!doc?.on;
  if (w) return { state: works ? "waiting" : "off", status: works ? "Waiting" : "Last waiting", detail: w.cond || (w.off != null ? (w.off * 100).toFixed(1) + "% from entry" : "Awaiting entry conditions") };
  const posted = t && saidSec(t);
  const detail = !doc ? "No live record available" : !enabled || !doc.on ? doc.halted || "Automation is currently off"
    : t?.wallet ? "Wallet calls are excluded" : t && posted == null ? "Missing post time"
    : posted != null && tooOld(t!, posted * 1000, now) ? "Outside the current entry window" : "No saved decision or waiting reason";
  return { state: "none", status: "No record", detail };
}

/** A call's place in one of the two records, for its row: the state, and what is waited for or how it ended. */
export type CallLink = { state: LinkState; why?: string; /** Of a paper trade: its condition or its first step has yet to be met. */ cond?: true };
/** By the call's id. A record that is not kept at all is null: nothing can be said of any call then. */
export type CallLinks = { pilot: Record<string, CallLink> | null; propr: Record<string, CallLink> | null };

export function callLinks(pilot: PilotDoc | null, live: LiveRecord | null, on: { pilot: boolean; propr: boolean }, now: number): CallLinks {
  const all = <T extends { id: string }>(lists: (T[] | undefined)[], one: (id: string) => CallLink) => {
    const out: Record<string, CallLink> = {};
    for (const { id } of lists.flatMap((l) => l ?? [])) out[id] ??= one(id);
    return out;
  };
  const link = (o: Outcome, why: string | undefined): CallLink => ({ state: o.state, ...(why ? { why } : {}) });
  return {
    pilot: pilot && all([pilot.positions], (id) => {
      const p = pilot.positions.find((x) => x.id === id)!;
      const pending = p.state === "waiting" && (p.firstAs ? p.first == null || p.via === "trigger" : !p.via || p.via === "trigger");
      return { ...link(pilotOutcome(id, undefined, pilot, on.pilot, now), p.how && p.filledAt && p.r != null ? `${p.how} · ${fmtR(p.r)}` : p.how), ...(pending ? { cond: true as const } : {}) };
    }),
    propr: live && all<{ id: string }>([live.trades, live.waiting, live.decisions], (id) => {
      const o = proprOutcome(id, undefined, live, on.propr, now);
      return link(o, o.state === "closed" || o.state === "unfilled" ? live.trades.find((x) => x.id === id)?.how : ["waiting", "skipped"].includes(o.state) ? o.detail : undefined);
    }),
  };
}
