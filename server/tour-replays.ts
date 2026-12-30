import type { Express } from "express";
import type { CandleDoc } from "@shared/call-sheet";
import type { CoachTrade } from "@shared/call-sheet-view";
import { ownOf } from "@shared/call-sheet-trades";
import type { PilotDoc, PilotPos } from "@shared/pilot";
import type { Bar } from "@shared/indicators";
import { readTimeframe } from "@shared/market-read";
import { callSheetStore } from "./storage";
import { sql } from "./db";

// Public, so the response is constructed field by field from closed *paper*
// positions only. Neither a request parameter nor a Host header selects data.
// Not every market the Pilot trades: only where the market alone says nothing of who called it.
const allowed = new Set("BTC ETH SOL HYPE DOGE LINK AVAX XRP SUI BNB ADA LTC BCH INJ PUMP TRUMP SPX YM QQQ DXY XAU XAG GOLD SILVER WTI EURUSD USDJPY GBPUSD NVDA AAPL TSLA GOOGL META AMD AMZN SNDK MSFT INTC".split(" "));
const delay = 72 * 3600;
const maxExamples = 8;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const validTime = (v: unknown): v is number => positive(v) && Number.isSafeInteger(v);
const parse = <T>(s?: string): T | null => {
  try { return s ? JSON.parse(s) : null; } catch { return null; }
};

function settled(p: PilotPos, cutoff: number): p is PilotPos & Required<Pick<PilotPos,"filledAt"|"closedAt"|"r"|"how">> {
  return !!p && p.state === "done" && p.left === 0 && !p.strategy && typeof p.id === "string" && !!p.id && !p.id.startsWith("lv:") &&
    typeof p.source === "string" && !!p.source && allowed.has(p.instrument) &&
    (p.side === "long" || p.side === "short") && (p.tier === 1 || p.tier === 2) &&
    (p.how === "stop" || p.how === "target" || p.how === "coach" || p.how === "time") &&
    validTime(p.filledAt) && validTime(p.closedAt) && p.filledAt <= p.closedAt && p.closedAt <= cutoff &&
    positive(p.entry) && positive(p.stop0) && (p.side === "long" ? p.stop0 < p.entry : p.stop0 > p.entry) &&
    typeof p.r === "number" && Number.isFinite(p.r) && Math.abs(p.r) <= 100;
}

function aggregate(bars: Bar[], seconds: number) {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = Math.floor(b.t / seconds) * seconds;
    const prev = out.at(-1);
    if (!prev || prev.t !== t) out.push({...b,t});
    else { prev.h=Math.max(prev.h,b.h); prev.l=Math.min(prev.l,b.l); prev.c=b.c; }
  }
  return out;
}

// Pilot reads five-minute bars. Recompute Market Read strictly before the fill.
// Only release a short, rounded window in units of initial risk, with no dates,
// precise entry, raw prices, account amounts, source text or identifiers.
function windowFor(doc: CandleDoc | null, fill: number, close: number, unit: (price:number)=>number) {
  if (!doc || doc.tf !== 300 || !validTime(doc.fetchedAt) || doc.line || ![doc.t,doc.o,doc.h,doc.l,doc.c].every(Array.isArray)) return null;
  const start = doc.t.indexOf(fill);
  const end = doc.t.findLastIndex(t => t <= close);
  const through = doc.fetchedAt - (doc.src === "yahoo" ? 900 : 0);
  if (start < 24 || end < start || close - doc.t[end] >= 300 || doc.t[end] + 300 > through) return null;
  const bars: Bar[] = [];
  for (let i=Math.max(0,start-1500);i<=end;i++) {
    const t=doc.t[i], o=doc.o![i], h=doc.h![i], l=doc.l![i], c=doc.c[i];
    if (!validTime(t) || t % 300 || (bars.length && t <= bars.at(-1)!.t) || ![o,h,l,c].every(positive) ||
        h < Math.max(o,c) || l > Math.min(o,c)) return null;
    // Never splice two sessions into a continuous replay. An earlier gap
    // shortens the indicator history, one in the trade removes the chart.
    if (bars.length && t !== bars.at(-1)!.t + 300) {
      if (i >= start) return null;
      bars.length = 0;
    }
    bars.push({t,o,h,l,c});
  }
  const before = bars.filter(b=>b.t+300<=fill);
  if (before.length < 24) return null;
  const reads = [5,15,60].flatMap(minutes=>{
    const span = minutes*60;
    const completed = aggregate(before,span).filter(b=>b.t>=before[0].t && b.t+span<=fill);
    const read = readTimeframe(completed);
    if (!read || !Number.isFinite(read.score)) return [];
    const levels = [read.track.e13,read.track.e25,read.track.e32].map(unit);
    if (!levels.every(v=>Number.isFinite(v) && Math.abs(v)<=100)) return [];
    return [{minutes,score:Math.round(read.score),levels}];
  });
  const during = bars.filter(b=>b.t>=fill);
  // Group from the fill, never merging a pre-entry candle into the position.
  const group = Math.ceil(during.length/68);
  const after = aggregate(during.map(b=>({...b,t:b.t-fill})),group*300);
  if (after.length > 100) return null;
  const points = [...before.slice(-32), ...after].map(b=>[b.o,b.h,b.l,b.c].map(unit));
  if (!points.every(row=>row.every(v=>Number.isFinite(v) && Math.abs(v)<=100))) return null;
  return {points,entryIndex:Math.min(32,before.length),minutes:group*5,reads};
}

type Source = { trade: CoachTrade; updatedAt: string };
export function publicReplay(p: PilotPos, source: Source | undefined, candles: CandleDoc | null, now: number) {
  const cutoff = Math.floor(now/1000)-delay;
  if (!source || !settled(p,cutoff)) return null;
  const t = source.trade;
  if (!t || (t.id != null && t.id !== p.id) || t.source !== p.source || t.instrument !== p.instrument || (t.side ?? t.direction) !== p.side ||
      !["win","loss","be","closed"].includes(t.status) || t.keptOpen || t.filledBy === "you" || t.closedBy === "reader" ||
      t.manual) return null;
  const own = ownOf(t);
  if (own.running || own.filledAt || own.editedAt || own.entry != null || own.stop != null || own.target != null || own.cond) return null;
  const closed = Date.parse(t.closedAt || source.updatedAt)/1000;
  if (!Number.isFinite(closed) || closed<=0 || closed>cutoff) return null;
  const risk = Math.abs(p.entry-p.stop0);
  const unit = (value:number) => Math.round((value-p.entry)/risk*20)/20;
  const target = positive(p.target) ? unit(p.target) : null;
  const exit = positive(p.exit) ? unit(p.exit) : null;
  return {
    symbol:p.instrument, side:p.side, inferred:p.tier === 2, chase:p.chased === true,
    reason:p.how, net:Math.round(p.r*100)/100,
    target:target != null && Math.abs(target)<=100 ? target : null,
    exit:exit != null && Math.abs(exit)<=100 ? exit : null,
    chart:windowFor(candles?.instrument === p.instrument ? candles : null,p.filledAt,p.closedAt,unit),
  };
}

export async function tourReplays(now = Date.now()) {
  const pilot = parse<PilotDoc>((await callSheetStore.get("meta","pilot",true))?.body);
  if (!Array.isArray(pilot?.positions)) return [];
  const eligible = pilot.positions.filter(p=>settled(p,Math.floor(now/1000)-delay))
    .sort((a,b)=>b.closedAt!-a.closedAt!).slice(0,64);
  if (!eligible.length) return [];
  const ids = [...new Set(eligible.map(p=>p.id))];
  const docs = await sql<{id:string;body:string;updated_at:string}[]>`
    SELECT id,body,updated_at FROM call_sheet_docs WHERE collection = 'trades' AND id IN ${sql(ids)}`;
  const sources = new Map<string,Source>();
  for (const doc of docs) {
    const trade = parse<CoachTrade>(doc.body);
    if (trade) sources.set(doc.id,{trade,updatedAt:doc.updated_at});
  }
  const recent = eligible.filter(p=>publicReplay(p,sources.get(p.id),null,now)).slice(0,maxExamples);
  if (!recent.length) return [];
  const symbols = [...new Set(recent.map(p=>p.instrument))];
  const bodies = await callSheetStore.candleBodies(symbols.map(s=>s+"@5m"));
  const prices = new Map(symbols.map(s=>[s,parse<CandleDoc>(bodies.get(s+"@5m"))]));
  // By market: their order doesn't say when each was.
  return recent.flatMap(p=>publicReplay(p,sources.get(p.id),prices.get(p.instrument)??null,now) ?? [])
    .sort((a,b)=>a.symbol.localeCompare(b.symbol) || b.net-a.net);
}

export function registerTourReplays(app: Express, demoEnabled: ()=>boolean, load=tourReplays) {
  let cached: {until:number; result:ReturnType<typeof tourReplays>} | undefined;
  app.get("/tour/replays.json",async (req,res)=>{
    // On since the owner said so (30 Dec 2026), without anything of whose call it was.
    const enabled = process.env.TOUR_REPLAYS !== "off";
    res.setHeader("Cache-Control","no-store");
    if (!demoEnabled() || !enabled || Object.keys(req.query).length) return res.sendStatus(404);
    const now = Date.now();
    // One fixed snapshot, including on simultaneous requests or a failed read.
    if (!cached || now>=cached.until) {
      cached={until:now+15*60_000,result:load(now).catch(()=>[])};
    }
    res.json({examples:await cached.result});
  });
}
