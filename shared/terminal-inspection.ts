import { fibPriceAt } from "./entry-context";
import { structureMAs, ema, type Bar } from "./indicators";
import { trendBand, ema200 } from "./propr";
import type { ContextLevel } from "./terminal-levels";

type Pivot = { high: boolean; price: number; t: number };

// The last bar may still be forming. Match Market Read with five finished neighbours on each side.
// An outside candle cannot tell us which extreme came first.
export function pivots(bars: Bar[]) {
  const turns: Pivot[] = [];
  for (let i = 5; i < bars.length - 6; i++) {
    const b = bars[i];
    let high = true, low = true;
    for (let j=i-5; j<=i+5; j++) {
      if (j === i) continue;
      if (j < i ? bars[j].h > b.h : bars[j].h >= b.h) high = false;
      if (j < i ? bars[j].l < b.l : bars[j].l <= b.l) low = false;
    }
    if (high === low) continue;
    const price = high ? b.h : b.l;
    const prev = turns.at(-1);
    if (prev?.high === high) {
      if (high ? price < prev.price : price > prev.price) continue;
      turns.pop();
    }
    turns.push({ high, price, t: b.t });
  }
  return turns;
}

export function structureRead(bars: Bar[], lower?: Bar[] | null) {
  const turns = pivots(bars);
  const close = bars.at(-2)?.c;
  if (close == null) return "";
  const parts: string[] = [];
  for (const high of [true,false]) {
    const pair = turns.filter(p => p.high === high).slice(-2);
    const last = pair.at(-1)?.price;
    if (last == null) continue;
    if (pair.length === 2) parts.push((last === pair[0].price ? "=" : last > pair[0].price ? "H" : "L") + (high ? "H" : "L"));
    if (high ? close > last : close < last) parts.push(high ? "break ↑" : "break ↓");
  }
  const closes = bars.slice(0,-1).map(b => b.c);
  const edge = (values: number[]) => {
    const hi = trendBand(values,"above"), lo = trendBand(values,"below");
    if (hi == null || lo == null) return null;
    return values.at(-1)! > hi ? 1 : values.at(-1)! < lo ? -1 : 0;
  };
  const dir = edge(closes), prev = edge(closes.slice(0,-1));
  if (dir != null && prev != null) {
    if (!dir) parts.push(prev ? "band lost" : "inside band");
    else if (dir === prev) parts.push("held " + (dir > 0 ? "↑" : "↓"));
    else {
      if (!lower) {
        parts.push(dir > 0 ? "close above band" : "close below band");
        return parts.join(" · ");
      }
      const small = lower.slice(0,-1).map(b => b.c);
      const avg = ema200(small);
      const confirmed = avg != null && (small.at(-1)! - avg) * dir > 0;
      parts.push((dir > 0 ? "↑ " : "↓ ") + (confirmed ? "reclaim confirmed" : "reclaim pending"));
    }
  }
  return parts.join(" · ");
}

export type Lens = "Trend" | "Fib" | "Overlap" | "Clean";
export function inspectSwing(bars: Bar[], coach: ContextLevel[], side?: "long" | "short", entry?: number) {
  const turns = pivots(bars);
  // A long faces the retracement of a fall, a short the retracement of a rise.
  const end = side ? turns.filter(p => p.high === (side === "short")).at(-1) : turns.at(-1);
  const start = end && turns[turns.indexOf(end)-1];
  const mark = bars.at(-1)?.c;
  if (!start || !end || !mark || (start.price - end.price) * (start.high ? 1 : -1) <= 0) return null;
  const leg = { from: start.price, to: end.price };
  const at = (r: number) => fibPriceAt(leg,r);
  const color = start.high ? "#2962FF" : "#FF9800";
  const line = (price: number, priceHigh: number | null, fade: number): ContextLevel => ({
    price, priceHigh, fade, title: "", color, dashed: false, dotted: false,
    zone: priceHigh != null, box: false, src: "inspection", from: start.t,
  });
  const lines = [0.382,0.618,0.66,0.7275,0.757,0.786].map(r => line(at(r),null,r === 0.618 || r === 0.786 ? 0.95 : 0.45));
  const closes = bars.map(b => b.c);
  const averages = [13,25,32].map(n => ({ price: ema(closes,n).at(-1)!, name: "EMA " + n }));
  const ma = structureMAs(bars,null).at(-1)!;
  averages.push({price: ma.ma100,name: "MA 100"}, {price: ma.ma200,name: "MA 200"}, {price: ma.ma300,name: "MA 300"});
  const zones = [[0.618,0.66],[0.7275,0.786]].map(([a,b]) => {
    const lo = Math.min(at(a),at(b)), hi = Math.max(at(a),at(b));
    const hits = averages.filter(v => v.price >= lo && v.price <= hi);
    const sources = coach.filter(l => !l.earlier && Math.max(l.price,l.priceHigh ?? l.price) >= lo && Math.min(l.price,l.priceHigh ?? l.price) <= hi);
    const names = [...new Set([...hits.map(h => h.name),...sources.map(l => l.src)])];
    const distance = (p: number) => 100 * (Math.max(lo-p,p-hi,0)) / p;
    const ahead = start.high ? hi >= mark : lo <= mark;
    return { shade: line(lo,hi,1), names, ahead, gap: distance(mark), inside: entry != null && entry >= lo && entry <= hi };
  });
  const next = zones.filter(z => z.ahead).sort((a,b) => a.gap-b.gap)[0];
  const label = start.high ? "Resistance" : "Support";
  const cue = zones.some(z => z.inside) ? "Entry inside " + label.toLowerCase()
    : !next ? label + " passed" : !next.gap ? "Inside " + label.toLowerCase() : label + " " + next.gap.toFixed(2) + "% away";
  return { lines: [...lines,...zones.map(z => z.shade)], zones, cue, start, end };
}
