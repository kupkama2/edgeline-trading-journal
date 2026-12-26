import { TradeDrawer } from "@/components/trade-drawer";
import { groupExits } from "@/lib/group-exits";
import { tradeGrid } from "@/components/trade-line";
import { homePosition } from "@/lib/home-position";
import { currentStop } from "@shared/stops";
import { positionLedger } from "@shared/fills";
import { lazy, Suspense, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowUpRight, BookOpen, ChartCandlestick, Plus } from "lucide-react";
import { HEALTH_LABELS, journalHealth } from "@shared/health";
import { useAccountSettings, useAllTrades, useMarks, useTrades } from "@/lib/data";
import { useOrderMids } from "@/lib/order-mids";
import { tickerUrl, type Ticker, useTerminalStatus, useTerminalTrades, type Book } from "@/lib/terminal";
import { usePublicMode } from "@/lib/public-mode";
import { statTrades } from "@/lib/stat-trades";
import { aggregate, fmtMoney, fmtR } from "@shared/metrics";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { distance } from "@/lib/price-range";
import { SymbolIcon } from "@/components/symbol-icon";
import { standingOf } from "@shared/marks";
import { downColor, upColor } from "@/lib/chart-theme";
import { parseTerminalRef, rAt } from "@shared/terminal";
import { isReviewed } from "@shared/review";
import { isHand, type Desk } from "@shared/propr-desk";
import { PROPR_DESK, PROPR_LIVE } from "@/components/propr-act";
import type { LiveData } from "@/components/call-sheet/propr";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));
type Row = { gap?: number; parent?: string; exits?: Row[]; pending?: boolean; ticker?: string; coin?: string; short?: boolean; entry?: number | null; r?: number | null; stop?: number | null; target?: number | null; key: string; market: string; side: string; source: string; price: number | null; size: number | null; href: string; pnl?: number | null; mark?: number; kind?: string };
const number = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { maximumSignificantDigits: 8 });
const orderName = (kind = "order") => kind.includes("limit") ? "Limit" : kind[0].toUpperCase() + kind.slice(1);
/** The row in its chart's prices: a coach quotes the future, a gap away from the market the trade is in. */
const onChart = <R extends Row>(r: R): R => {
  if (!r.gap) return r;
  const at = <T,>(v: T) => typeof v === "number" ? v + r.gap! : v;
  return { ...r, price: at(r.price), entry: at(r.entry), stop: at(r.stop), target: at(r.target) };
};
const tone = (v?: number | null) => !v ? "" : v > 0 ? "text-gain" : "text-loss";
const marketLink = (symbol: string, account: string, side: string) =>
  "/terminal/" + [symbol, account, side].map(encodeURIComponent).join("/");
const panel = "min-w-0 overflow-hidden rounded-xl border border-card-border bg-card";
const title = "px-4 py-3 text-sm font-semibold";
const link = "inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-secondary";

function BookRows({ grouped, rows, orders, loading, partial }: { grouped?: boolean; rows: Row[]; orders?: boolean; loading: boolean; partial: boolean }) {
  const name = orders ? grouped ? "Other open orders" : "Open orders" : "Open positions";
  const [picked, setPicked] = useState<string>();
  const layout = tradeGrid;
  return (
    <section className={panel} aria-label={name}>
      <div className="flex items-center justify-between">
        <h2 className={title}>{name} <span className="ml-1 font-normal text-muted-foreground">{loading ? "…" : rows.length}</span></h2>
        {!!rows.length && <span className="mr-5 hidden text-[11px] text-muted-foreground sm:inline">● Now　│ Entry{orders && "　▼ Order"}</span>}
      </div>
      {!rows.length ? (
        <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">
          {loading ? "Checking accounts…" : partial ? "No entries from available accounts." : orders ? grouped ? "All orders are shown with their positions." : "No open orders." : "No open positions."}
        </p>
      ) : (
        <>
          <div className={`${layout} bg-secondary/40 py-2 text-xs text-muted-foreground`}>
            <span className="text-left">Market</span>

            <span className="text-center max-sm:hidden" title="Dot = current mark. Tick = entry. Arrow = order."><span className="max-sm:hidden">Range</span></span>
            <span>{orders ? "Distance" : "Open P&L"}</span>
            <span title={orders ? undefined : "Open result relative to the original risk"}>{orders ? "Order" : "R"}</span>
          </div>
          <div className="divide-y divide-border/60">
            {rows.map((r) => {
              const active = picked === r.key;
              const c = onChart(r);
              const box = active ? homePosition(c, !!orders) : null;
              return (
                <div key={r.key}>
                  <button type="button" aria-expanded={active} onClick={() => setPicked(active ? undefined : r.key)}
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
                      <TradeRange entry={orders ? r.pending ? null : r.entry : r.price} mark={r.mark} stop={r.stop} target={r.target}
                        order={orders ? r.price : null} short={r.short ?? r.side === "short"} />
                    </span>
                    {orders ? <><span>{r.pending ? <EntryGap entry={r.price} mark={r.mark} /> : distance(r.price, r.mark) ?? "—"}</span><span className="text-xs capitalize">{r.kind}</span></> : (
                      <>
                        <b className={tone(r.pnl)}>{r.pnl == null ? "—" : fmtMoney(r.pnl)}</b>
                        <span className={`justify-self-end rounded-md px-2 py-1 font-semibold ${tone(r.r)} ${!r.r ? "" : r.r > 0 ? "bg-gain/10" : "bg-loss/10"}`}>{r.r == null ? "—" : fmtR(r.r)}</span>
                      </>
                    )}
                    {r.exits && <span className="col-span-full order-last flex flex-wrap gap-3 text-xs text-muted-foreground">
                      {r.exits.map(o => <span key={o.key}>{o.kind?.startsWith("stop") ? "Stop" : "Target"} {distance(o.price, o.mark) ?? "—"}{o.size != null && r.size != null && o.size < r.size * (1 - 1e-9) ? ` · ${number(o.size)} of ${number(r.size)}` : ""}</span>)}
                    </span>}
                  </button>
                  {active && (
                    <TradeDrawer symbol={r.market} side={r.side} source={r.source} onClose={() => setPicked(undefined)}>
                    <div className="space-y-2">
                      <Suspense fallback={<div className="h-96 animate-pulse bg-secondary"/>}>
                        <TradeTerminalChart personal symbol={r.market} binancePair={r.href.startsWith("/terminal/")} height={390} testId="home-chart"
                          position={box} from={box?.from || null}
                          levels={[
                            ...(c.price == null ? [] : [{price:c.price, title:orders ? orderName(r.kind) : "Entry", color:"#94a3b8", keep:true}]),
                            ...(c.entry == null || c.entry === c.price ? [] : [{price:c.entry,title:"Entry",color:"#94a3b8",keep:true}]),
                            ...(c.stop == null || (orders && c.price === c.stop) ? [] : [{price:c.stop, title:"SL", color:downColor(), keep:true}]),
                            ...(c.target == null || (orders && c.price === c.target) ? [] : [{price:c.target, title:"TP", color:upColor(), keep:true}]),
                          ]}
                          fallback={<p className="p-3 text-xs text-muted-foreground">No chart available for this market.</p>}/>
                      </Suspense>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                        {orders ? r.kind : <><b className={tone(r.pnl)}>{r.pnl == null ? "—" : fmtMoney(r.pnl)}</b>
                          <b className={tone(r.r)}>{r.r == null ? "—" : fmtR(r.r)}</b></>}
                        {r.size != null && <span>Size {number(r.size)}</span>}
                        <Link className={`${link} ml-auto text-foreground`} href={r.href}>
                          {r.href.startsWith("/terminal") ? "Open Terminal" : r.href === "/calls/propr" ? "Open Propr" : "View trade"} <ArrowUpRight size={14}/>
                        </Link>
                      </div>
                    </div>
                    </TradeDrawer>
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

export default function TradingHome({ terminal }: { terminal: boolean }) {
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
  const [filter, setFilter] = useState<"All" | "Personal" | "Propr">("All");
  const personal = (journal.data ?? []).filter((t) => !t.paper && t.status === "closed");
  const { data: settings = [] } = useAccountSettings();
  const fees = new Set(settings.filter((a) => a.makerFee > 0 || a.takerFee > 0).map((a) => a.name.trim().toLowerCase()));
  const gaps = journalHealth(personal, Date.now(), fees);
  const stats = aggregate(statTrades(personal));
  const missing = personal.filter((t) => !isReviewed(t));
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
      const exits = book.orders.filter((o) => o.symbol === p.symbol && o.positionSide === p.positionSide && o.closePosition && o.side === (long ? "SELL" : "BUY"));
      const riskStop = match?.ref?.idea?.stop ?? match?.t.initialStop;
      const originalRisk = match?.ref?.idea?.riskDollars;
      const r = originalRisk && originalRisk > 0 ? p.unrealized / originalRisk
        : match ? rAt(p.markPrice, match.t.entryPrice, riskStop, match.t.direction) : null;
      positions.push({ opened:match ? Date.parse(match.t.entryTime) : undefined, r, stop:exits.find((o) => o.type === "STOP_MARKET")?.stopPrice, target:exits.find((o) => o.type === "TAKE_PROFIT_MARKET")?.stopPrice,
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
      const exit = !pending && pos && o.closePosition && (o.type === "STOP_MARKET" || o.type === "TAKE_PROFIT_MARKET")
        && o.side === (pos.side === "long" ? "SELL" : "BUY");
      orders.push({ parent: exit ? pos.key : undefined, pending: !!pending || (!pos && !o.reduceOnly && !o.closePosition),
        ticker: !pos && !o.reduceOnly && !o.closePosition ? tickerUrl(a.name, o.symbol) : undefined,
        entry:pending?.entryPrice ?? pos?.price, mark:pos?.mark, stop:pending ? Number(armed?.stop.stopPrice) || pending.initialStop : pos?.stop, target:pending ? Number(armed?.targets[0]?.stopPrice) || pending.initialTarget : pos?.target,
        key:JSON.stringify([a.name,o.symbol,o.orderId]), market:o.symbol, source, href:marketLink(o.symbol, a.name, o.positionSide),
        short:pos ? pos.side === "short" : o.positionSide === "SHORT" || (o.positionSide === "BOTH" && o.side === "SELL"),
        side:o.side.toLowerCase(), kind:o.type.toLowerCase().replaceAll("_"," "), price:o.stopPrice || o.price, size:o.closePosition ? null : o.origQty - o.executedQty });
    }
  });
  // A connected account's book includes unmanaged positions and protective orders.
  // Never count its journal copy a second time.
  for (const t of all.data ?? []) {
    if (t.paper || (t.status !== "open" && t.status !== "pending")) continue;
    const ref = parseTerminalRef(t.terminal);
    if (ref?.venue === "binance" && ready.has(ref.account)) continue;
    const mark = marks.data?.[t.id];
    const value = t.status === "open" && mark ? standingOf(t,mark.price) : null;
    (t.status === "open" ? positions : orders).push({ opened:t.status === "open" ? Date.parse(t.entryTime) : undefined, pending:t.status === "pending", entry:t.entryPrice, r:value?.currentR, pnl:value?.pnl, mark:t.status === "pending" && (mark?.stale || marks.isError) ? undefined : mark?.price, stop:currentStop(t), target:t.initialTarget, key:"journal-" + t.id, market:t.symbol, side:t.direction, source:t.account ? t.account + " · Journal" : "Journal",
      price:t.status === "open" && t.fills?.length ? positionLedger(t).avgEntry : t.entryPrice, size:t.size, href:"/trade/" + t.id, kind:"Entry" });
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
        price:p.entry, size:p.qty, pnl:p.pnl, mark:p.mark, r, stop:p.stop, target:p.target });
    }
    for (const o of desk.data.orders) {
      const t = live.trades.find((t) => t.id === o.trade);
      // The server says which position an exit guards: one that came with an entry still waiting guards none yet.
      const own = o.position ? desk.data.positions.find((p) => p.id === o.position) : undefined;
      const pos = own ?? desk.data.positions.find((p) => p.coin === o.coin && p.side === o.side && !!o.trade && p.trade === o.trade);
      const pending = o.kind === "entry";
      const exit = own && (o.kind === "stop" || o.kind === "target");
      orders.push({ parent: exit ? "p-" + own.id : undefined, key:"o-"+o.id, href, market:o.coin, side:o.side, source:sourceOf(o.trade), price:o.price, size:o.qty, kind:o.kind,
        pending, coin:!pos ? o.coin : undefined, entry:pending ? o.price : pos?.entry, mark:pos?.mark,
        stop:pending ? t?.mine?.stop ?? t?.stop : pos?.stop, target:pending ? t?.noTarget ? null : t?.mine?.target ?? t?.ticket.target : pos?.target });
    }
  } else if (live) {
    for (const t of live.trades) {
      if (t.state === "done") continue;
      const p = live.positions.find((x) => x.id === t.positionId);
      (t.state === "open" ? positions : orders).push({ gap:t.gap, opened:t.filledAt, key:"p-"+t.id, href, market:t.instrument, side:t.ticket.side, source:sourceOf(t.id),
        pending:t.state === "resting", coin:t.state === "resting" ? t.ticket.coin : undefined, entry:t.fill ?? t.ticket.entry, r:p && t.ticket.risk > 0 ? p.pnl / t.ticket.risk : null, stop:t.mine?.stop ?? t.stop, target:t.noTarget ? null : t.mine?.target ?? t.ticket.target, price:t.fill ?? t.ticket.entry, size:p?.qty ?? t.ticket.size, pnl:p?.pnl, mark:p?.mark, kind:"Entry" });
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
  const visible = (rows: Row[], n: number) => filter === "Personal" ? rows.slice(0,n) : filter === "Propr" ? rows.slice(n) : rows;
  const loading = all.isLoading || (terminal && status.isLoading) || books.some((b) => b.isLoading) || propr.isLoading || (!!live && desk.isLoading);
  const [allOrders, setAllOrders] = useState(false);
  const shown = visible(positions, personalOpen);
  const pendingOrders = visible(orders, personalOrders);
  const { exits, separate } = groupExits(shown, pendingOrders, !loading && !issues.length);
  const grouping = !allOrders && exits.size > 0;
  const props = { loading, partial: !!issues.length };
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
        {exits.size > 0 && <button type="button" className="ml-auto rounded-md border border-border px-2 text-xs hover:bg-secondary"
          onClick={() => setAllOrders(!allOrders)}>{allOrders ? "Group exits" : `All orders (${pendingOrders.length})`}</button>}
      </div>
      {issues.length > 0 && <p role="status" className="text-xs text-amber-500">Data may be incomplete or out of date for {issues.join(", ")}.</p>}
      <BookRows rows={grouping ? shown.map(p => ({ ...p, exits: exits.get(p.key) })) : shown} {...props}/>
      <BookRows rows={grouping ? separate : pendingOrders} grouped={grouping} orders {...props}/>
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
