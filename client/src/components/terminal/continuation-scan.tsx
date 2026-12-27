import { memo, useEffect, useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { type ListMarket } from "@/lib/watchlists";
import { chatMarket, DRAWINGS_EVENT } from "@/lib/chat-drawings";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";
import { scopedKey } from "@/lib/scoped-storage";
import { candlesQuery, drawn, type Candle } from "@/lib/terminal";
import { baseOf, foldBars, tfMs } from "@/lib/timeframes";
import { num } from "@/components/trade-shared";
import { distanceToDeep, evidence, reviewResult, scanFresh, guidesFromChart, reactions, type Reaction } from "@shared/drawing-continuations";

const date = (t:number) => new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
const row = "flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-secondary focus-visible:bg-secondary";
const tab = "rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground";
const sideName = (r:Reaction) => r.side==="long" ? "Long" : "Short";

function saved(symbol:string) {
  try {
    const read = (s:string) => localStorage.getItem(scopedKey("edgeline.drawings.v1."+s));
    return read(chatMarket(symbol)) ?? read(symbol) ?? "[]";
  } catch { return "[]"; }
}

export const ContinuationScan = memo(function ContinuationScan({markets,interval,choose}:{
  markets:ListMarket[]; interval:string; choose:(market:ListMarket,r:Reaction)=>void;
}) {
  const [offset,setOffset] = useState(0);
  const [side,setSide] = useState("Both");
  const [version,bump] = useState(0);
  useEffect(()=>{
    const reload = () => bump(n=>n+1);
    const events = ["storage",DRAWINGS_EVENT,CHART_STATE_EVENT];
    events.forEach(e=>window.addEventListener(e,reload));
    return ()=>events.forEach(e=>window.removeEventListener(e,reload));
  },[]);
  const ms = tfMs(interval) ?? 0;
  const base = baseOf(interval);
  const candidates = useMemo(()=>markets.flatMap(m=>{
    const json = saved(m.charted);
    return m.feed!=="sheet" && json!=="[]" ? [{...m,json}] : [];
  }),[markets,version]);
  const start = offset>=candidates.length ? 0 : offset;
  const page = candidates.slice(start,start+8);
  const queries = useQueries({queries:page.map(m=>({
    ...candlesQuery(m.charted,base ?? "15m",m.feed),...drawn,enabled:!!base,staleTime:15_000,refetchInterval:30_000,
  }))});
  let missing = 0;
  const rows = page.flatMap((m,i)=>{
    const q = queries[i];
    if (q.isPending) return [];
    const raw:Candle[] = q.data?.candles ?? [];
    const bars = base===interval ? raw : foldBars(raw,ms);
    const last = bars.at(-1);
    if (!last || q.isError || q.isPlaceholderData || !scanFresh(last.t,ms,Date.now())) { missing++; return []; }
    const guides = guidesFromChart(m.json,bars,interval,ms);
    const seen = new Set<string>();
    return reactions(bars,guides).flatMap(r=>{
      if ((side!=="Both" && sideName(r)!==side) || seen.has(r.side)) return [];
      const gap = distanceToDeep(r.leg,r.side,last.c);
      if (gap==null) return [];
      seen.add(r.side);
      const hits = evidence(guides,r.leg,r.leg.levels[0].price);
      return [{m,r,gap,hits}];
    });
  }).sort((a,b)=>Number(!!b.hits.length)-Number(!!a.hits.length) || a.gap-b.gap);
  return <div className="space-y-2">
    <div className="flex items-center gap-1">
      {["Both","Long","Short"].map(s=><button type="button" className={tab} aria-pressed={s===side} key={s} onClick={()=>setSide(s)}>{s}</button>)}
      <span className="ml-auto pr-2 text-muted-foreground">{interval} · to .786</span>
    </div>
    {rows.map(({m,r,hits,gap})=><button type="button" key={m.charted+r.side} className={row} onClick={()=>choose(m,r)}
      title={m.feed+" · "+date(r.t)+" · "+r.guide.name+" reaction · "+(hits.map(g=>g.name).join(" + ") || "No nearby drawing")}>
      <strong>{m.charted}</strong><span>{sideName(r)}</span>
      <span className="truncate text-muted-foreground">{r.guide.name}{hits.length ? " · "+hits[0].name : ""}</span>
      <span className="ml-auto tabular-nums">{(gap*100).toFixed(2)}%</span>
    </button>)}
    {!rows.length && <p className="p-2 text-muted-foreground">{queries.some(q=>q.isPending) ? "Reading charts…" : !page.length ? "Add a drawing to a live watchlist market." : "No fresh .786 on this page."}</p>}
    <div className="flex items-center justify-between px-2 text-muted-foreground">
      {candidates.length>8 && <button type="button" disabled={!start} className="disabled:opacity-40" onClick={()=>setOffset(start-8)}>Previous</button>}
      <span>{page.length ? (start+1)+"–"+(start+page.length)+" of " : ""}{candidates.length} with drawings{missing ? " · "+missing+" unavailable" : ""}</span>
      {candidates.length>8 && <button type="button" disabled={start+8>=candidates.length} className="disabled:opacity-40" onClick={()=>setOffset(start+8)}>Next</button>}
    </div>
    <p className="px-2 text-[11px] text-muted-foreground">Current watchlist · latest untapped .786 per side · nearby drawings first · prices can lag a candle</p>
  </div>;
});

const grades = ["Taken","Missed","Skipped"] as const;
type Grade = typeof grades[number];
type Review = {id:string; at:number; side:string; source:string; price:number; result:string; grade?:Grade};
function read(key:string):Review[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(data) ? data.filter(r=>r && typeof r.id==="string" && Number.isFinite(r.at) &&
      Number.isFinite(r.price) && [r.side,r.source,r.result].every(s=>typeof s==="string") && (!r.grade || grades.includes(r.grade))) : [];
  } catch { return []; }
}

export function ContinuationHistory({market,interval,matches}:{market:string; interval:string; matches:Reaction[]}) {
  const key = scopedKey("edgeline.pullbacks.v1."+market+"."+interval);
  const [kept,setKept] = useState(()=>read(key));
  useEffect(()=>{
    const refresh = (e:StorageEvent) => {
      if (e.key!==key) return;
      const next = read(key);
      // A second tab may have different loaded candles. Only import the user's
      // grades for known rows, never ping-pong two competing price snapshots.
      setKept(old=>old.map(r=>{
        const row = next.find(x=>x.id===r.id);
        return row && row.grade!==r.grade ? {...r,grade:row.grade} : r;
      }));
    };
    window.addEventListener("storage",refresh);
    return ()=>window.removeEventListener("storage",refresh);
  },[key]);
  const [failed,setFailed] = useState(false);
  const [filter,setFilter] = useState("All");
  const unclear = new Set<string>();
  const results = matches.flatMap(({leg,side,guide,t}):Review[]=>{
    const id = JSON.stringify([side,t]);
    const result = reviewResult(leg);
    if (!result) { unclear.add(id); return []; }
    return [{id,at:t,side,source:guide.name,price:leg.levels[0].price,result}];
  });
  // A saved result that later candles made unclear is dropped, or says so when it was marked.
  const all = new Map(kept.flatMap(r=>!unclear.has(r.id) ? [[r.id,r] as const] : r.grade ? [[r.id,{...r,result:"Unclear"}] as const] : []));
  for (const r of results) all.set(r.id,{...r,grade:all.get(r.id)?.grade});
  const rows = [...all.values()].sort((a,b)=>b.at-a.at).slice(0,100);
  const json = JSON.stringify(rows);

  useEffect(()=>{
    // Preserve reviewed rows beyond the candle window. Never infer a fill from a wick.
    if (json==="[]") return;
    try {
      if (localStorage.getItem(key)!==json) localStorage.setItem(key,json);
    } catch { setFailed(true); }
    setKept(JSON.parse(json));
  },[key,json]);
  const shown = rows.filter(r=>filter==="All" || r.grade===filter || r.result===filter);
  return <div className="space-y-1">
    <div className="flex items-center gap-1">
      {["All",".66 only","Missed","Taken"].map(f=><button type="button" className={tab} key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}>{f} {f==="All" ? rows.length : rows.filter(r=>r.grade===f || r.result===f).length}</button>)}
    </div>
    {!shown.length && <p className="p-2 text-muted-foreground">No matching pullbacks yet.</p>}
    {shown.map(r=><details key={r.id}>
      <summary className={row+" cursor-pointer"}>
        <span className="capitalize">{r.side}</span><span className="truncate text-muted-foreground">{r.source}</span>
        <span className="ml-auto">{r.grade || r.result}</span>
      </summary>
      <div className="px-2 pb-2 text-muted-foreground">{date(r.at)} · {r.result} · .786 at {num(r.price)}
        <div className="mt-1 flex gap-1">{grades.map(g=><button type="button" key={g} aria-pressed={r.grade===g} className={tab}
          onClick={()=>setKept(rows.map(x=>x.id===r.id ? {...x,grade:x.grade===g ? undefined : g} : x))}>{g}</button>)}</div>
      </div>
    </details>)}
    <p className="px-2 text-[11px] text-muted-foreground">{interval} · last 120 bars with today’s drawings, plus saved reviews. .66 only means the swing extended before .786. Mark fills yourself. {failed ? "Storage unavailable." : "Last 100 on this device."}</p>
  </div>;
}
