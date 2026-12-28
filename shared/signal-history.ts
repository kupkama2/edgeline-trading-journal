import type { CallAudit, Outcome, SourcePost } from "./call-audit";
import type { CandleDoc } from "./call-sheet";

type AuditRecord = CallAudit["records"][number];
const stamp = (s?:string) => Date.parse(s ?? "");
const valid = (t?:number):t is number => t!=null && Number.isFinite(t) && t>0 && t<=8.64e15;
const span = (a?:number,b?:number) => valid(a) && valid(b) && b>=a ? b-a : null;

export function elapsed(ms:number|null) {
  if (ms==null) return "—";
  if (ms>=3600000) return Math.floor(ms/3600000)+"h "+Math.floor(ms/60000%60)+"m";
  return ms<60000 ? (ms/1000).toFixed(1)+"s" : Math.floor(ms/60000)+"m "+Math.floor(ms/1000%60)+"s";
}

/** Never subtract an unrelated post or present the time spent waiting on price as parsing. */
export function latency(post:SourcePost|undefined, outcome:Outcome) {
  const postAt=stamp(post?.postedAt);
  const received=stamp(post?.receivedAt);
  const ready=stamp(post?.queuedAt ?? post?.receivedAt);
  const finished=stamp(post?.finishedAt);
  const eligible=post && !post.archived && post.source!=="youtube";
  return [
    ["Post → receipt",eligible ? span(postAt,received) : null],
    ...(eligible && post.queuedAt ? [["Receipt → requeue",span(received,ready)] as const] : []),
    ["Queue + parse",eligible ? span(ready,finished) : null],
    ["Parsed → decision",eligible && span(ready,finished)!=null ? span(finished,outcome.decisionAt) : null],
    ["Decision → order record",span(outcome.decisionAt,outcome.recorded)],
    ["Order record → fill",span(outcome.recorded,outcome.filled)],
  ] as const;
}

export type SnapshotLevels = { entry?:number; stop?:number; target?:number };
export type HistoryStep = { at:number; label:string; text?:string; levels?:SnapshotLevels };

/** No current trade note, live stop, final status, or final average fill is projected back in time. */
export function signalHistory(posts:SourcePost[], record:AuditRecord, instrument:string, single:boolean) {
  const steps:HistoryStep[]=[];
  const add=(at:number|undefined,label:string,text?:string,levels?:SnapshotLevels)=>{
    if (valid(at)) steps.push({at,label,text,levels});
  };
  for (const p of posts) {
    const source=p.origin==="Original" ? "Original" : "Follow-up";
    const posted=stamp(p.postedAt);
    const received=stamp(p.receivedAt);
    const queued=stamp(p.queuedAt ?? p.receivedAt);
    // A richer copy may replace the stored text. Its first receipt predates the words we have.
    const available=Math.max(posted,received,queued,stamp(p.reworded ?? p.editedAt ?? p.postedAt));
    add(posted,source+" posted");
    if (received>=posted && received<available) add(received,"First receipt");
    add(available,p.archived ? "Archived copy" : source+" received",p.text || "No text retained");
    for (const edit of p.edits ?? []) {
      const seen=stamp(edit.seenAt);
      if (seen>=stamp(edit.at) && seen>=posted && !(p.text===edit.text && seen===available)) {
        add(seen,"Edit observed",edit.text);
      }
    }
    const finish=stamp(p.finishedAt);
    if (!p.reading || !(finish>=available)) continue;
    const matches=p.reading.trades.filter(t=>t.instrument.toUpperCase()===instrument.toUpperCase());
    const trade=single && matches.length===1 ? matches[0] : undefined;
    // A range is not a single entry. A message with several setups cannot move this one's lines.
    const levels=trade ? {
      entry:trade.entryHigh==null ? trade.entry : undefined,stop:trade.stop,target:trade.target,
    } : undefined;
    add(finish,source+" parsed",trade?.note || p.reading.headline,levels);
  }
  for (const [name,o] of [["Pilot · paper",record.pilot],["Propr",record.propr]] as const) {
    add(o.decisionAt,name+(o.state==="skipped" ? " skipped" : " decision"),o.state==="skipped" ? o.detail : undefined);
    add(o.recorded,name+(name==="Propr" ? " order recorded" : " recorded"));
    add(o.filled,name+" filled");
    add(o.closed,name+" ended");
  }
  return steps.sort((a,b)=>a.at-b.at);
}

export function asOf(steps:HistoryStep[],cursor:number) {
  const history=steps.slice(0,Math.max(0,cursor+1));
  const levels:SnapshotLevels={};
  for (const step of history) {
    for (const key of ["entry","stop","target"] as const) {
      const next=step.levels?.[key];
      if (next!=null && Number.isFinite(next) && next>0) levels[key]=next;
    }
  }
  return {levels,history};
}

/** Candles are timestamped by open in seconds. Neither an unfinished candle nor its high
 * and low may affect the replay's scale. Never fill gaps using a current quote. */
export function closedAt(doc:CandleDoc|null|undefined,at:number) {
  if (!doc || !(doc.tf>0) || !valid(at)) return [];
  return doc.t.flatMap((time,i)=>{
    const end=(time+doc.tf)*1000;
    const close=doc.c[i];
    if (end>at || !valid(end) || !Number.isFinite(close)) return [];
    return [{end,close,open:doc.o?.[i] ?? close,high:doc.h?.[i] ?? close,low:doc.l?.[i] ?? close}];
  }).slice(-68);
}
