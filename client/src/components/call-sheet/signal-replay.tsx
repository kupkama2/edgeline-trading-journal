import { useState } from "react";
import { History, ChevronLeft, ChevronRight } from "lucide-react";
import type { CallAudit } from "@shared/call-audit";
import { asOf, closedAt, elapsed, latency, signalHistory, type HistoryStep, type SnapshotLevels } from "@shared/signal-history";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useCallCandles } from "@/lib/call-sheet";
import { upColor, downColor } from "@/lib/chart-theme";
import { num } from "@/components/trade-shared";

type RecordRead=CallAudit["records"][number];
const when=(ms:number)=>new Date(ms).toLocaleString();
const control="inline-flex items-center gap-1 rounded-md border px-2 py-1.5 hover:bg-secondary focus-visible:bg-secondary disabled:opacity-40";

export function HistoryTools({data,record,instrument}:{data:CallAudit;record:RecordRead;instrument:string}) {
  const sources=data.posts.filter(p=>p.origin==="Original");
  const original=sources.length===1 ? sources[0] : undefined;
  const times=latency(original,record.propr);
  const steps=signalHistory(data.posts,record,instrument,data.records.length===1);
  const q=record.propr.execution;
  if (!steps.length && !q) return null;
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-3">
      {steps.length>0 && <Dialog>
        <DialogTrigger asChild>
          <button type="button" className={control}><History size={14}/>Replay call</button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] w-[96vw] max-w-3xl overflow-auto">
          <DialogHeader>
            <DialogTitle>{instrument} · Call replay</DialogTitle>
            <DialogDescription>Closed candles and timestamped evidence only. Lines show the last parsed coach levels, separate from venue orders.</DialogDescription>
          </DialogHeader>
          <Replay instrument={instrument} steps={steps}/>
        </DialogContent>
      </Dialog>}
      {q && <span className="tabular-nums" title={"Propr order "+num(q.order)+" → fill "+num(q.fill)}>
        Propr entry · {q.costBps===0 ? "as ordered" : Math.abs(q.costBps).toFixed(1)+" bp "+(q.costBps>0 ? "worse" : "better")}
      </span>}
    </div>
    {times.some(([,ms])=>ms!=null) && <details className="text-muted-foreground">
      <summary className="cursor-pointer hover:text-foreground">Signal timing · Propr</summary>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
        {times.map(([name,ms])=><div key={name} className="contents"><dt>{name}</dt><dd>{elapsed(ms)}</dd></div>)}
      </dl>
      <p className="mt-1">The order record can precede venue submission. Time to fill includes waiting for price. A dash means timing is unavailable.</p>
    </details>}
  </div>;
}

function Replay({instrument,steps}:{instrument:string;steps:HistoryStep[]}) {
  const [index,setIndex]=useState(0);
  const [tf,setTf]=useState<"15m"|"1h"|"1d">("15m");
  const cursor=Math.min(index,steps.length-1);
  const at=steps[cursor].at;
  const {history,levels}=asOf(steps,cursor);
  const read=useCallCandles(instrument,tf);
  const doc=read.data?.candles;
  const bars=closedAt(doc,at);
  const last=bars.at(-1);
  return <div className="min-w-0 space-y-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="tabular-nums">{when(at)}</span>
      <div role="group" aria-label="Replay interval" className="flex gap-1">
        {(["15m","1h","1d"] as const).map(x=><button type="button" key={x} aria-pressed={x===tf} className="rounded px-2 py-1.5 hover:bg-secondary aria-pressed:bg-secondary" onClick={()=>setTf(x)}>{x}</button>)}
      </div>
    </div>
    {doc && last ? <>
      <PastChart bars={bars} levels={levels} line={doc.line}/>
      <div className="text-muted-foreground">Last close {when(last.end)} · {num(last.close)}</div>
    </> : <div className="rounded border border-dashed p-6 text-center text-muted-foreground">
      {read.isLoading ? "Loading candles…" : "No closed bars in this window. Try a longer interval."}
    </div>}
    <div className="flex items-center gap-2">
      <button type="button" aria-label="Previous event" className={control} disabled={!cursor} onClick={()=>setIndex(cursor-1)}><ChevronLeft size={17}/></button>
      <input type="range" className="min-w-0 flex-1 accent-primary" aria-label="Replay event" min={0} max={steps.length-1} value={cursor} onChange={e=>setIndex(Number(e.target.value))}/>
      <span className="tabular-nums">{cursor+1} / {steps.length}</span>
      <button type="button" aria-label="Next event" className={control} disabled={cursor===steps.length-1} onClick={()=>setIndex(cursor+1)}>Next <ChevronRight size={17}/></button>
    </div>
    <div aria-live="polite" className="max-h-52 overflow-auto divide-y" key={cursor}>
      {history.reverse().map((s,i)=><div key={i} className="py-2">
        <b className={i ? "text-muted-foreground" : ""}>{s.label}</b>
        <span className="ml-2 text-muted-foreground">{when(s.at)}</span>
        {s.text && <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{s.text}</p>}
      </div>)}
    </div>
  </div>;
}

function PastChart({bars,levels,line}:{bars:ReturnType<typeof closedAt>;levels:SnapshotLevels;line?:boolean}) {
  const lines=Object.entries(levels);
  const prices=[...bars.flatMap(b=>[b.high,b.low]),...lines.map(([,p])=>p)];
  const low=Math.min(...prices), high=Math.max(...prices);
  const y=(price:number)=>high===low ? 116 : 214-194*(price-low)/(high-low);
  const step=Math.min(13,520/bars.length);
  const x=(i:number)=>524-step*(bars.length-1-i);
  const up=upColor(), down=downColor();
  return <svg viewBox="0 0 664 234" className="w-full rounded-md border bg-background" role="img" aria-label="Historical prices up to the selected event">
    {[50,100,150,200].map(h=><path key={h} d={"M0 "+h+"H664"} className="stroke-border" opacity={0.45}/>)}
    {line ? <polyline fill="none" stroke="currentColor" points={bars.map((b,i)=>x(i)+","+y(b.close)).join(" ")}/>
      : bars.map((b,i)=><g key={b.end} fill={b.close>=b.open ? up : down}>
        <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={b.close>=b.open ? up : down}/>
        <rect x={x(i)-step*.33} width={step*.66} y={Math.min(y(b.open),y(b.close))} height={Math.max(1,Math.abs(y(b.open)-y(b.close)))}/>
        <title>{when(b.end)} · {num(b.close)}</title>
      </g>)}
    {lines.sort((a,b)=>b[1]-a[1]).map(([key,p],i)=>{
      const color=key==="entry" ? "currentColor" : key==="stop" ? down : up;
      const name=key==="entry" ? "Entry" : key==="stop" ? "SL" : "TP";
      const top=30+i*72;
      return <g key={key} stroke={color}>
        <path d={"M0 "+y(p)+"H527"} strokeDasharray="4 4"/>
        <path d={"M527 "+y(p)+"L549 "+top} opacity={.6}/>
        <text x="553" y={top+4} fontSize={12} stroke="none" fill={color}>{name+" "+num(p)}</text>
      </g>;
    })}
  </svg>;
}
