import { useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Crosshair, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { num } from "@/components/trade-shared";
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
  reference?: Reference;
  range?: RangeLevels;
  vwap?: Anchor;
};
type Pick = "reaction" | "origin" | "range" | "vwap";
type Selection = { kind: Pick; first?: number; interval: string };
export type AssistPick = { prompt: string; cancel: () => void; choose: (t: number, price: number) => void };

const date = (t: number) => new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
const action = "flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-secondary focus-visible:bg-secondary disabled:opacity-50";
const prompts = {
  reaction:"Pick the level where price reacted", origin:"Pick the first candle of the move",
  range:"Pick the range start", vwap:"Pick the VWAP anchor",
};

function line(from: number, price: number, title: string, fade: number): ContextLevel {
  return { price, priceHigh:null, from, title, fade, color:"#a8bbdc", dashed:true, dotted:false,
    zone:false, box:false, src:"inspection" };
}

function preview(idea: Idea, bars: Candle[], ms: number) {
  const { side, origin, reference, range, vwap } = idea;
  const index = origin ? originIndex(bars,origin,ms,side) : -1;
  const leg = firstPullback(bars,index,side);
  const points = anchoredMean(bars,vwap?.t ?? leg?.start ?? -1);
  const mean = points.at(-1)?.v;
  const lines: ContextLevel[] = [];
  if (reference) lines.push(line(reference.t,reference.price,reference.interval+" "+reference.source+" pin",0.75));
  if (range) {
    for (const k of ["val","poc","vah"] as const) lines.push(line(range.to,range[k],"≈ "+k.toUpperCase(),0.68));
  }
  const levels = leg && (leg.state === "untested" || leg.state === "touched") ? leg.levels.map(l => ({
    ...l, hits:nearby(l.price,reference,range,mean),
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

/** Session-only annotations. Nothing here enters the drawing store, rules, ticket or chat snapshot. */
export function useRetracementAssist(market: string, interval: string, bars: Candle[], blocked: string, hide: boolean) {
  const [idea,setIdea] = useState<Idea>();
  const [open,setOpen] = useState(false);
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
    setOpen(false);
    setError("");
  },[market]);
  useEffect(() => { setPick(undefined); setError(""); },[interval,blocked,hide]);
  const active = owner === market && ready && !hide ? idea : undefined;
  const view = useMemo(() => active ? preview(active,bars,ms) : null,[active,bars,ms]);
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
        setIdea({...active,reference:{...anchor,price,source},origin:anchor});
      } else setIdea({...active,[pick.kind]:anchor});
      cancel();
    },
  } : undefined;
  const control = <Popover open={open} onOpenChange={v => {cancel(); setOpen(v);}}>
    <PopoverTrigger asChild>
      <button type="button" className={action+" text-[11px] "+(active ? "bg-secondary text-foreground" : "text-muted-foreground")}
        title="Preview a continuation from a reaction" aria-label="Setup assist" data-testid="setup-assist">
        {active && view ? (active.side === "long" ? "Long" : "Short")+" · "+view.status : "Setup"}
        <ChevronDown size={12}/>
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" className="max-h-[70vh] w-80 max-w-[95vw] space-y-2 overflow-auto p-2 text-xs">
      <div className="flex items-center justify-between px-2 py-1">
        <strong className="font-medium">Setup preview</strong>
        {idea && <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => {setIdea(undefined);setOpen(false);}}>Clear</button>}
      </div>
      {!ready || hide ? <p className="p-2 text-muted-foreground">{blocked || (hide ? "Leave the inspection view to edit" : "Waiting for candles")}</p> : <>
        <div className="grid grid-cols-2 gap-1">
          {(["long","short"] as const).map(side => {
            const Icon = side === "long" ? ArrowUpRight : ArrowDownRight;
            return <button key={side} type="button" aria-pressed={idea?.side === side}
              className={action+" border aria-pressed:border-primary aria-pressed:bg-primary/10"} onClick={() => begin(side)}>
              <Icon size={15}/>Looking for {side}
            </button>;
          })}
        </div>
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
            {idea.reference.interval} {idea.reference.source} · {num(idea.reference.price)} · pinned
            <button type="button" aria-label="Remove reference" onClick={() => setIdea({...idea,reference:undefined})}><X size={14}/></button>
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
            {view.levels.map(l => <div key={l.ratio} className="flex justify-between gap-2">
              <strong>{l.ratio}</strong>
              <span className="text-muted-foreground">{l.hits.join(" + ")}</span>
              <span>{l.touch == null ? "Untested" : "Tested"}</span>
            </div>)}
            {view.mean == null && <p className="text-muted-foreground">AVWAP unavailable · check anchor and volume</p>}
            {idea.vwap && <button type="button" className="text-primary" onClick={() => setIdea({...idea,vwap:undefined})}>Reset VWAP to move</button>}
          </div>
          <details className="px-2 text-[11px] text-muted-foreground">
            <summary className="cursor-pointer">How this preview works</summary>
            Pick the reaction price on any chart. The pin records your clicked price as a snapshot. It stays fixed when you switch timeframe. Refine the move separately. The preview follows closed extremes until the first .66 touch. Nearby levels are within 0.1%. No orders or alerts.
          </details>
        </>}
      </>}
    </PopoverContent>
  </Popover>;
  return { control, picker, view };
}
