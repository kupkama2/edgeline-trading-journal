import { lazy, Suspense, useState } from "react";
import { Link } from "wouter";
import { computeMetrics, fmtR } from "@shared/metrics";
import type { TradeWithTags } from "@shared/schema";
import { useTradeCandles } from "@/lib/data";
import { practiceMark, practicePlan, practiceStart, practiceStep } from "@/lib/practice";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const Chart = lazy(() => import("@/components/trade-chart").then(m => ({ default:m.Candles })));

function Round({ trade,close }: {trade:TradeWithTags;close:()=>void}) {
  const q = useTradeCandles(trade.id);
  const [at,setAt] = useState<number>();
  const [exit,setExit] = useState(false);
  const plan = practicePlan(trade);
  if (q.isLoading || q.isPlaceholderData) return <p>Loading candles…</p>;
  if (q.isError && !q.data) return <p role="status">The candles could not be read just now.</p>;
  const bars = q.data?.candles ?? [];
  const start = plan ? practiceStart(bars,Date.parse(trade.entryTime),plan) : -1;
  if (!plan || start < 0) return <p role="status">No reliable entry candle, or a level was touched during the fill. Try another trade.</p>;
  const cursor = at ?? start;
  const seen = bars.slice(0,cursor+1);
  const last = seen[seen.length-1];
  const { touch, score } = practiceMark(plan,last);
  const end = cursor === bars.length-1;
  const done = exit || !!touch || end;
  return <>
    <div className="flex flex-wrap gap-2 text-sm"><b>{trade.symbol}</b>{trade.direction} · {q.data?.interval} · {new Date(last.t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit", hourCycle: "h23"})}</div>
    <Suspense fallback={<div className="h-72 animate-pulse bg-secondary"/>}>
      <Chart seriesKey={"practice-"+trade.id} interval={q.data?.interval ?? "1h"}
        loadPage={async () => ({candles:[]})} candles={seen} visibleUntil={last.t} height={Math.min(410,Math.round(window.innerHeight*.46))}
        levels={[
          {label:"Entry",price:plan.entry,color:"entry",dashed:false,changed:true},
          {label:"SL",price:plan.stop,color:"stop",dashed:false,changed:true},
          {label:"TP",price:plan.target,color:"target",dashed:false,changed:true},
        ]}/>
    </Suspense>
    {done ? <div aria-live="polite" className="space-y-2 text-sm">
      <p>{touch?.label ?? (exit ? "Practice exit" : "End of sample · marked at close")} {score != null && <b>{fmtR(score,2)}</b>}</p>
      <p>Recorded result <b>{fmtR(computeMetrics(trade).actualR,2)}</b> · <Link className="underline" href={"/trade/"+trade.id} onClick={close}>Review trade ↗</Link></p>
    </div> : <div className="flex flex-wrap gap-2">
      <Button onClick={() => setAt(practiceStep(plan,bars,cursor,1))}>Next candle</Button>
      <Button variant="outline" onClick={() => setAt(practiceStep(plan,bars,cursor,10))}>+10</Button>
      <Button variant="outline" onClick={() => setExit(true)}>Exit at close · {fmtR(score,2)}</Button>
    </div>}
  </>;
}

export function Practice({trades}:{trades:TradeWithTags[]}) {
  const [trade,setTrade] = useState<TradeWithTags>();
  const pool = trades.filter(t => t.status === "closed" && !t.paper && !t.scalp && !t.pairId && !t.contract?.trim() && t.exitPrice != null && practicePlan(t));
  if (!pool.length) return null;
  const pick = () => {
    const rest = pool.filter(t => t.id !== trade?.id);
    setTrade(rest[Math.floor(Math.random()*rest.length)]);
  };
  return <>
    <Button size="sm" variant="outline" onClick={pick}>Blind replay</Button>
    <Dialog open={!!trade} onOpenChange={v => {if (!v) setTrade(undefined);}}>
      <DialogContent className="max-h-[94dvh] w-[96vw] max-w-5xl overflow-y-auto">
        <DialogTitle>Blind replay</DialogTitle>
        <DialogDescription>Practice only · Original SL and TP, one position, no fees or slippage. Starts at the entry candle’s close.</DialogDescription>
        {trade && <Round key={trade.id} trade={trade} close={() => setTrade(undefined)}/>}
        <div className="flex gap-2 border-t pt-2">
          {pool.length > 1 && <Button variant="ghost" onClick={pick}>Another trade</Button>}
          <Button variant="ghost" onClick={() => setTrade(undefined)}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
