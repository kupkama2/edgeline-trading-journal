import { fibPriceAt } from "./entry-context";
import { volumeProfile, type Bar } from "./indicators";
import { pivots } from "./terminal-inspection";

type Candle = Bar & { v?: number };
export type Direction = "long" | "short";
export type Anchor = { t: number; ms: number; interval: string };
export type Reference = Anchor & { price: number; source: string };
export type RangeLevels = { from: number; to: number; interval: string; poc: number; vah: number; val: number };

export function latestOrigin(bars: Candle[], side: Direction) {
  return pivots(bars).filter(p => p.high === (side === "short")).at(-1)?.t;
}

// A higher-timeframe reaction may contain several entry bars. Resolve to its
// actual low/high on the finer chart. Never silently substitute the first loaded bar.
export function originIndex(bars: Candle[], anchor: Anchor, ms: number, side: Direction) {
  if (ms > anchor.ms || anchor.ms % ms !== 0) return -1;
  const first = bars.findIndex(b => b.t === anchor.t);
  if (first < 0) return -1;
  let best = first;
  for (let i = first+1; i < bars.length && bars[i].t < anchor.t + anchor.ms; i++) {
    if (side === "long" ? bars[i].l < bars[best].l : bars[i].h > bars[best].h) best = i;
  }
  return best;
}

function hasVolume(bars: Candle[]) {
  return bars.length > 0 && bars.every(b => b.v != null && Number.isFinite(b.v) && b.v >= 0)
    && bars.some(b => b.v! > 0);
}

// A separate, frozen range. The drawing library can fetch finer bars, so
// this chart-bar estimate is explicitly distinguished from the user's drawing.
export function rangeSnapshot(bars: Candle[], first: number, last: number, interval: string): RangeLevels | null {
  const from = Math.min(first,last), to = Math.max(first,last);
  const selected = bars.filter(b => b.t >= from && b.t <= to);
  if (from === to || selected[0]?.t !== from || selected.at(-1)?.t !== to || !hasVolume(selected)) return null;
  const profile = volumeProfile(selected,500,0.65);
  if (!profile) return null;
  const {poc,vah,val} = profile;
  return {from,to,interval,poc,vah,val};
}

export function anchoredMean(bars: Candle[], from: number) {
  const i = bars.findIndex(b => b.t === from);
  if (i < 0 || !hasVolume(bars.slice(i))) return [];
  let pv = 0, volume = 0;
  const points: {t:number; v:number}[] = [];
  for (const b of bars.slice(i)) {
    volume += b.v!;
    pv += (b.h + b.l + b.c) / 3 * b.v!;
    if (volume > 0) points.push({t:b.t, v:pv/volume});
  }
  return points;
}

export type RetraceState = "forming" | "untested" | "touched" | "invalidated" | "ambiguous" | "complete";
export function firstPullback(bars: Candle[], index: number, side: Direction) {
  const start = bars[index];
  if (!start) return null;
  const long = side === "long";
  const tip = (b: Bar) => long ? b.h : b.l;
  const back = (b: Bar) => long ? b.l : b.h;
  const beyond = (a: number, b: number) => long ? a > b : a < b;
  const from = back(start);
  let end = start;
  let state = "forming" as RetraceState;
  let shallow: number | null = null, deep: number | null = null;
  const at = (ratio: number) => fibPriceAt({from, to:tip(end)},ratio);
  // A candle that made the new extreme and then closed through a level traded that level after the extreme.
  const extend = (b: Bar) => {
    end = b;
    state = "untested";
    if (beyond(b.c,at(.66))) return;
    shallow = b.t;
    state = "touched";
    if (!beyond(b.c,at(.786))) deep = b.t;
  };
  // Only a completed candle can extend the leg. The forming candle can
  // consume a level. Once .66 is reached the swing cannot reset on a later high.
  for (let i=index+1; i<bars.length; i++) {
    const b = bars[i];
    if (!beyond(back(b),from)) { state = "invalidated"; break; }
    const extendsLeg = beyond(tip(b),tip(end));
    if (shallow != null && extendsLeg) {
      // A single bar both clearing the tip and reaching .786 cannot prove a .66-only run.
      state = deep == null && !beyond(back(b),at(.786)) ? "ambiguous" : "complete";
      break;
    }
    if (end === start) {
      if (extendsLeg && i < bars.length-1) extend(b);
      continue;
    }
    if (shallow == null && extendsLeg) {
      if (!beyond(back(b),at(.66))) { state = "ambiguous"; break; }
      if (i < bars.length-1) extend(b);
      continue;
    }
    if (!beyond(back(b),at(.66))) {
      // A gap through a level is not evidence of a trade at that level.
      if (shallow == null && beyond(at(.66),tip(b))) { state = "ambiguous"; break; }
      shallow ??= b.t;
      state = "touched";
      if (!beyond(back(b),at(.786))) {
        if (deep == null && beyond(at(.786),tip(b))) { state = "ambiguous"; break; }
        deep ??= b.t;
      }
    }
  }
  return {state, from, to:tip(end), start:start.t, end:end.t,
    levels:[{ratio:".786",price:at(.786),touch:deep},{ratio:".66",price:at(.66),touch:shallow}]};
}

export function nearby(price: number, reference?: Reference, range?: RangeLevels, vwap?: number) {
  const levels: [string,number][] = [];
  if (reference) levels.push([reference.interval+" "+reference.source, reference.price]);
  if (range) levels.push(["VAL",range.val],["POC",range.poc],["VAH",range.vah]);
  if (vwap != null) levels.push(["AVWAP",vwap]);
  return levels.filter(([,p]) => Math.abs(p-price) <= price*0.001).map(([name]) => name);
}
