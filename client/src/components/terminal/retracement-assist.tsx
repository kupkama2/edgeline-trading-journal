import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Crosshair, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { num } from "@/components/trade-shared";
import { useToast } from "@/hooks/use-toast";
import { currentList, marketsOf, useWatchlists, type ListMarket } from "@/lib/watchlists";
import { DrawingMatches } from "@/components/drawing-matches";
import { drawingMatches, setupSnapshot, reactionReason, approach, evidence, canNotify, distanceToDeep, guidesFromChart, reachedDeep, reactions, type Guide, type Reaction } from "@shared/drawing-continuations";
import { ContinuationHistory, ContinuationScan } from "./continuation-scan";
import type { Candle } from "@/lib/terminal";
import { tfMs } from "@/lib/timeframes";
import type { ContextLevel } from "@shared/terminal-levels";
import {
  anchoredMean, firstPullback, latestOrigin, nearby, originIndex, rangeSnapshot,
  type Anchor, type Direction, type RangeLevels, type Reference,
} from "@shared/retracement-assist";

type Idea = {
  side: Direction;
  origin?: Anchor;
  drawing?: string;
  reference?: Reference;
  range?: RangeLevels;
  vwap?: Anchor;
};
type Pick = "reaction" | "origin" | "range" | "vwap";
type Selection = { kind: Pick; first?: number; interval: string };
export type AssistPick = { prompt: string; cancel: () => void; choose: (t: number, price: number) => void };

const date = (t: number) => new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit", hourCycle: "h23"});
const action = "flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-secondary focus-visible:bg-secondary disabled:opacity-50";
const prompts = {
  reaction:"Pick the level where price reacted", origin:"Pick the first candle of the move",
  range:"Pick the range start", vwap:"Pick the VWAP anchor",
};

function line(from: number, price: number, title: string, fade: number): ContextLevel {
  return { price, priceHigh:null, from, title, fade, color:"#a8bbdc", dashed:true, dotted:false,
    zone:false, box:false, src:"inspection" };
}

function preview(idea: Idea, bars: Candle[], ms: number, guides:Guide[]) {
  const { side, origin, reference, range, vwap } = idea;
  const index = origin ? originIndex(bars,origin,ms,side) : -1;
  const leg = firstPullback(bars,index,side);
  const points = anchoredMean(bars,vwap?.t ?? leg?.start ?? -1);
  const mean = points.at(-1)?.v;
  const lines: ContextLevel[] = [];
  if (reference && !idea.drawing) lines.push(line(reference.t,reference.price,reference.interval+" "+reference.source+" pin",0.75));
  if (range) {
    for (const k of ["val","poc","vah"] as const) lines.push(line(range.to,range[k],"≈ "+k.toUpperCase(),0.68));
  }
  const levels = leg && (leg.state === "untested" || leg.state === "touched") ? leg.levels.map(l => ({
    ...l, drawings:drawingMatches(guides,l.price,leg), hits:Array.from(new Set([
      ...nearby(l.price,idea.drawing ? undefined : reference,range,mean),
      ...evidence(guides,leg,l.price).map(g=>g.name),
    ])),
  })) : [];
  if (leg) for (const l of levels) {
    lines.push(line(leg.end,l.price,l.ratio+(l.hits.length ? " · "+l.hits.join(" + ") : ""),
      l.touch != null ? 0.32 : l.ratio === ".786" ? 1 : 0.78));
  }
  const status = !leg ? origin ? "Pick a move on this timeframe" : "Choose a move"
    : leg.state === "invalidated" ? "Origin broken"
    : leg.state === "ambiguous" ? "Check lower timeframe"
    : leg.state === "forming" ? "Waiting for expansion"
    : leg.state === "complete" ? "First pullback over"
    : levels[0].touch != null ? ".786 tested" : levels[1].touch != null ? ".66 tested" : "First pullback";
  return { lines, levels, leg, status, mean,
    curve: points.length ? { label:"Move AVWAP · "+date(points[0].t), ms, dotted:true, points, fade:0.95, color:"#2962FF" } : null };
}

type Chart = {
  symbol:string; feed:ListMarket["feed"]; tick:number; scan?:boolean;
  resolve:(name:string)=>ListMarket|null; show:(m:ListMarket)=>void;
};

/** Read-only chart overlays. History and self-reviews stay in this browser. */
export function useRetracementAssist(market:string, interval:string, recent:Candle[], blocked:string, hide:boolean, chart:Chart) {
  const {toast} = useToast();
  const watch = currentList(useWatchlists());
  const markets = useMemo(()=>Array.from(new Map(marketsOf(watch).flatMap(name=>{
    const m = chart.resolve(name);
    return m ? [[m.feed+"/"+m.charted,m] as const] : [];
  })).values()),[watch,chart.resolve]);
  const [snapshot,setSnapshot] = useState<{symbol:string; json:string}>();
  const onDrawings = useCallback((symbol:string,json:string)=>setSnapshot({symbol,json}),[]);
  const [history,setHistory] = useState<{key:string; older:Candle[]}>();
  const key = market+interval;
  const onHistory = useCallback((older:Candle[])=>setHistory({key,older}),[key]);
  const bars = useMemo(()=>history?.key===key && history.older.length && recent.length
    ? [...history.older.filter(b=>b.t<recent[0].t),...recent] : recent,[history,key,recent]);
  const [tab,setTab] = useState(chart.scan ? "Watchlist" : "Chart");
  const [alert,setAlert] = useState<{key:string; idea:Idea}>();
  const [pending,setPending] = useState<{market:ListMarket; reaction:Reaction; interval:string}>();
  const notified = useRef(new Set<string>());
  const show = useRef(chart.show);
  show.current = chart.show;
  const chooseMarket = useCallback((m:ListMarket,r:Reaction)=>{
    setPending({market:m,reaction:r,interval});
    show.current(m);
    setTab("Chart");
    setOpen(false);
  },[interval]);
  const [idea,setIdea] = useState<Idea>();
  const [open,setOpen] = useState(!!chart.scan);
  const [source,setSource] = useState("VWAP");
  const [pick,setPick] = useState<Selection>();
  const [error,setError] = useState("");
  const ms = tfMs(interval) ?? 0;
  const ready = !!ms && !blocked && bars.length > 1;
  const [owner,setOwner] = useState(market);
  useEffect(() => {
    setOwner(market);
    setIdea(undefined);
    setPick(undefined);
    if (tab !== "Watchlist") setOpen(false);
    setError("");
  },[market]);
  useEffect(()=>setAlert(undefined),[key,idea]);
  useEffect(() => { setPick(undefined); setError(""); },[interval,blocked,hide]);
  const active = owner === market && ready && !hide ? idea : undefined;
  const json = snapshot?.symbol===chart.symbol ? snapshot.json : undefined;
  const inspect = ready && !hide && (!!active || (open && tab!=="Watchlist"));
  const guides = useMemo(()=>inspect && json ? guidesFromChart(json,bars,interval,ms) : [],[inspect,json,bars,interval,ms]);
  const matches = useMemo(()=>open && tab!=="Watchlist" ? reactions(bars,guides) : [],[open,tab,bars,guides]);
  const choices = matches.filter(r=>(!idea || r.side===idea.side) && ["forming","untested","touched"].includes(r.leg.state)
    && r.leg.levels[0].touch==null && r.t!==idea?.origin?.t);
  const existing = Array.from(new Map(guides.map(g=>[g.id,g])).values());
  const view = useMemo(() => active ? preview(active,bars,ms,guides) : null,[active,bars,ms,guides]);
  const armKey = view?.leg && active ? JSON.stringify([key,active.side,view.leg.start]) : "";
  const armed = !!alert && alert.key===armKey && alert.idea===active;
  const eligible = chart.feed!=="sheet" && !!view?.levels.length && view.levels[0].touch==null
    && (!active?.drawing || guides.some(g=>g.id===active.drawing));
  useEffect(()=>{
    if (!armed || eligible) return;
    setAlert(undefined);
    // Price can jump straight through the level: say so rather than switch off silently.
    const last = bars.at(-1);
    if (active && view?.leg && last && reachedDeep(view.leg,active.side,last) && !notified.current.has(armKey)) {
      notified.current.add(armKey);
      toast({title:chart.symbol+" · "+active.side+" · .786 reached",description:interval});
    }
  },[armed,eligible,active,view,bars,armKey,chart.symbol,interval,toast]);
  useEffect(()=>{
    const last = bars.at(-1), now = Date.now();
    if (!armed || !eligible || !active || !view?.leg || !last || !canNotify(bars,view.leg,ms,chart.tick,now)
      || notified.current.has(armKey)) return;
    const hits = view.levels[0].hits;
    if (!approach(view.leg,active.side,last.c,hits)) return;
    notified.current.add(armKey);
    setAlert(undefined);
    toast({title:chart.symbol+" · "+active.side+" · near .786", description:interval+" · "+hits.join(" + ")});
  },[armed,eligible,active,view,bars,ms,chart.tick,chart.symbol,armKey,interval,toast]);
  function accept(r:Reaction) {
    const origin = {t:r.t,interval,ms};
    setIdea({side:r.side,origin,drawing:r.guide.id,reference:{...origin,price:r.price,source:r.guide.name}});
    setTab("Chart");
    setOpen(false);
  }
  useEffect(()=>{
    if (!pending) return;
    const m = pending.market;
    if (pending.interval!==interval || m.charted!==chart.symbol || m.feed!==chart.feed) {setPending(undefined); return;}
    if (!ready || !json || owner!==market) return;
    setPending(undefined);
    const ref = pending.reaction;
    const found = reactions(bars,guidesFromChart(json,bars,interval,ms)).find(r=>
      r.t===ref.t && r.side===ref.side && r.guide.id===ref.guide.id && r.guide.name===ref.guide.name);
    if (found && distanceToDeep(found.leg,found.side,bars[bars.length-1].c)!=null) accept(found);
    else toast({title:"Reaction changed",description:"Recheck this chart before selecting a move."});
  },[pending,ready,json,owner,market,chart.symbol,chart.feed,bars,ms,interval,toast]);
  const cancel = () => { setPick(undefined); setError(""); };
  useEffect(() => {
    if (!pick) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener("keydown",escape,true);
    return () => window.removeEventListener("keydown",escape,true);
  },[pick]);

  function begin(side: Direction) {
    if (idea?.side === side) return;
    const t = latestOrigin(bars,side);
    setIdea({ ...idea, side, origin:t == null ? undefined : { t, ms, interval } });
    cancel();
  }
  function select(kind: Pick) {
    setError("");
    setPick({kind,interval});
    setOpen(false);
  }
  const picker: AssistPick | undefined = pick && pick.interval === interval && active ? {
    prompt:error || (pick.first != null ? "Pick the range end" : prompts[pick.kind]),
    cancel,
    choose(t,price) {
      if (!bars.some(b => b.t === t)) return setError("Choose a recent candle");
      if (pick.kind === "range" && bars.at(-1)?.t === t) return setError("Pick a closed candle");
      const anchor = { t, interval, ms };
      if (pick.kind === "range") {
        if (pick.first == null) { setError(""); setPick({...pick,first:t}); return; }
        const range = rangeSnapshot(bars,pick.first,t,interval);
        if (!range) return setError("Choose a different candle with volume");
        setIdea({...active,range});
      } else if (pick.kind === "reaction") {
        setIdea({...active,drawing:undefined,reference:{...anchor,price,source},origin:anchor});
      } else setIdea({...active,[pick.kind]:anchor});
      cancel();
    },
  } : undefined;
  // Evaluate extra drawings only on submission. A missing drawing or a
  // stale chart must not block an order or attach another market's context.
  function setupAt(entry:number,side:Direction) {
    if (!ready || hide || owner!==market || (snapshot && chart.symbol!==snapshot.symbol)) return;
    try {
      const current = inspect ? guides : json ? guidesFromChart(json,bars,interval,ms) : [];
      const ref=active?.reference;
      return setupSnapshot(entry,side,current,active && view && (!active.drawing || current.some(g=>g.id===active.drawing)) ? {
        side:active.side,leg:view.leg,mean:view.mean,range:active.range,
        higherTf:ref && ref.ms>ms ? ref.interval : undefined,
      }:undefined);
    } catch { return; }
  }
  const control = <Popover open={open} onOpenChange={v => {cancel(); setOpen(v);}}>
    <PopoverTrigger asChild>
      <button type="button" className={action+" text-[11px] "+(active ? "bg-secondary text-foreground" : "text-muted-foreground")}
        title={armed ? "Watching .786 on this chart" : "Preview a continuation from a reaction"} aria-label="Setup assist" data-testid="setup-assist">
        {active && view ? (active.side === "long" ? "Long" : "Short")+" · "+view.status : "Setup"}
        {armed && eligible && <span aria-label="Alert on" className="size-1.5 rounded-full bg-primary"/>}<ChevronDown size={12}/>
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" className="max-h-[70vh] w-[22rem] max-w-[95vw] space-y-2 overflow-auto p-2 text-xs">
      <div className="flex items-center justify-between px-2 py-1">
        <div className="flex gap-1">{["Chart","Watchlist","History"].map(name=>
          <button type="button" className="rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
            key={name} aria-pressed={tab===name} onClick={()=>setTab(name)}>{name}</button>)}</div>
        {idea && <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => {setIdea(undefined);setOpen(false);}}>Clear</button>}
      </div>
      {tab==="Watchlist" ? <ContinuationScan markets={markets} interval={interval} choose={chooseMarket}/> : !ready || hide ? <p className="p-2 text-muted-foreground">{blocked || (hide ? "Leave the inspection view to edit" : "Waiting for candles")}</p> : tab==="History"
        ? <ContinuationHistory key={key} market={market} interval={interval} matches={matches}/> : <>
        <div className="grid grid-cols-2 gap-1">
          {(["long","short"] as const).map(side => {
            const Icon = side === "long" ? ArrowUpRight : ArrowDownRight;
            return <button key={side} type="button" aria-pressed={idea?.side === side}
              className={action+" border aria-pressed:border-primary aria-pressed:bg-primary/10"} onClick={() => begin(side)}>
              <Icon size={15}/><span>Looking for {side}</span>
            </button>;
          })}
        </div>
        {choices.length>0 && <div className="max-h-32 overflow-auto border-t pt-1">
          <div className="px-2 py-1 text-muted-foreground">Reactions to your drawings</div>
          {choices.slice(0,8).map(r=><button type="button" key={r.side+r.t} className={action+" w-full"} onClick={()=>accept(r)}>
            <span className="capitalize">{r.side} · {r.guide.name}</span>
            <span className="text-muted-foreground">{date(r.t)}</span>
          </button>)}
        </div>}
        {!choices.length && !idea && <p className="px-2 text-muted-foreground">{guides.length ? "No fresh setup · see drawings below" : "No supported drawings in loaded candles."}</p>}
        {existing.length>0 && <details open={!choices.length && !idea} className="px-2 text-muted-foreground">
          <summary className="cursor-pointer">Recognized drawings · {existing.length}</summary>
          {existing.map(g=><div key={g.id} className="flex items-center justify-between gap-2 py-1">
            <span>{g.fib ? "Fib" : g.range ? "≈ Profile" : g.name}
              <span className="block text-[11px]">{reactionReason(g.id,matches,choices,idea?.side,idea?.origin?.t)}</span></span>
            <span>{g.fib ? num(g.fib.from)+" → "+num(g.fib.to) : g.range ? date(g.range.from)+" → "+date(g.range.to) : g.curve ? date(g.since) : num(g.price)}</span>
          </div>)}
        </details>}
        {idea && view && <>
          <div className="flex items-center gap-1 border-t pt-2">
            <select aria-label="Reaction source" value={source} onChange={e => setSource(e.target.value)}
              className="w-28 rounded border bg-card p-1.5">
              {["VWAP","Profile","Fib","Level"].map(name => <option key={name}>{name}</option>)}
            </select>
            <button type="button" className={action+" flex-1"} onClick={() => select("reaction")}>
              Pin reaction <Crosshair size={14}/>
            </button>
          </div>
          {idea.reference && <div className="flex items-center justify-between px-2 text-muted-foreground">
            {idea.reference.interval} {idea.reference.source} · {num(idea.reference.price)} · snapshot
            <button type="button" aria-label="Remove reference" onClick={() => setIdea({...idea,drawing:undefined,reference:undefined})}><X size={14}/></button>
          </div>}
          <div className="grid">
            <button type="button" className={action} onClick={() => select("origin")}>Move start
              <span className="text-muted-foreground">{view.leg ? date(view.leg.start) : "Pick candle"}</span></button>
            <button type="button" className={action} onClick={() => select("vwap")}>Anchor VWAP
              <span className="text-muted-foreground">{idea.vwap ? date(idea.vwap.t) : "From move"}</span></button>
            <button type="button" className={action} onClick={() => select("range")}>Fixed range
              <span className="text-muted-foreground">{idea.range ? idea.range.interval+" · change" : "Pick two candles"}</span></button>
          </div>
          {idea.range && <div className="flex items-center justify-between gap-2 px-2 text-[11px] text-muted-foreground">
            <span>{date(idea.range.from)} → {date(idea.range.to)}<br/>Estimated · 500 rows · 65% · chart volume</span>
            <button type="button" aria-label="Remove range" onClick={() => setIdea({...idea,range:undefined})}><X size={14}/></button>
          </div>}
          <div className="space-y-1 border-t px-2 pt-2 tabular-nums">
            {view.leg && view.leg.start !== view.leg.end && <div className="flex items-center justify-between text-muted-foreground">
              <span>{interval} move</span><span>{num(view.leg.from)} → {num(view.leg.to)}</span>
            </div>}
            {view.levels.map(l => <div key={l.ratio}>
              <div className="flex justify-between gap-2">
              <strong>{l.ratio}</strong>
              <span className="text-muted-foreground">{l.hits.join(" + ")}</span>
              <span>{l.touch == null ? "Untested" : "Tested"}</span>
              </div>
              <DrawingMatches matches={l.drawings}/>
            </div>)}
            {view.mean == null && <p className="text-muted-foreground">AVWAP unavailable · check anchor and volume</p>}
            {idea.vwap && <button type="button" className="text-primary" onClick={() => setIdea({...idea,vwap:undefined})}>Reset VWAP to move</button>}
          </div>
          {eligible && <button type="button" className={action+" w-full border aria-pressed:text-primary"} aria-pressed={armed}
            disabled={notified.current.has(armKey)} onClick={()=>setAlert(armed ? undefined : {key:armKey,idea})}>
            {notified.current.has(armKey) ? "Alert sent" : armed ? chart.tick ? "Alert on · turn off" : "Armed · waiting for live data" : "Alert near .786"}
            <span className="text-muted-foreground">This chart · in app</span>
          </button>}
          <details className="px-2 text-[11px] text-muted-foreground">
            <summary className="cursor-pointer">How this preview works</summary>
            Choose a closed bounce or rejection, or pin your own. The pin stays fixed across timeframes. The move locks on the first .66 touch. Drawing matches use visible Fib lines, horizontal lines, HLC3 VWAP and estimated 500-row, 65% profiles on loaded bars. An armed preview alerts once within 0.25% of untouched .786 with a level within 0.1%. Requires live ticks on this chart. Changing setup or timeframe disarms it.
          </details>
        </>}
      </>}
    </PopoverContent>
  </Popover>;
  return { control, picker, view, onDrawings, onHistory, setupAt };
}
