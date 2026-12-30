import { lazy, Suspense, useMemo, useState } from "react";
import { aggregate, computeMetrics, fmtR, fmtMoney } from "@shared/metrics";
import { contextLine, parseEntryContext } from "@shared/entry-context";
import type { TradeWithTags } from "@shared/schema";
import { evidenceGroups, evidenceLabels, pairedResult } from "@/lib/trade-evidence";
import { SymbolIcon } from "./symbol-icon";
import { ExecutionRead } from "./execution-read";
import { ManagementCard } from "./management-card";

const Chart=lazy(()=>import("./trade-chart").then(m=>({default:m.TradeChart})));

export function EntryReason({trade:t}:{trade:TradeWithTags}) {
  const c=parseEntryContext(t.entryContext);
  const labels=evidenceLabels(t);
  const line=c && c.side===t.direction && contextLine(c);
  const evidence=labels.filter(l=>!l.includes(" + ") && (!l.endsWith(" retracement") || !c?.setup?.touch));
  if (!evidence.length && !line && !t.rationale) return <ExecutionRead trade={t}/>;
  return <section className="space-y-1 text-xs leading-relaxed [overflow-wrap:anywhere]">
    {(line || evidence.length>0) && <p className="text-muted-foreground"><span className="font-medium text-foreground">At placement</span>
      {" · "}{evidence.length ? [c?.tf,...evidence].filter(Boolean).join(" · ") : line}</p>}
    <ExecutionRead trade={t}/>
    {t.rationale && <p className="whitespace-pre-line">{t.rationale}</p>}
  </section>;
}

/** Open the supporting trade here, preserving chapter, filters and list position. */
export function EvidenceList({trades,comparison=false}:{trades:TradeWithTags[];comparison?:boolean}) {
  const [picked,setPicked]=useState<number>();
  const [limit,setLimit]=useState(12);
  const sorted=useMemo(()=>[...trades].sort((a,b)=>Date.parse(b.entryTime)-Date.parse(a.entryTime)),[trades]);
  return <div className="min-w-0 divide-y divide-border/60 text-xs tabular-nums">
    {sorted.slice(0,limit).map(t=>{
      const active=t.id===picked;
      const m=computeMetrics(t);
      const pair=comparison ? pairedResult(t) : null;
      return <div key={t.id}>
        <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded px-2 py-2.5 text-left hover:bg-secondary aria-expanded:bg-secondary"
          aria-expanded={active} onClick={()=>setPicked(active ? undefined : t.id)}>
          <span className="inline-flex items-center gap-1.5 font-semibold"><SymbolIcon symbol={t.symbol} size={15}/>{t.symbol}</span>
          <span className="text-muted-foreground">{t.direction} · {t.entryTime.slice(0,10)}</span>
          {pair ? <span className="ml-auto">Plan {fmtR(pair.f.held)} · Executed {fmtR(pair.actual)}</span>
            : <span className={"ml-auto font-medium "+(m.actualR==null ? "text-muted-foreground" : m.actualR>=0 ? "text-gain" : "text-loss")}>{m.actualR==null ? "R unavailable" : fmtR(m.actualR)}</span>}
          <span aria-hidden>{active ? "▴" : "▾"}</span>
        </button>
        {active && <div className="space-y-3 py-3">
          {!t.scalp && !t.pairId && <Suspense fallback={<div className="h-56 animate-pulse rounded-md bg-secondary/40"/>}><Chart trade={t}/></Suspense>}
          {t.pairId && <p>Combined result · individual charts in Journal</p>}
          <div className="flex flex-wrap gap-2"><b>Net</b>{m.actualR!=null && fmtR(m.actualR)} {fmtMoney(m.actualPnL)}</div>
          {!t.pairId && <><EntryReason trade={t}/><ManagementCard trade={t}/></>}
        </div>}
      </div>;
    })}
    {limit<sorted.length && <button type="button" className="w-full py-2 text-primary" onClick={()=>setLimit(n=>n+24)}>Show more · {sorted.length-limit} left</button>}
  </div>;
}

export function SetupGroups({trades}:{trades:TradeWithTags[]}) {
  const groups=useMemo(()=>evidenceGroups(trades),[trades]);
  const [chosen,setChosen]=useState("");
  if (!groups.length) return null;
  return <section className="rounded-xl border bg-card p-4">
    <h2 className="text-sm font-semibold">Setup at placement</h2>
    <p className="mb-3 mt-1 text-xs text-muted-foreground">Overlapping groups · Touch history ends at submission. Profiles use chart volume.</p>
    <div className="divide-y">{groups.map(([label,rows])=>{
      const a=aggregate(rows);
      return <div key={label}>
        <button type="button" className="flex w-full flex-wrap items-center gap-2 rounded px-1.5 py-2.5 text-left text-xs hover:bg-secondary aria-expanded:bg-secondary"
          aria-expanded={chosen===label} onClick={()=>setChosen(chosen===label?"":label)}>
          <span className="mr-auto font-medium">{label}</span>
          <span className="text-muted-foreground">{a.measured}/{rows.length} with R</span>
          <b className="w-24 text-right tabular-nums">{a.measured ? fmtR(a.expectancyR)+" avg" : "—"}</b>
          <span aria-hidden>{chosen===label ? "▴" : "▾"}</span>
        </button>
        {chosen===label && <EvidenceList trades={rows}/>}
      </div>;
    })}</div>
  </section>;
}
