/** A row of Home: an open or waiting trade, and how a chart draws it, there and on the Terminal. */
import { downColor, upColor } from "./chart-theme";
import { homePosition } from "./home-position";
import { gapOn, placeName } from "./one-trade";
import type { ChartLevel } from "@/components/call-sheet/call-chart";
import type { Opener } from "@shared/opened-by";
import type { Venue } from "./open-risk";
import type { ManagedPosition } from "./propr-position";
import type { DeskPick, TradeView } from "./terminal-trade";

export type Row = { /** Whose money it is, and where. */ venue?: Venue; /** A coach's trade with his own money. */ copied?: boolean; /** What it was sent to risk: its 1R. */ unit?: number; /** What closing it costs, as a share of what it is worth. */ fee?: number; /** Its price is not of now. */ old?: boolean; /** Of its places, the one whose result and prices it shows. */ lead?: string; /** The Terminal's own trade it is. */ desk?: DeskPick; refs?: string[]; /** Who opened it, as its own account tells; not said: the owner. */ by?: Opener[]; places?: Row[]; management?: ManagedPosition; liveRisk?:number|null; initialRisk?:number; guarded?: boolean; extraTargets?: number[]; average?: number; entries?: Row[]; multiplier?: number; tradeId?: string; groupId?: string; gap?: number; parent?: string; exits?: Row[]; pending?: boolean; ticker?: string; coin?: string; short?: boolean; entry?: number | null; r?: number | null; stop?: number | null; target?: number | null; key: string; market: string; side: string; source: string; price: number | null; size: number | null; href: string; pnl?: number | null; mark?: number; kind?: string };
export const orderName = (kind = "order") => kind.includes("limit") ? "Limit" : kind[0].toUpperCase() + kind.slice(1);
/** The row in its chart's prices: a coach quotes the future, a gap away from the market the trade is in. */
export const onChart = <R extends Row>(r: R): R => {
  if (!r.gap) return r;
  const at = <T,>(v: T) => typeof v === "number" ? v + r.gap! : v;
  return { ...r, average: at(r.average), price: at(r.price), entry: at(r.entry), stop: at(r.stop), target: at(r.target) };
};
export const isStop = (kind?: string) => !!kind?.includes("stop");
const refsOf = (r: Row) => (r.places ?? r.entries ?? [r]).flatMap(p => p.refs ?? []);
/** The journal's trades in it, by which the call each was sent from is known. */
export const journalIds = (r: Row): number[] => Array.from(new Set((r.places ?? [r]).flatMap(p => p.entries ?? [p]).flatMap(p => [...(p.refs ?? []).flatMap(x => /^journal:\d+$/.test(x) ? [Number(x.slice(8))] : []), ...(p.desk?.id != null ? [p.desk.id] : [])])));
/** The lines of a trade on one account, in the chart's prices. */
function linesOf(r: Row, orders: boolean): ChartLevel[] {
  const c = onChart(r);
  return [
    ...(r.entries ?? [r]).map(e => onChart({ ...e, gap: r.gap })).flatMap((e,i) => e.price == null ? [] : [{price:e.price, title:(r.entries?.length ?? 0) > 1 ? "Entry " + (i+1) : "Entry", color:"#94a3b8", keep:true}]),
    ...(r.extraTargets ?? []).map((price,i) => ({price, title:"TP " + (i+2), color:upColor(), keep:true})),
    ...(r.exits ?? []).filter(e => e.price !== r.stop && e.price !== r.target && e.price != null).map(e => ({price:e.price! + (r.gap ?? 0), title:orderName(e.kind), color:isStop(e.kind) ? downColor() : upColor(), keep:true})),
    ...(c.stop == null || (orders && c.price === c.stop) ? [] : [{price:c.stop, title:"SL", color:downColor(), keep:true}]),
    ...(c.target == null || (orders && c.price === c.target) ? [] : [{price:c.target, title:"TP", color:upColor(), keep:true}]),
  ];
}
/** The accounts in as few words as tell them apart: a line's label has little room. */
function namesOf(places: Row[]): string[] {
  const short = places.map(p => placeName(p.source).replace(/^Hyperliquid Coaches$/, "Coaches"));
  const names = short.map((x, i) => (short.indexOf(x) === short.lastIndexOf(x) ? x : places[i].source));
  return names.map((x, i) => (names.indexOf(x) === names.lastIndexOf(x) ? x : `${x} ${names.slice(0, i + 1).filter(y => y === x).length}`));
}
/** Every account's own lines, each named by its accounts; what is the same on all of them needs no name. */
function linesPerPlace(places: Row[], orders: boolean): ChartLevel[] {
  const lines: (ChartLevel & { on: string[] })[] = [];
  const names = namesOf(places);
  places.forEach((p, i) => {
    const its = linesOf(p, orders);
    // A stop moved to the entry is one line, not two on top of each other.
    const even = its.find(l => l.title === "SL" && its.some(e => e.title === "Entry" && e.price === l.price));
    for (const l of its) {
      if (even && l.title === "Entry") continue;
      const title = l === even ? "Entry · BE" : l.title;
      const same = lines.find(x => x.title === title && Math.abs(x.price - l.price) <= Math.abs(l.price) * 1e-4);
      if (same) same.on.push(names[i]);
      else lines.push({ ...l, title, on: [names[i]] });
    }
  });
  return lines.map(({ on, ...l }) => (new Set(on).size === places.length ? l : { ...l, title: `${l.title} · ${Array.from(new Set(on)).join(" + ")}` }));
}
/** The row as a chart draws it, here and on the Terminal. */
export function tradeView(r: Row, orders: boolean): TradeView {
  const c = onChart(r);
  const box = homePosition(c, orders);
  const places = r.places?.map(p => ({ ...p, gap: gapOn(p, r) }));
  const lead = r.places?.find(p => p.key === r.lead) ?? r;
  return {
    key: r.key, refs: refsOf(r), market: r.market, gap: r.gap,
    parts: (places ?? r.entries ?? [r]).map(onChart).flatMap(p => p.price == null ? [] : [{ entry:p.price, stop:p.stop ?? null }]),
    side: r.side === "buy" ? "long" : r.side === "sell" ? "short" : r.side, source: r.source, r: r.r,
    position: box && lead.initialRisk && lead.size ? {...box, riskUnit:lead.initialRisk/lead.size} : box,
    levels: places ? linesPerPlace(places, orders) : linesOf(r, orders),
  };
}
/** One that is over: from its entry to its exit. When it began is not always known: then only its prices are lines. */
export function closedView(r: Row & { opened?: number; closed: number }): Pick<TradeView, "position" | "levels"> {
  const c = onChart(r);
  const exit = c.mark == null ? null : c.mark + (r.gap ?? 0);
  const box = c.price != null && c.opened != null;
  return {
    position: box ? { from: Math.floor(c.opened! / 1000), to: Math.floor(c.closed / 1000), entry: c.price!, stop: c.stop ?? null, target: c.target ?? null } : null,
    levels: [
      ...(box || c.price == null ? [] : [{ price: c.price, title: "Entry", color: "#94a3b8", keep: true }]),
      ...(exit == null ? [] : [{ price: exit, title: "Exit", color: (r.pnl ?? 0) < 0 ? downColor() : upColor(), keep: true }]),
    ],
  };
}

/** The row in the prices of the chart it was opened on. An order waits under its own market, and its position is named by the coach's future, a gap away. */
function pricedAs(r: Row, was: Pick<TradeView, "market" | "gap">): Row {
  if (was.market == null || r.market === was.market) return r;
  const as = (x: Row): Row => ({ ...x, market: was.market!, gap: was.gap });
  return { ...as(r), places: r.places?.map(as), entries: r.entries?.map(as) };
}

/**
 * A trade opened earlier, as it stands now: by its row, or by its own name where the row became another, as when it
 * filled. `stale` when an account it is on did not answer.
 */
export function viewOf(was: Pick<TradeView, "key" | "refs" | "market" | "gap">, open: Row[], waiting: Row[], issues: string[]): TradeView | null {
  const named = (r: Row) => refsOf(r).some(x => was.refs?.includes(x));
  const find = (is: (r: Row) => boolean) => {
    const on = open.find(is);
    return on ? { row: on, waits: false } : { row: waiting.find(is), waits: true };
  };
  const byKey = find(r => r.key === was.key);
  const { row, waits } = byKey.row ? byKey : find(named);
  if (!row) return null;
  const stale = (row.places ?? [row]).some(p => issues.some(i => p.source.startsWith(i) || p.source.endsWith(i)));
  return { ...tradeView(pricedAs(row, was), waits), stale };
}
