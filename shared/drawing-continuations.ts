import { fibPriceAt, type DrawingMatch, type SetupSnapshot } from "./entry-context";
import type { Bar } from "./indicators";
import { anchoredMean, firstPullback, rangeSnapshot, type Direction } from "./retracement-assist";

type Candle = Bar & { v?: number };
type Leg = NonNullable<ReturnType<typeof firstPullback>>;
type Point = { time:number; price:number };
type Drawing = {
  id:string; kind:string; hidden?:boolean; points:Point[];
  visibility?: Record<string,{on:boolean; from:number; to:number}>;
  style?: {
    reverse?:boolean; fibLevelsBasedOnLogScale?:boolean; vwapSource?:string;
    levels?: {coeff:number; width?:number; visible:boolean}[];
    vp?: {rowsLayout?:string; rows?:number; vaVolume?:number; extendRight?:boolean}
      & Partial<Record<"val"|"poc"|"vah",{visible:boolean}>>;
  };
};
export type Guide = {
  id:string; name:string; since:number; price:number;
  anchor?:number;
  curve?:Map<number,number>; range?:NonNullable<ReturnType<typeof rangeSnapshot>>; fib?:{from:number; to:number};
};

function visible(d: Drawing, interval: string) {
  const unit = ({m:"minutes",h:"hours",d:"days",w:"weeks"} as Record<string,string>)[interval.slice(-1)];
  const v = d.visibility?.[unit];
  const n = parseInt(interval);
  return !d.hidden && (!v || (v.on && v.from <= n && n <= v.to));
}

// The chart exports seconds, candles use milliseconds. An off-grid profile anchor belongs
// to the candle containing it, never the first available candle after a gap.
export function guidesFromChart(json:string, bars:Candle[], interval:string, ms:number) {
  const guides: Guide[] = [];
  let drawings: Drawing[];
  try { drawings = JSON.parse(json); } catch { return guides; }
  const last = bars.at(-1)?.t;
  if (!Array.isArray(drawings) || last == null || !ms) return guides;
  const snap = (t:number) => bars.find(b => b.t <= t && t < b.t+ms)?.t;
  const complete = (a:number,b:number) => {
    const start = bars.findIndex(x=>x.t===Math.min(a,b));
    const end = bars.findIndex(x=>x.t===Math.max(a,b));
    return start>=0 && end>=start && (end-start)*ms===Math.abs(a-b);
  };
  const valid = (p:Point) => p && Number.isFinite(p.price) && p.price>0 && Number.isFinite(p.time) && p.time>0;
  for (const d of drawings) {
    if (!d || typeof d.id !== "string" || !visible(d,interval) || !Array.isArray(d.points)) continue;
    const [a,b] = d.points, {id,style} = d;
    if (!valid(a)) continue;
    const t = a.time*1000;
    // A horizontal line runs both ways, so one drawn right of the last candle still counts.
    if (t >= last+ms && d.kind !== "horizontal-line") continue;
    if (d.kind === "horizontal-line" || d.kind === "horizontal-ray") {
      guides.push({id,name:"Line",since:t,price:a.price});
    } else if (d.kind === "anchored-vwap") {
      if (style?.vwapSource && style.vwapSource !== "hlc3") continue;
      // The chart sums from the first candle opening at or after the anchor.
      const since = bars.find(b=>b.t>=t)?.t;
      if (since == null || since-t >= ms || !complete(since,last)) continue;
      const points = anchoredMean(bars,since);
      const price = points.at(-1)?.v;
      if (price != null) guides.push({id,name:"AVWAP",since,price,curve:new Map(points.map(p=>[p.t,p.v]))});
    } else if (valid(b)) {
      const end = b.time*1000;
      const since = Math.max(t,end);
      if (since >= last) continue;
      if (d.kind === "fib-retracement" && a.price !== b.price && !style?.fibLevelsBasedOnLogScale) {
        const fib = style?.reverse ? {from:b.price,to:a.price} : {from:a.price,to:b.price};
        const levels = style?.levels;
        // The soft pocket is drawn with many near-invisible shading steps.
        for (const ratio of [.382,.5,.618,.66,.7275,.757,.786]) {
          if (Array.isArray(levels) && !levels.some(l => l?.visible && l.coeff===ratio && (l.width??1)>=1)) continue;
          guides.push({id,name:"Fib "+String(ratio).slice(1),since,anchor:Math.min(t,end),price:fibPriceAt(fib,ratio),fib});
        }
      } else if (d.kind === "fixed-range-volume-profile") {
        const vp = style?.vp;
        if ((vp?.rowsLayout ?? "rows")!=="rows" || (vp?.rows??500)!==500 || (vp?.vaVolume??65)!==65 || vp?.extendRight) continue;
        const from = snap(t), to = snap(end);
        if (from==null || to==null || !complete(from,to)) continue;
        const range = rangeSnapshot(bars,from,to,interval);
        if (range) for (const key of ["val","poc","vah"] as const) {
          if (vp?.[key]?.visible!==false) guides.push({id,name:"≈ "+key.toUpperCase(),since,price:range[key],range});
        }
      }
    }
  }
  return guides;
}

/** Closest visible level per drawing. Never count multiple profile rows as separate sources.
 * Keep numeric anchors only, never drawing IDs, chart text or curves in the journal. */
export function drawingMatches(guides: Guide[], entry: number, leg?: Leg | null): DrawingMatch[] {
  if (!(entry > 0) || !Number.isFinite(entry)) return [];
  const near = leg ? evidence(guides,leg,entry) : guides.filter(g => Math.abs(g.price-entry)<=entry*.001);
  const byId = new Map<string,Guide>();
  for (const g of near) {
    const was = byId.get(g.id);
    if (!was || Math.abs(g.price-entry)<Math.abs(was.price-entry)) byId.set(g.id,g);
  }
  const said = new Set<string>();
  return [...byId.values()].sort((a,b)=>Math.abs(a.price-entry)-Math.abs(b.price-entry)).map(g=>{
    const since = g.range?.from ?? g.anchor ?? g.since;
    const until = g.range?.to ?? (g.anchor ? g.since : undefined);
    return { label:g.name, price:g.price, bps:10000*(g.price-entry)/entry, since, ...(until ? {until} : {}) };
  }).filter(m=>{
    // The same swing drawn twice is one drawing.
    const key = [m.label,m.price,m.since,m.until].join("|");
    return !said.has(key) && !!said.add(key);
  }).slice(0,5);
}

/** A decision-time reading only. A drawn fib alone cannot establish
 * whether a pullback was previously tested. The active leg can. */
export function setupSnapshot(entry:number, side:Direction, guides:Guide[],
  active?:{side:Direction;leg:Leg|null; mean?:number;range?:{poc:number;val:number;vah:number};higherTf?:string}
): SetupSnapshot | undefined {
  if (!(entry>0) || !Number.isFinite(entry)) return;
  const close=(p:number|undefined)=>p != null && Math.abs(entry-p)<=entry*.001;
  const selection=active?.side===side ? active : undefined;
  const leg=selection?.leg;
  const current=leg && (leg.state==="untested" || leg.state==="touched") ? leg : null;
  const candidates=current?.levels.filter(l=>close(l.price)).sort((a,b)=>Math.abs(entry-a.price)-Math.abs(entry-b.price)) ?? [];
  const level=candidates[0];
  const nearby=guides.filter(g=>close(g.price));
  const drawn=nearby.filter(g=>g.fib && ((g.fib.to>g.fib.from)===(side==="long")) && /^Fib \.(786|66|618)$/.test(g.name))
    .sort((a,b)=>Math.abs(entry-a.price)-Math.abs(entry-b.price))[0];
  const ratio = (level?.ratio ?? drawn?.name.slice(4) ?? null) as SetupSnapshot["ratio"];
  const avwap=close(selection?.mean) || nearby.some(g=>!!g.curve);
  const range=selection?.range;
  const profile=nearby.some(g=>!!g.range) || !!range && [range.val,range.poc,range.vah].some(close);
  const higherTf=level ? selection?.higherTf ?? null : null;
  const drawings = drawingMatches(nearby, entry, current);
  if (!ratio && !avwap && !profile && !drawings.length) return;
  return {ratio, ...(drawings.length ? { drawings } : {}), touch:level ? level.touch==null ? "untested" : "tested" : null, avwap, profile, higherTf};
}

export type Reaction = { side: Direction; index:number; t:number; guide:Guide; price:number; leg:Leg };
// Only a closed candle can confirm a reaction. For AVWAP compare each close with
// its own running value. Group overlapping drawings on the same wick as one move.
export function reactions(bars:Candle[], guides:Guide[], count=120) {
  const out:Reaction[] = [];
  if (!guides.length) return out;
  for (let i=bars.length-2;i>=Math.max(1,bars.length-1-count);i--) {
    const b = bars[i], prev = bars[i-1];
    const found = new Map<Direction,Reaction>();
    for (const guide of guides) {
      if (b.t <= guide.since) continue;
      const price = guide.curve ? guide.curve.get(b.t) : guide.price;
      const before = guide.curve ? guide.curve.get(prev.t) : guide.price;
      if (price==null || before==null || b.l>price || b.h<price) continue;
      const side = b.c>price && prev.c>before ? "long" : b.c<price && prev.c<before ? "short" : null;
      if (!side) continue;
      const prior = found.get(side);
      const wick = side==="long" ? b.l : b.h;
      if (prior && Math.abs(prior.price-wick)<=Math.abs(price-wick)) continue;
      const leg = prior?.leg ?? firstPullback(bars,i,side);
      if (leg) found.set(side,{side,index:i,t:b.t,guide,price,leg});
    }
    out.push(...found.values());
  }
  return out;
}

export function reactionReason(id:string, matches:Reaction[], choices:Reaction[], side?:Direction, origin?:number) {
  const fresh = choices.find(r=>r.guide.id===id);
  if (fresh) return fresh.side+" · fresh";
  const r=matches.find(x=>x.guide.id===id && (!side || side===x.side));
  if (!r) return matches.some(x=>x.guide.id===id) ? "Other direction" : "No qualifying close in 120 bars";
  if (r.t===origin) return "Selected move";
  if (r.leg.state==="invalidated") return "Origin broken";
  if (r.leg.state==="ambiguous") return "Same-bar sequence unclear";
  if (r.leg.state==="complete") return "Pullback ended";
  return r.leg.levels[0].touch!=null ? ".786 already tested" : "No fresh move";
}

export function evidence(guides:Guide[], leg:Leg, price:number) {
  return guides.filter(g => {
    // Redrawing this exact leg in either direction is not independent evidence.
    const f = g.fib;
    if (f && ((f.from===leg.from && f.to===leg.to) || (f.from===leg.to && f.to===leg.from))) return false;
    return Math.abs(g.price-price)<=price*.001;
  });
}

export function distanceToDeep(leg:Leg, side:Direction, last:number) {
  const level = leg.levels[0];
  if (!["untested","touched"].includes(leg.state) || level.touch!=null || !(level.price>0)) return null;
  const gap = (side==="long" ? last-level.price : level.price-last)/level.price;
  return gap>0 && Number.isFinite(gap) ? gap : null;
}

// The scan's candles may be the read before this one: one candle behind is still usable there.
export const scanFresh = (t:number, ms:number, now:number) => freshBar(t,ms,now) || freshBar(t,ms,now-ms);

export function freshBar(t:number, ms:number, now:number) {
  return ms>0 && t<=now && now<t+ms;
}

export function approach(leg:Leg, side:Direction, last:number, hits:string[]) {
  const gap = distanceToDeep(leg,side,last);
  return hits.length>0 && gap!=null && gap<=.0025;
}

/** Price has been at .786, also when one candle ran through it and the origin, which leaves the leg without a touch. */
export function reachedDeep(leg:Leg, side:Direction, last:Pick<Candle,"l"|"h">) {
  const {price,touch} = leg.levels[0];
  return touch!=null || leg.state==="invalidated" || (side==="long" ? last.l<=price : last.h>=price);
}

/** Saved rows once later candles made some unclear: those are dropped, or say so when the user had marked them. */
export function keepClear<T extends {id:string; result:string; grade?:string}>(kept:T[], unclear:Set<string>):T[] {
  return kept.flatMap(r=>!unclear.has(r.id) ? [r] : r.grade ? [{...r,result:"Unclear"}] : []);
}

export function reviewResult(leg:Leg) {
  const [deep,early] = leg.levels;
  if (early.touch==null || leg.state==="ambiguous") return null;
  if (deep.touch!=null) return ".786 tested";
  if (leg.state==="complete") return ".66 only";
  return leg.state==="invalidated" ? "Origin broken" : ".66 tested";
}

export function canNotify(bars:Candle[], leg:Leg, ms:number, tick:number, now:number) {
  const last = bars.at(-1);
  if (!last || !tick || tick>now || now-tick>30_000 || !freshBar(last.t,ms,now)) return false;
  const start = bars.findIndex(b=>b.t===leg.start);
  if (start<0) return false;
  // A missing bar may already have consumed the level.
  for (let i=start+1;i<bars.length;i++) if (bars[i].t!==bars[i-1].t+ms) return false;
  return true;
}
