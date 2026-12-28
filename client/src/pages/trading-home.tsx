import { waitingPlans, stopRisk, waitingSetId } from "@/lib/waiting-plans";
import { usePositionBars, warmRow } from "@/lib/position-bars";
import { TradeExpansion } from "@/components/trade-expansion";
import { groupExits } from "@/lib/group-exits";
import { tradeGrid } from "@/components/trade-line";
import { homePosition } from "@/lib/home-position";
import { currentStop } from "@shared/stops";
import { positionLedger } from "@shared/fills";
import { lazy, Suspense, useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, BookOpen, ChartCandlestick, Plus } from "lucide-react";
import { HEALTH_LABELS, journalHealth } from "@shared/health";
import { useAccountSettings, useAllTrades, useMarks, useTrades } from "@/lib/data";
import { useOrderMids } from "@/lib/order-mids";
import { tickerUrl, type Ticker, useTerminalStatus, useTerminalTrades, type Book } from "@/lib/terminal";
import { usePublicMode } from "@/lib/public-mode";
import { statTrades } from "@/lib/stat-trades";
import { aggregate, positionQty, fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { distance } from "@/lib/price-range";
import { SymbolIcon } from "@/components/symbol-icon";
import { standingOf } from "@shared/marks";
import { downColor, upColor } from "@/lib/chart-theme";
import { parseTerminalRef, rAt } from "@shared/terminal";
import { isReviewed } from "@shared/review";
import { isHand, type Desk } from "@shared/propr-desk";
import { PROPR_DESK, PROPR_LIVE } from "@/components/propr-act";
import { livePart } from "@shared/propr-live";
import { deskRisk, managedPosition, riskText, type ManagedPosition } from "@/lib/propr-position";
import { handTrade, type TradeView } from "@/lib/terminal-trade";
import type { LiveData } from "@/components/call-sheet/propr";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));
type Row = { management?: ManagedPosition; liveRisk?:number|null; initialRisk?:number; guarded?: boolean; extraTargets?: number[]; average?: number; entries?: Row[]; multiplier?: number; tradeId?: string; groupId?: string; gap?: number; parent?: string; exits?: Row[]; pending?: boolean; ticker?: string; coin?: string; short?: boolean; entry?: number | null; r?: number | null; stop?: number | null; target?: number | null; key: string; market: string; side: string; source: string; price: number | null; size: number | null; href: string; pnl?: number | null; mark?: number; kind?: string };
const number = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { maximumSignificantDigits: 8 });
const orderName = (kind = "order") => kind.includes("limit") ? "Limit" : kind[0].toUpperCase() + kind.slice(1);
/** The row in its chart's prices: a coach quotes the future, a gap away from the market the trade is in. */
const onChart = <R extends Row>(r: R): R => {
  if (!r.gap) return r;
  const at = <T,>(v: T) => typeof v === "number" ? v + r.gap! : v;
  return { ...r, average: at(r.average), price: at(r.price), entry: at(r.entry), stop: at(r.stop), target: at(r.target) };
};
const isStop = (kind?: string) => !!kind?.includes("stop");
/** The row as a chart draws it, here and on the Terminal. */
function tradeView(r: Row, orders: boolean): TradeView {
  const c = onChart(r);
  const box = homePosition(c, orders);
  return {
    key: r.key, side: r.side === "buy" ? "long" : r.side === "sell" ? "short" : r.side, source: r.source, r: r.r,
    position: box && r.initialRisk && r.size ? {...box, riskUnit:r.initialRisk/r.size} : box,
    levels: [
      ...(r.entries ?? [r]).map(onChart).flatMap((e,i) => e.price == null ? [] : [{price:e.price, title:(r.entries?.length ?? 0) > 1 ? "Entry " + (i+1) : "Entry", color:"#94a3b8", keep:true}]),
      ...(r.extraTargets ?? []).map((price,i) => ({price, title:"TP " + (i+2), color:upColor(), keep:true})),
      ...(r.exits ?? []).filter(e => e.price !== r.stop && e.price !== r.target && e.price != null).map(e => ({price:e.price! + (r.gap ?? 0), title:orderName(e.kind), color:isStop(e.kind) ? downColor() : upColor(), keep:true})),
      ...(c.stop == null || (orders && c.price === c.stop) ? [] : [{price:c.stop, title:"SL", color:downColor(), keep:true}]),
      ...(c.target == null || (orders && c.price === c.target) ? [] : [{price:c.target, title:"TP", color:upColor(), keep:true}]),
    ],
  };
}
/** In hedge mode an order against its own side can only close, and is sent without saying so. */
const closes = (o: Book["orders"][number]) => o.closePosition || o.reduceOnly || o.positionSide !== "BOTH";
const tone = (v?: number | null) => !v ? "" : v > 0 ? "text-gain" : "text-loss";
const marketLink = (symbol: string, account: string, side: string) =>
  "/terminal/" + [symbol, account, side].map(encodeURIComponent).join("/");
const panel = "min-w-0 overflow-hidden rounded-xl border border-card-border bg-card";
const title = "px-4 py-3 text-sm font-semibold";
const link = "inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-secondary";

/** An open trade without a stop says so in red. Nothing is claimed while a source is missing or loading, for an order not yet filled, or with a trailing stop on. */
function Risk({ row: r, partial }: { row: Row; partial: boolean }) {
  const risk = r.liveRisk === undefined ? stopRisk(r) : r.liveRisk;
  if (risk == null) return !r.stop && !r.entries && !r.guarded && !partial ? <span className="text-loss">No stop</span> : <>—</>;
  return <>{riskText(risk)}</>;
}

function BookRows({ rows, orders, loading, partial, open }: { rows: Row[]; orders?: boolean; loading: boolean; partial: boolean; /** The Terminal, for who has it. */ open?: { binance: boolean } }) {
  const [, navigate] = useLocation();
  const name = orders ? "Waiting to fill" : "Open trades";
  const [picked, setPicked] = useState<string>();
  const layout = tradeGrid;
  return (
    <section className={panel} aria-label={name}>
      <div className="flex items-center justify-between">
        <h2 className={title}>{name} <span className="ml-1 font-normal text-muted-foreground">{loading ? "…" : rows.length}</span></h2>
        {!!rows.length && <span className="mr-5 hidden text-[11px] text-muted-foreground sm:inline">● Now　│ Entry</span>}
      </div>
      {!rows.length ? (
        <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">
          {loading ? "Checking accounts…" : partial ? "No entries from available accounts." : orders ? "No trades waiting to fill." : "No open positions."}
        </p>
      ) : (
        <>
          <div className={`${layout} bg-secondary/40 py-2 text-xs text-muted-foreground`}>
            <span className="text-left">Market</span>

            <span className="text-center max-sm:hidden">Stop · Entry · Target</span>
            <span>{orders ? "To entry" : "P&L / R"}</span>
            <span title="Estimated loss from entry to stop before costs, assuming full fills">Risk</span>
          </div>
          <div className="divide-y divide-border/60">
            {rows.map((r) => {
              const active = picked === r.key;
              const c = onChart(r);
              const view = active ? tradeView(r, !!orders) : null;
              const box = view?.position;
              const size = r.entries ? r.entries.every(e => e.size != null) ? r.entries.reduce((n, e) => n + e.size!, 0) : null : r.size;
              return (
                <div key={r.key}>
                  <button type="button" onPointerEnter={() => warmRow(c, !!orders)} onFocus={() => warmRow(c, !!orders)} aria-expanded={active} onClick={() => setPicked(active ? undefined : r.key)}
                    className={`${layout} py-2.5 text-xs tabular-nums hover:bg-secondary/40 sm:text-sm ${active ? "bg-secondary/50" : ""}`}>
                    <span className="flex items-center gap-1 text-left">
                      <SymbolIcon symbol={r.market} size={25}/>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-x-2">
                          <b className="truncate">{r.market}</b>
                          <span className={`text-xs capitalize ${r.side === "long" || r.side === "buy" ? "text-gain" : "text-loss"}`}>{r.side}</span>
                          <ChartCandlestick size={14} className="hidden text-muted-foreground sm:block"/>
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {r.source.startsWith("Propr") ? <><span className="sm:hidden">Propr</span><span className="max-sm:hidden">{r.source}</span></> : r.source.endsWith("Testnet") ? "Testnet" : "Personal"}
                        </span>
                      </span>
                    </span>
                    <span className="min-w-0 max-sm:order-last max-sm:col-span-full">
                      <TradeRange entry={r.price} mark={r.mark} stop={r.stop} target={r.target}
                        waiting={orders} entries={r.entries?.map(e => e.price)} short={r.short ?? r.side === "short"} />
                    </span>
                    {orders ? <span>
                      <EntryGap entry={r.price} mark={r.mark} />
                      {(r.entries?.length ?? 0) > 1 && <span className="ml-1 text-[11px] text-muted-foreground" title={`${r.entries!.length} entries, the nearest shown`}>×{r.entries!.length}</span>}
                    </span> : <span>
                      <b className={tone(r.pnl)}>{r.pnl == null ? "—" : fmtMoney(r.pnl)}</b>
                      <span className={`block text-xs ${tone(r.r)}`}>{r.r == null ? "—" : fmtR(r.r)}</span>
                    </span>}
                    <span className="font-medium" title={orders ? "Estimated risk if all entries fill, before costs" : "Estimated result at the current stop, before costs"}><Risk row={r} partial={partial || loading}/></span>
                  </button>
                  {active && (
                    <TradeExpansion symbol={r.market} onClose={() => setPicked(undefined)}>
                    <div className="space-y-2">
                      <Suspense fallback={<div className="h-96 animate-pulse bg-secondary"/>}>
                        <TradeTerminalChart personal focus symbol={r.market} binancePair={r.href.startsWith("/terminal/")} height={390} testId="home-chart"
                          management={r.management} position={box} from={box?.from || null}
                          levels={view!.levels}
                          terminal={open && { ...open, open: (at) => { handTrade({ ...view!, ...at }); navigate(r.href.startsWith("/terminal/") ? r.href : "/terminal"); } }}
                          fallback={<p className="p-3 text-xs text-muted-foreground">No chart available for this market.</p>}/>
                      </Suspense>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                        {orders && r.entries?.map((e,i) => <span key={e.key}>Entry{r.entries!.length > 1 && " " + (i+1)} <EntryGap entry={e.price} mark={r.mark}/></span>)}
                        {r.average != null && <span title="Average entry if all of them fill">Avg {number(r.average)}</span>}
                        {!r.management && r.exits?.map(e => <span key={e.key}>{isStop(e.kind) ? "Stop" : "Target"} {distance(e.price, r.mark) ?? "—"}{!orders && e.size != null && r.size != null && e.size < r.size * (1 - 1e-9) ? ` · ${number(e.size)} of ${number(r.size)}` : ""}</span>)}
                        {r.initialRisk != null && <span title="Basis for R">Initial risk {fmtAmount(r.initialRisk)}</span>}
                        {!r.management && !orders && r.href === "/calls/propr" && <span>Read-only chart · manage in Propr</span>}
                        {size != null && !r.initialRisk && <span>Size {number(size)}</span>}
                        <Link className={`${link} ml-auto text-foreground`} href={r.href}>
                          {r.href.startsWith("/terminal") ? "Open Terminal" : r.href === "/calls/propr" ? "Open Propr" : "View trade"} <ArrowUpRight size={14}/>
                        </Link>
                      </div>
                    </div>
                    </TradeExpansion>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

/** Every open and waiting trade of the accounts and the journal, a row each. */
function useHomeRows(terminal: boolean) {
  const { isPublic } = usePublicMode();
  const status = useTerminalStatus(terminal && !isPublic);
  const accounts = terminal && !isPublic ? status.data?.accounts ?? [] : [];
  const books = useQueries({ queries: accounts.map((a) => ({
    queryKey: [`/api/terminal/book?account=${encodeURIComponent(a.name)}`],
    refetchInterval: 15000,
  })) });
  const propr = useQuery<LiveData>({ queryKey: PROPR_LIVE, enabled: !isPublic, refetchInterval: 15000 });
  const live = propr.data?.enabled ? propr.data : null;
  const desk = useQuery<Desk>({ queryKey: PROPR_DESK, enabled: !!live && !isPublic, refetchInterval: 30000 });
  const journal = useTrades();
  const all = useAllTrades();
  const marks = useMarks(!isPublic && !!all.data?.some((t) => (t.status === "open" || t.status === "pending") && !t.contract?.trim()));
  const tracked = useTerminalTrades(terminal && !isPublic);
  const linked = (tracked.data ?? []).filter((t) => t.status === "open").map((t) => ({t, ref:parseTerminalRef(t.terminal)}));
  // Only the chart needs the original fill time.
  type ChartRow = Row & { opened?: number };
  const positions: ChartRow[] = [];
  const orders: ChartRow[] = [];
  const issues: string[] = [];
  if (terminal && tracked.isError) issues.push("Terminal risk");
  const ready = new Set<string>();
  if (terminal && status.isError) issues.push("Terminal");
  if (all.isError) issues.push("Journal");
  if (propr.isError || (live && (desk.isError || !live.at || Date.now() - live.at > 300000))) issues.push("Propr");
  books.forEach((q, i) => {
    const a = accounts[i];
    const book = q.data as Book | undefined;
    if (q.isError || a.error) issues.push(a.name);
    if (!book) return;
    ready.add(a.name);
    const source = a.name + (a.env === "testnet" ? " · Testnet" : "");
    for (const p of book.positions) {
      if (!p.amt) continue;
      const match = linked.find(({ref}) => ref?.venue === "binance" && ref.account === a.name && ref.symbol === p.symbol && ref.positionSide === p.positionSide);
      const long = p.positionSide === "BOTH" ? p.amt > 0 : p.positionSide === "LONG";
      const exits = book.orders.filter((o) => o.symbol === p.symbol && o.positionSide === p.positionSide && closes(o) && o.side === (long ? "SELL" : "BUY"));
      const nearest = (stop: boolean) => {
        const prices = exits.filter(o => stop ? o.type === "STOP_MARKET" || o.type === "STOP" : o.type === "TAKE_PROFIT_MARKET" || o.type === "TAKE_PROFIT")
          .map(o => Number(o.stopPrice)).filter(px => px > 0);
        return prices.length ? long === stop ? Math.max(...prices) : Math.min(...prices) : null;
      };
      // Any stop resting the other way, a trailing one or one sent without "reduce only" too.
      const guarded = book.orders.some((o) => o.symbol === p.symbol && o.positionSide === p.positionSide && o.type.includes("STOP") && o.side === (long ? "SELL" : "BUY"));
      const riskStop = match?.ref?.idea?.stop ?? match?.t.initialStop;
      const originalRisk = match?.ref?.idea?.riskDollars;
      const r = originalRisk && originalRisk > 0 ? p.unrealized / originalRisk
        : match ? rAt(p.markPrice, match.t.entryPrice, riskStop, match.t.direction) : null;
      positions.push({ opened:match ? Date.parse(match.t.entryTime) : undefined, r, guarded, stop:nearest(true), target:nearest(false),
        key: JSON.stringify([a.name,p.symbol,p.positionSide]), market:p.symbol, source, href:marketLink(p.symbol, a.name, p.positionSide),
        side:p.positionSide === "BOTH" ? p.amt > 0 ? "long" : "short" : p.positionSide.toLowerCase(), size:Math.abs(p.amt), price:p.entryPrice, mark:p.markPrice, pnl:p.unrealized });
    }
    for (const o of book.orders) {
      const pos = positions.find((r) => r.href === marketLink(o.symbol, a.name, o.positionSide));
      const pending = tracked.data?.find((t) => {
        if (t.status !== "pending") return false;
        const ref = parseTerminalRef(t.terminal);
        return ref?.venue === "binance" && ref.account === a.name && ref.symbol === o.symbol && ref.entryOrderId === o.orderId;
      });
      const armed = pending && parseTerminalRef(pending.terminal)?.armOnFill;
      const opening = !!pending || (!o.reduceOnly && !o.closePosition && (o.positionSide === "BOTH" ? !pos || (o.side === "BUY") === (pos.side === "long") : (o.positionSide === "LONG") === (o.side === "BUY")));
      const exit = !opening && pos && closes(o)
        && o.side === (pos.side === "long" ? "SELL" : "BUY");
      orders.push({ parent: exit ? pos.key : undefined, pending: opening, tradeId:waitingSetId(a.name, pending?.setId),
        extraTargets:armed?.targets.slice(1).map(t => Number(t.stopPrice)).filter(px => px > 0),
        ticker: !pos && !o.reduceOnly && !o.closePosition ? tickerUrl(a.name, o.symbol) : undefined,
        entry:pending?.entryPrice ?? pos?.price, mark:pos?.mark, stop:pending ? Number(armed?.stop.stopPrice) || pending.initialStop : opening ? null : pos?.stop, target:pending ? Number(armed?.targets[0]?.stopPrice) || pending.initialTarget : opening ? null : pos?.target,
        key:JSON.stringify([a.name,o.symbol,o.orderId]), market:o.symbol, source, href:marketLink(o.symbol, a.name, o.positionSide),
        short:pos ? pos.side === "short" : o.positionSide === "SHORT" || (o.positionSide === "BOTH" && o.side === "SELL"),
        side:opening ? o.side === "BUY" ? "long" : "short" : o.side.toLowerCase(), kind:o.type.toLowerCase().replaceAll("_"," "), price:o.stopPrice || o.price, size:o.closePosition ? null : o.origQty - o.executedQty });
    }
  });
  // A connected account's book includes unmanaged positions and protective orders.
  // Never count its journal copy a second time.
  for (const t of all.data ?? []) {
    if (t.paper || (t.status !== "open" && t.status !== "pending")) continue;
    const ref = parseTerminalRef(t.terminal);
    if (ref?.venue === "binance" && ready.has(ref.account)) continue;
    const mark = marks.data?.[t.id];
    const ledger = t.status === "open" && t.fills?.length ? positionLedger(t) : null;
    const value = t.status === "open" && mark ? standingOf(t,mark.price) : null;
    (t.status === "open" ? positions : orders).push({ opened:t.status === "open" ? Date.parse(t.entryTime) : undefined, pending:t.status === "pending", tradeId:waitingSetId(t.account, t.setId), entry:t.entryPrice, r:value?.currentR, pnl:value?.pnl, mark:t.status === "pending" && (mark?.stale || marks.isError) ? undefined : mark?.price, stop:currentStop(t), target:t.initialTarget, key:"journal-" + t.id, market:t.symbol, side:t.direction, source:t.account ? t.account + " · Journal" : "Journal",
      price:ledger?.avgEntry ?? t.entryPrice, size:ledger?.openQty ?? positionQty(t), multiplier:t.pointValue ?? 1, href:"/trade/" + t.id, kind:"Entry" });
  }
  const personalOpen = positions.length;
  const personalOrders = orders.length;
  const sourceOf = (id?: string | null) => id ? isHand(id) ? "Propr · Manual" : "Propr · Auto" : "Propr";
  const href = "/calls/propr";
  if (live && desk.data?.positions && desk.data.orders) {
    for (const p of desk.data.positions) {
      // Several trades can share one position: it began with the first, and its profit is measured against what they risked together.
      const sharing = live.trades.filter((x) => x.state === "open" && (x.id === p.trade || x.positionId === p.id));
      const t = sharing[0];
      const risk = sharing.reduce((sum, x) => sum + x.ticket.risk, 0);
      const r = risk > 0 ? p.pnl / risk : null;
      const began = sharing.flatMap((x) => x.filledAt ? [x.filledAt] : []);
      positions.push({ gap:t?.gap, opened:began.length ? Math.min(...began) : undefined, key:"p-"+p.id, href, market:t?.instrument ?? p.coin, side:p.side, source:sourceOf(p.trade ?? t?.id),
        price:p.entry, size:p.qty, pnl:p.pnl, mark:p.mark, r, stop:p.stop, target:p.target,
        initialRisk:risk || undefined, liveRisk:desk.isError ? null : deskRisk(p,desk.data),
        management:!propr.isError && !desk.isError && !desk.isPaused && !propr.isPaused ? managedPosition(p,desk.data,live.trades,live.at,desk.dataUpdatedAt) : undefined });
    }
    for (const o of desk.data.orders) {
      const t = live.trades.find((t) => t.id === o.trade);
      // The server says which position an exit guards: one that came with an entry still waiting guards none yet.
      const own = o.position ? desk.data.positions.find((p) => p.id === o.position) : undefined;
      const pos = own ?? desk.data.positions.find((p) => p.coin === o.coin && p.side === o.side && !!o.trade && p.trade === o.trade);
      const pending = o.kind === "entry";
      const exit = own && !pending;
      orders.push({ parent: exit ? "p-" + own.id : undefined, groupId:o.groupId, tradeId:pending && o.trade ? JSON.stringify(["propr",o.trade]) : undefined, key:"o-"+o.id, href, market:o.coin, side:o.side, source:sourceOf(o.trade), price:o.price, size:o.qty, kind:o.kind,
        pending, coin:!pos ? o.coin : undefined, entry:pending ? o.price : pos?.entry, mark:pos?.mark,
        stop:pending ? t?.mine?.stop ?? t?.stop : pos?.stop, target:pending ? t?.noTarget ? null : t?.mine?.target ?? t?.ticket.target : pos?.target });
    }
  } else if (live) {
    for (const t of live.trades) {
      if (t.state === "done") continue;
      // Its own part of a position it shares.
      const p = livePart(t, live.positions.find((x) => x.id === t.positionId));
      (t.state === "open" ? positions : orders).push({ gap:t.gap, opened:t.filledAt, key:"p-"+t.id, href, market:t.instrument, side:t.ticket.side, source:sourceOf(t.id),
        liveRisk:t.state === "open" ? null : undefined, initialRisk:t.ticket.risk, pending:t.state === "resting", coin:t.state === "resting" ? t.ticket.coin : undefined, entry:t.fill ?? t.ticket.entry, r:p && t.ticket.risk > 0 ? p.pnl / t.ticket.risk : null, stop:t.state === "open" ? t.stop : t.mine?.stop ?? t.stop, target:t.noTarget ? null : t.mine?.target ?? t.ticket.target, price:t.fill ?? t.ticket.entry, size:p?.qty ?? t.ticket.size, pnl:p?.pnl, mark:p?.mark, kind:"Entry" });
    }
  }
  const mids = useOrderMids(isPublic ? [] : orders.flatMap(r => r.coin ? [r.coin] : []));
  const tickers = isPublic ? [] : [...new Set(orders.flatMap(r => r.ticker ? [r.ticker] : []))];
  const quotes = useQueries({ queries: tickers.map(url => ({
    queryKey: [url], refetchInterval: 15_000, retry: false,
    select: (data: Ticker) => data.mark ?? data.last,
  })) });
  for (const row of orders) {
    if (row.coin) row.mark = mids[row.coin];
    if (row.ticker) {
      const q = quotes[tickers.indexOf(row.ticker)];
      if (q?.isSuccess && q.data != null && q.data > 0) row.mark = q.data;
    }
  }
  const loading = all.isLoading || (terminal && status.isLoading) || books.some((b) => b.isLoading) || propr.isLoading || (!!live && desk.isLoading);
  return { isPublic, accounts, journal, live, positions, orders, personalOpen, personalOrders, issues, loading };
}

/** The rows with their exits, and the waiting ones as the trades they belong to. */
function bookOf<R extends Row>(shown: R[], waiting: R[]) {
  const { exits, separate } = groupExits(shown, waiting);
  return { open: shown.map(p => ({ ...p, exits: exits.get(p.key) })), ...waitingPlans(separate) };
}

/** On the Terminal: the trade it was opened with, as its row stands now. Null once it is no longer there. */
export function HomeTradeFeed({ tradeKey, onView }: { tradeKey: string; onView: (v: TradeView | null) => void }) {
  const { isPublic, positions, orders, loading, issues } = useHomeRows(true);
  const book = bookOf<Row>(positions, orders);
  const open = book.open.find(r => r.key === tradeKey);
  const waiting = open ? undefined : book.plans.find(r => r.key === tradeKey);
  const row = open ?? waiting;
  const stale = !!row && issues.some(i => row.source.startsWith(i) || row.source.endsWith(i));
  const view = isPublic ? null : row ? { ...tradeView(row, !!waiting), stale } : loading ? undefined : null;
  const said = JSON.stringify(view);
  useEffect(() => {
    if (view !== undefined) onView(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [said, onView]);
  return null;
}

export default function TradingHome({ terminal }: { terminal: boolean }) {
  const { isPublic, accounts, journal, live, positions, orders, personalOpen, personalOrders, issues, loading } = useHomeRows(terminal);
  const [filter, setFilter] = useState<"All" | "Personal" | "Propr">("All");
  const personal = (journal.data ?? []).filter((t) => !t.paper && t.status === "closed");
  const { data: settings = [] } = useAccountSettings();
  const fees = new Set(settings.filter((a) => a.makerFee > 0 || a.takerFee > 0).map((a) => a.name.trim().toLowerCase()));
  const gaps = journalHealth(personal, Date.now(), fees);
  const stats = aggregate(statTrades(personal));
  const missing = personal.filter((t) => !isReviewed(t));
  const visible = (rows: Row[], n: number) => filter === "Personal" ? rows.slice(0,n) : filter === "Propr" ? rows.slice(n) : rows;
  const shown = visible(positions, personalOpen);
  const pendingOrders = visible(orders, personalOrders);
  const { open, plans, unmatched } = bookOf(shown, pendingOrders);
  usePositionBars(terminal && !isPublic, shown.map(onChart), plans.map(onChart));
  const props = { loading, partial: !!issues.length, open: terminal ? { binance: accounts.length > 0 } : undefined };
  if (isPublic) return <div className="space-y-4"><h1>Home</h1><p>Account details are hidden in public mode.</p><Link className={link} href="/journal">Journal</Link></div>;
  return (
    <div className="space-y-4" data-testid="trading-home">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-bold">Home</h1>
        <div className="flex flex-wrap gap-2">
          <Link className={link} href="/journal"><BookOpen size={15}/>Journal</Link>
          <Link className={link} href="/journal/log"><Plus size={15}/>Log trade</Link>
        </div>
      </div>
      <div role="group" aria-label="Filter positions and orders" className="flex gap-1">
        {(["All","Personal","Propr"] as const).map((f) => <button key={f} type="button" aria-pressed={f === filter} onClick={() => setFilter(f)} className={`rounded-md px-3 py-1.5 text-xs font-medium ${f === filter ? "bg-secondary" : "text-muted-foreground hover:text-foreground"}`}>{f}</button>)}
      </div>
      {issues.length > 0 && <p role="status" className="text-xs text-amber-500">Data may be incomplete or out of date for {issues.join(", ")}.</p>}
      <BookRows rows={open} {...props}/>
      <BookRows rows={plans} orders {...props}/>
      {!!unmatched.length && <details className={panel}>
        <summary className="cursor-pointer px-4 py-3 text-sm hover:bg-secondary">Unlinked orders ({unmatched.length})</summary>
        {unmatched.map(o => <Link key={o.key} className="flex flex-wrap gap-3 px-4 py-2 text-xs hover:bg-secondary" href={o.href}>
          <b>{o.market}</b> {o.side} · {orderName(o.kind)} · {number(o.price)} · {o.source} ↗
        </Link>)}
      </details>}
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className={panel}>
          <div className="flex items-center justify-between pr-4"><h2 className={title}>Performance</h2><Link className="text-xs text-muted-foreground hover:underline" href="/stats">Stats ↗</Link></div>
          <div className="grid grid-cols-2 gap-4 border-t border-border px-4 py-4 text-xs text-muted-foreground sm:grid-cols-4">
            <div>Chapter P&amp;L<b className={`mt-1 block text-lg ${tone(stats.totalPnL)}`}>{stats.count ? fmtMoney(stats.totalPnL) : "—"}</b></div>
            <div>Closed trades<b className="mt-1 block text-lg text-foreground">{journal.data ? stats.count : "—"}</b></div>
            <div>Win rate<b className="mt-1 block text-lg text-foreground">{stats.measured ? Math.round(stats.winRate * 100) + "%" : "—"}</b></div>
            <div>Propr today<b className={`mt-1 block text-lg ${tone(live?.day)}`}>{live?.day == null ? "—" : fmtMoney(live.day)}</b></div>
          </div>
        </section>
        <section className={panel}>
          <h2 className={title}>Personal journal</h2>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-4 text-sm">
            <span>{!journal.data ? "Journal unavailable" : missing.length ? `${missing.length} closed ${missing.length === 1 ? "trade" : "trades"} to review` : "All closed trades reviewed"}</span>
            <Link href={missing.length ? "/journal/review" : "/journal"} className={link}>{missing.length ? "Review trades" : "View journal"} <ArrowUpRight size={14}/></Link>
          </div>
          {gaps.length > 0 && (
            <div className="flex flex-wrap gap-2 px-4 pb-4">
              {gaps.map((g) => <Link key={g.kind} href={`/trade/${g.trades[0].id}/edit`} title={HEALTH_LABELS[g.kind].why} className="rounded bg-secondary px-2 py-1 text-xs hover:underline">{g.trades.length} · {HEALTH_LABELS[g.kind].title}</Link>)}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
