/** A row of Home: an open or waiting trade, and how a chart draws it, there and on the Terminal. */
import { downColor, upColor } from "./chart-theme";
import { accountsOf, onAccount } from "./trade-list";
import { homePosition } from "./home-position";
import type { ManagedPosition } from "./propr-position";
import type { DeskPick, TradeView } from "./terminal-trade";

export type Row = { /** The Terminal's own trade it is. */ desk?: DeskPick; levelsDiffer?: boolean; refs?: string[]; places?: Row[]; management?: ManagedPosition; liveRisk?:number|null; initialRisk?:number; guarded?: boolean; extraTargets?: number[]; average?: number; entries?: Row[]; multiplier?: number; tradeId?: string; groupId?: string; gap?: number; parent?: string; exits?: Row[]; pending?: boolean; ticker?: string; coin?: string; short?: boolean; entry?: number | null; r?: number | null; stop?: number | null; target?: number | null; key: string; market: string; side: string; source: string; price: number | null; size: number | null; href: string; pnl?: number | null; mark?: number; kind?: string };
export const orderName = (kind = "order") => kind.includes("limit") ? "Limit" : kind[0].toUpperCase() + kind.slice(1);
/** The row in its chart's prices: a coach quotes the future, a gap away from the market the trade is in. */
export const onChart = <R extends Row>(r: R): R => {
  if (!r.gap) return r;
  const at = <T,>(v: T) => typeof v === "number" ? v + r.gap! : v;
  return { ...r, average: at(r.average), price: at(r.price), entry: at(r.entry), stop: at(r.stop), target: at(r.target) };
};
export const isStop = (kind?: string) => !!kind?.includes("stop");
const legs = (r: Row) => (r.places ?? [r]).flatMap(p => p.entries ?? [p]);
const refsOf = (r: Row) => Array.from(new Set(legs(r).flatMap(p => p.refs ?? [])));
export function coachRefs(r: Row) {
  const refs = refsOf(r);
  const journals = refs.flatMap(x => /^journal:\d+$/.test(x) ? [Number(x.slice(8))] : []);
  return {
    journalIds: Array.from(new Set([...journals, ...legs(r).flatMap(p => p.desk?.id ?? [])])),
    proprIds: refs.filter(id => !/^(?:me|lv|journal|ownit):/.test(id)),
  };
}
/** The row as a chart draws it, here and on the Terminal. */
export function tradeView(r: Row, orders: boolean): TradeView {
  const c = onChart(r);
  const box = homePosition(c, orders);
  return {
    key: r.key, scope: accountsOf(r).length === 1 ? accountsOf(r)[0] : undefined, refs: refsOf(r), market: r.market, gap: r.gap,
    parts: (r.places ?? r.entries ?? [r]).map(onChart).flatMap(p => p.price == null ? [] : [{ entry:p.price, stop:p.stop ?? null }]),
    side: r.side === "buy" ? "long" : r.side === "sell" ? "short" : r.side, source: r.source, r: r.r,
    position: box && r.initialRisk && r.size ? {...box, riskUnit:r.initialRisk/r.size} : box,
    levels: [
      ...(r.entries ?? [r]).map(onChart).flatMap((e,i) => e.price == null ? [] : [{price:e.price, title:(r.entries?.length ?? 0) > 1 ? "Entry " + (i+1) : "Entry", color:"#94a3b8", keep:true}]),
      ...(r.levelsDiffer ? r.places ?? [] : []).map(onChart).flatMap(p => [
        ...(r.stop == null && p.stop != null ? [{price:p.stop, title:accountsOf(p)[0]+" SL", color:downColor(), keep:true}] : []),
        ...(r.target == null && p.target != null ? [{price:p.target, title:accountsOf(p)[0]+" TP", color:upColor(), keep:true}] : []),
      ]),
      ...(r.extraTargets ?? []).map((price,i) => ({price, title:"TP " + (i+2), color:upColor(), keep:true})),
      ...(r.exits ?? []).filter(e => e.price !== r.stop && e.price !== r.target && e.price != null).map(e => ({price:e.price! + (r.gap ?? 0), title:orderName(e.kind), color:isStop(e.kind) ? downColor() : upColor(), keep:true})),
      ...(c.stop == null || (orders && c.price === c.stop) ? [] : [{price:c.stop, title:"SL", color:downColor(), keep:true}]),
      ...(c.target == null || (orders && c.price === c.target) ? [] : [{price:c.target, title:"TP", color:upColor(), keep:true}]),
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
export function viewOf(was: Pick<TradeView, "key" | "refs" | "market" | "gap" | "scope">, open: Row[], waiting: Row[], issues: string[]): TradeView | null {
  if (was.scope) {
    open = onAccount(open, was.scope);
    waiting = onAccount(waiting, was.scope);
  }
  const named = (r: Row) => refsOf(r).some(x => was.refs?.includes(x));
  const find = (is: (r: Row) => boolean) => {
    const on = open.find(is);
    return on ? { row: on, waits: false } : { row: waiting.find(is), waits: true };
  };
  const byKey = find(r => r.key === was.key);
  const { row, waits } = byKey.row ? byKey : find(named);
  if (!row) return null;
  const stale = (row.places ?? [row]).some(p => issues.some(i => p.source.startsWith(i) || p.source.endsWith(i)));
  return { ...tradeView(pricedAs(row, was), waits), scope: was.scope, stale };
}
