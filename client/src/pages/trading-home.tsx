import { waitingPlans, waitingSetId } from "@/lib/waiting-plans";
import { oneTrade, placeName, riskOf, unguarded } from "@/lib/one-trade";
import { HOME_FILTERS, moneyOf, listed, closedNow, openCoverage, openPnl, openRisk, stillOn, type HomeFilter, type Venue } from "@/lib/open-risk";
import { OpenSums } from "@/components/open-sums";
import { feeOf, type Board } from "@shared/accounts";
import { PROPR_FEE } from "@shared/propr";
import { usePositionBars, warmRow } from "@/lib/position-bars";
import { TradeExpansion } from "@/components/trade-expansion";
import { groupExits } from "@/lib/group-exits";
import { useFold } from "@/components/fold";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { store } from "@/lib/scoped-storage";
import { inOrder, nextSort, readSort, sortRows, type Sort, type SortBy } from "@/lib/sort-rows";
import { tradeGrid } from "@/components/trade-line";
import { CoachLinks } from "@/components/call-sheet/coach-links";
import { closedView, isStop, journalIds, onChart, orderName, tradeView, viewOf, type Row } from "@/lib/home-trade";
import { currentStop } from "@shared/stops";
import { plannedRisk, positionLedger } from "@shared/fills";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ArrowDown, ArrowDownUp, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { HEALTH_LABELS, journalHealth } from "@shared/health";
import { useAccountSettings, useAllTrades, useMarks, useTrades } from "@/lib/data";
import { useOrderMids } from "@/lib/order-mids";
import { tickerUrl, type Ticker, useTerminalStatus, useTerminalSymbols, useTerminalTrades, type Book } from "@/lib/terminal";
import { usePublicMode } from "@/lib/public-mode";
import { statTrades } from "@/lib/stat-trades";
import { aggregate, positionQty, fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { distance } from "@/lib/price-range";
import { SymbolIcon, shownMarket } from "@/components/symbol-icon";
import { downColor, upColor } from "@/lib/chart-theme";
import { parseTerminalRef, rAt } from "@shared/terminal";
import { isReviewed } from "@shared/review";
import { isHand, type Desk } from "@shared/propr-desk";
import { keptDateFormat } from "@shared/kept-format";
import { closedPlaces, closedTogether, type ClosedRow } from "@/lib/closed-rows";
import { COACHES_HL, coachRows, coachTrade, coachesStale, type HlCoachLive } from "@/lib/coach-rows";
import { ExecutionHealth } from "@/components/execution-health";
import { OWNIT, otherIssues, ownitAge, ownitListed, ownitMarked, ownitRows, ownitStale } from "@/lib/ownit-rows";
import { useFollow } from "@/components/ownit-runner";
import { AccountLogo, type Venue as Logo } from "@/components/account-logo";
import { markCopied, openedOf, openedOn } from "@/lib/trade-list";
import { opener } from "@shared/opened-by";
import { HL_COACH, PROPR_DESK, PROPR_LIVE } from "@/components/propr-act";
import { livePart } from "@shared/propr-live";
import { deskRisk, managedPosition, riskText, type ManagedPosition } from "@/lib/propr-position";
import { handTrade, type TradeView } from "@/lib/terminal-trade";
import type { LiveData } from "@/components/call-sheet/propr";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));
const number = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { maximumSignificantDigits: 8 });
/** In hedge mode an order against its own side can only close, and is sent without saying so. */
const closes = (o: Book["orders"][number]) => o.closePosition || o.reduceOnly || o.positionSide !== "BOTH";
const tone = (v?: number | null) => !v ? "" : v > 0 ? "text-gain" : "text-loss";
const marketLink = (symbol: string, account: string, side: string) =>
  "/terminal/" + [symbol, account, side].map(encodeURIComponent).join("/");
const dayText = keptDateFormat("en-GB", { day: "numeric", month: "short" });
const hourText = keptDateFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const closedText = keptDateFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const panel = "min-w-0 border-t border-foreground/30";
const title = "font-display text-lg font-semibold leading-6";
const link = "inline-flex min-h-9 items-center gap-1 text-[13px] font-medium text-primary underline-offset-4 hover:underline";
const columns = "grid min-w-0 items-start gap-x-7 gap-y-3 lg:grid-cols-2 lg:gap-y-5";
const figure = "mt-1 block font-mono text-base font-medium leading-6 tabular-nums [overflow-wrap:anywhere]";

/** An open trade without a stop says so in red. Nothing is claimed while a source is missing or loading, for an order not yet filled, or with a trailing stop on. */
function Risk({ row: r, partial }: { row: Row; partial: boolean }) {
  const risk = riskOf(r);
  if (risk == null) return unguarded(r) && !partial ? <span className="text-loss">No stop</span> : <>—</>;
  return <>{riskText(risk)}</>;
}

const SORTS: Record<SortBy, string> = { market: "Symbol", size: "Size", risk: "Risk", pnl: "P&L", entry: "To entry", account: "Account", opened: "Time opened", closed: "Time closed" };
const OPEN_SORTS: SortBy[] = ["market", "size", "risk", "pnl", "account", "opened"];
const WAITING_SORTS: SortBy[] = ["market", "size", "risk", "entry", "account"];
const CLOSED_SORTS: SortBy[] = ["market", "size", "pnl", "account", "closed"];
const NEWEST: Sort = { by: "closed", desc: true };
/** Closed trades listed at first, and more with each press. */
const PAGE = 5;

/** What a list is sorted by, kept in this browser. */
function useSort(id: string, allowed: SortBy[]) {
  const key = "edgeline.sort." + id;
  const [sort, set] = useState(() => readSort(store.get(key), allowed));
  const pick = (next: Sort | null) => {
    set(next);
    if (next) store.set(key, JSON.stringify(next)); else store.remove(key);
  };
  return [sort, pick] as const;
}

/** When a trade closed: the day, and the time or the year. */
function Closed({ at, about }: { at: number; about?: boolean }) {
  const d = new Date(at);
  return <span title={closedText(d) + (about ? ", as last read" : "")}>{dayText(d)}<span className="block text-xs text-muted-foreground">{d.getFullYear() === new Date().getFullYear() ? hourText(d) : d.getFullYear()}</span></span>;
}

/** One of the lists: open trades, those waiting (`orders`), or, below these, the closed ones (`over`). With a chart open, or the other of the first two folded, it takes the full width; `first` puts it before the other one. */
function BookRows({ rows: given, over, fold: [unfolded, toggle], alone, venueOf, filter, board, orders, picked, setPicked, first, loading, partial, open }: { rows: Row[]; over?: boolean; fold: ReturnType<typeof useFold>; /** Of the two, only one is folded. */ alone: boolean; venueOf: (account: string) => Logo | null; /** The accounts shown. */ filter: string; board?: Board; orders?: boolean; /** The row whose chart is open. */ picked?: string; setPicked: (key?: string) => void; first?: boolean; loading: boolean; partial: boolean; /** The Terminal, for who has it. */ open?: { account?: string } }) {
  const [, navigate] = useLocation();
  const name = over ? "Closed trades" : orders ? "Waiting to fill" : "Open trades";
  const sorts = over ? CLOSED_SORTS : orders ? WAITING_SORTS : OPEN_SORTS;
  const [kept, setSort] = useSort(over ? "home-closed" : orders ? "home-waiting" : "home-open", sorts);
  const sort = kept ?? (over ? NEWEST : null);
  const [most, setMost] = useState(PAGE);
  // While a chart is open its list keeps its order: a price that moves doesn't move the chart.
  const held = useRef<{ filter: string; keys: string[] } | null>(null);
  const sorted = sortRows(given, sort, partial || loading);
  const rows = sort && held.current?.filter === filter && given.some((r) => r.key === picked) ? inOrder(sorted, held.current.keys) : sorted;
  useEffect(() => { held.current = { filter, keys: rows.map((r) => r.key) }; });
  const by = (next: Sort | null) => { held.current = null; setSort(next); };
  const Turn = sort?.desc ? ArrowDown : ArrowUp;
  const head = (key: SortBy, label: ReactNode, side: string) => (
    <span className={side}>
      {rows.length < 2 ? <span className="inline-flex min-h-8 items-center">{label}</span> :
      <button type="button" title={"Sort by " + SORTS[key]} aria-label={`Sort by ${SORTS[key]}${sort?.by === key ? sort.desc ? ", descending" : ", ascending" : ""}`} onClick={() => by(nextSort(sort, key))} className={`inline-flex min-h-8 items-center gap-0.5 hover:text-foreground ${sort?.by === key ? "text-foreground" : ""}`}>
        {label}{sort?.by === key && <Turn size={11}/>}
      </button>}
    </span>
  );
  const wide = unfolded && rows.some((r) => r.key === picked);
  const Chevron = unfolded ? ChevronDown : ChevronRight;
  // What the account the Terminal opens on can chart of Binance.
  const pairs = useTerminalSymbols(picked && open?.account || null).data;
  const layout = tradeGrid;
  return (
    <section className={`${panel} ${over || wide || alone ? "lg:col-span-full" : ""} ${first ? "lg:order-first" : ""}`} aria-label={name}>
      <div className="flex items-center justify-between gap-2">
        <h2 className={`min-w-0 flex-1 ${title}`}>
          <button type="button" data-fold aria-expanded={unfolded} onClick={() => { setPicked(undefined); toggle(); }} className="flex min-h-11 w-full items-center gap-2 text-left hover:text-primary">
            <Chevron size={15} className="shrink-0 text-muted-foreground"/>
            {name} <span className="font-mono text-[13px] font-normal text-muted-foreground">{loading ? "…" : rows.length}</span>
          </button>
        </h2>
        {unfolded && !!rows.length && <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
          <span className="size-2 rounded-full bg-foreground" />{over ? "Exit" : "Now"}
          <span className="ml-2 h-3 w-px bg-foreground" />Entry
        </span>}
        {unfolded && rows.length > 1 && <DropdownMenu>
          <DropdownMenuTrigger data-fold aria-label={`Sort ${name}`} className="inline-flex min-h-10 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground sm:ml-2">
            {sort && !["market", "risk", "closed", "entry", "pnl"].includes(sort.by)
              ? <>{SORTS[sort.by]}<Turn size={12}/></>
              : <><ArrowDownUp size={13}/>Sort</>}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {sorts.map((key) => <DropdownMenuItem key={key} className="justify-between gap-6 text-xs" onSelect={() => by(nextSort(sort, key))}>{SORTS[key]}{sort?.by === key && <Turn size={12}/>}</DropdownMenuItem>)}
            {sort && !over && <DropdownMenuItem className="text-xs text-muted-foreground" onSelect={() => by(null)}>No sorting</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      {!unfolded ? null : !rows.length ? (
        <p className="border-t border-border py-3 text-sm text-muted-foreground">
          {loading ? "Checking accounts…" : partial ? "No entries from available accounts." : over ? "No closed trades." : orders ? "No trades waiting to fill." : "No open positions."}
        </p>
      ) : (
        <>
          <div className={`${layout} border-y border-border bg-secondary/30 text-xs text-muted-foreground`}>
            {head("market", "Market", "text-left")}

            <span className="text-center max-sm:hidden">Stop · Entry · Target</span>
            {orders ? head("entry", "To entry", "") : head("pnl", "P&L / R", "")}
            {over ? head("closed", "Closed", "") : head("risk", "Risk", "")}
          </div>
          <div className="divide-y divide-border/60">
            {(over ? rows.slice(0, most) : rows).map((r) => {
              const active = picked === r.key;
              const c = onChart(r);
              const end = over ? r as ClosedRow : null;
              const trade = active && !end ? tradeView(r, !!orders) : null;
              const view = active && end ? closedView(end) : trade;
              const box = view?.position;
              const size = r.entries ? r.entries.every(e => e.size != null) ? r.entries.reduce((n, e) => n + e.size!, 0) : null : r.size;
              return (
                <div key={r.key}>
                  <button type="button" onPointerEnter={() => over || warmRow(c, !!orders)} onFocus={() => over || warmRow(c, !!orders)} aria-expanded={active} onClick={(e) => {
                      // Touch browsers need not focus a tapped button. Associate the expansion with this row.
                      if (!active) e.currentTarget.focus({ preventScroll: true });
                      setPicked(active ? undefined : r.key);
                    }}
                    className={`${layout} min-h-14 py-1.5 sm:py-2 text-xs tabular-nums hover:bg-secondary/40 sm:text-sm ${active ? "bg-secondary/50" : ""}`}>
                    <span className="flex min-w-0 items-center gap-2 text-left">
                      <SymbolIcon symbol={r.market} size={22}/>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-x-2">
                          <b className="truncate text-sm font-semibold" title={r.market}>{shownMarket(r.market)}</b>
                          <span className={`text-xs font-medium capitalize ${r.side === "long" || r.side === "buy" ? "text-gain" : "text-loss"}`}>{r.side}</span>
                        </span>
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px]">
                          {openedOn(r, board).map((by) => <span key={by.who} className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 truncate text-muted-foreground" title={by.who}>{by.who}</span>
                            <span className="flex min-w-0 items-center gap-1 text-muted-foreground">{by.where.map((name) => <AccountLogo key={name} name={name} venue={venueOf(name)}/>)}</span>
                          </span>)}
                        </span>
                      </span>
                    </span>
                    <span className="min-w-0 max-sm:order-last max-sm:col-span-full">
                      <TradeRange entry={r.price} mark={r.mark} stop={r.stop} target={r.target}
                        waiting={orders} over={over} entries={r.entries?.map(e => e.price)} short={r.short ?? r.side === "short"} />
                    </span>
                    {orders ? <span className="font-mono">
                      <EntryGap entry={r.price} mark={r.mark} />
                      {(r.entries?.length ?? 0) > 1 && <span className="ml-1 text-[11px] text-muted-foreground" title={`${r.entries!.length} entries, the nearest shown`}>×{r.entries!.length}</span>}
                    </span> : <span className="font-mono">
                      <b className={`font-medium ${tone(r.pnl)}`} title={end?.about ? "By the price a few minutes before it closed: Ownit does not tell the exit" : undefined}>{end?.about && "≈ "}{r.pnl == null ? "—" : fmtMoney(r.pnl)}</b>
                      <span className={`block text-xs ${tone(r.r)}`}>{r.r == null ? "—" : fmtR(r.r)}</span>
                    </span>}
                    {end ? <Closed at={end.closed} about={end.about}/> : <span className="font-mono font-medium" title={orders ? "Estimated risk if all entries fill, before costs" : "Estimated result at the current stop, before costs"}><Risk row={r} partial={partial || loading}/></span>}
                  </button>
                  {active && (
                    <TradeExpansion symbol={r.market} onClose={() => setPicked(undefined)}>
                    <div className="space-y-2">
                      <Suspense fallback={<div className="h-96 animate-pulse bg-secondary"/>}>
                        <TradeTerminalChart personal focus symbol={r.market} binancePair={r.href.startsWith("/terminal/")} height={390} testId="home-chart"
                          management={r.management} position={box} from={box?.from || null}
                          levels={view!.levels}
                          terminal={trade ? open && { binance: (symbol) => r.href.startsWith("/terminal/") || !!pairs?.some(p => p.symbol === symbol), open: (at) => { handTrade({ ...trade, ...at, on: r.desk ?? {} }); navigate(r.href.startsWith("/terminal/") ? r.href : "/terminal"); } } : undefined}
                          fallback={<p className="p-3 text-xs text-muted-foreground">No chart available for this market.</p>}/>
                      </Suspense>
                      {r.places && <div className="divide-y divide-border/60 text-xs tabular-nums" data-testid="home-places">
                        {r.places.map((p) => <div key={p.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                          <span className="w-24 font-medium">{placeName(p.source)}</span>
                          <span className="text-muted-foreground">{openedOf(p, board).who}</span>
                          <span className={tone(p.pnl)}>{(p as Partial<ClosedRow>).about && "≈ "}{p.pnl == null ? "—" : fmtMoney(p.pnl)}</span>
                          {over ? <span className={tone(p.r)}>{p.r == null ? "" : fmtR(p.r)}</span> : <span title="Estimated result at the current stop, before costs"><Risk row={p} partial={partial}/></span>}
                          <Link className={`${link} ml-auto`} href={p.href}>{over ? "View" : "Manage"}</Link>
                        </div>)}
                      </div>}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <CoachLinks journalIds={journalIds(r)}/>
                        {orders && r.entries?.map((e,i) => <span key={e.key}>Entry{r.entries!.length > 1 && " " + (i+1)} <EntryGap entry={e.price} mark={r.mark}/></span>)}
                        {r.average != null && <span title="Average entry if all of them fill">Avg {number(r.average)}</span>}
                        {!r.management && r.exits?.map(e => <span key={e.key}>{isStop(e.kind) ? "Stop" : "Target"} {distance(e.price, r.mark) ?? "—"}{!orders && e.size != null && r.size != null && e.size < r.size * (1 - 1e-9) ? ` · ${number(e.size)} of ${number(r.size)}` : ""}</span>)}
                        {r.initialRisk != null && <span title="Basis for R">Initial risk {fmtAmount(r.initialRisk)}</span>}
                        {!r.places && !r.management && !orders && !over && r.source.startsWith("Propr") && <span>Read-only chart · manage in Propr</span>}
                        {size != null && !r.initialRisk && <span>Size {number(size)}</span>}
                        <Link className={`${link} ml-auto`} href={r.places && !over ? "/calls/accounts" : r.href}>
                          {over ? "View trade" : r.places ? "Open Accounts" : r.href.startsWith("/terminal") ? "Open Terminal" : r.href === "/calls/propr" && r.source !== OWNIT ? "Open Propr" : r.source === COACHES_HL ? "Open Hyperliquid" : r.source === OWNIT ? "Open Ownit" : "View trade"} <ArrowUpRight size={14}/>
                        </Link>
                      </div>
                    </div>
                    </TradeExpansion>
                  )}
                </div>
              );
            })}
          </div>
          {over && rows.length > most && <button type="button" onClick={() => setMost(most + 2 * PAGE)} className="flex min-h-11 w-full items-center justify-center gap-1.5 border-t border-border px-4 text-[13px] font-medium text-primary hover:bg-secondary/40">
            Show {Math.min(2 * PAGE, rows.length - most)} more closed {rows.length - most === 1 ? "trade" : "trades"} <ChevronDown size={14}/></button>}
        </>
      )}
    </section>
  );
}

/** Every open and waiting trade of the accounts and the journal, a row each. */
export function useHomeRows(terminal: boolean) {
  const { isPublic } = usePublicMode();
  const status = useTerminalStatus(terminal && !isPublic);
  const accounts = terminal && !isPublic ? status.data?.accounts ?? [] : [];
  const own = useAccountSettings();
  const settings = own.data;
  const books = useQueries({ queries: accounts.map((a) => ({
    queryKey: [`/api/terminal/book?account=${encodeURIComponent(a.name)}`],
    refetchInterval: 15000,
  })) });
  const propr = useQuery<LiveData>({ queryKey: PROPR_LIVE, enabled: !isPublic, refetchInterval: 15000 });
  const live = propr.data?.enabled ? propr.data : null;
  const desk = useQuery<Desk>({ queryKey: PROPR_DESK, enabled: !!live && !isPublic, refetchInterval: 30000 });
  const hl = useQuery<HlCoachLive>({ queryKey: HL_COACH, enabled: !isPublic, refetchInterval: 15000 });
  const coaches = hl.data?.enabled ? hl.data : null;
  const follow = useFollow(!isPublic);
  const ownit = follow.data && ownitListed(follow.data) ? follow.data : null;
  // Which positions are one trade on several accounts.
  const boarded = (!!live || !!coaches || !!ownit) && !isPublic;
  const board = useQuery<Board>({ queryKey: ["/api/call-sheet/accounts"], enabled: boarded, refetchInterval: 15000 });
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
  if (own.isError) issues.push("Account settings");
  if (marks.isError) issues.push("Prices");
  // It says which of his own trades are a coach's.
  if (boarded && board.isFetched && !board.data) issues.push("Accounts");
  if (propr.isError || (live && (desk.isError || !live.at || Date.now() - live.at > 300000))) issues.push("Propr");
  books.forEach((q, i) => {
    const a = accounts[i];
    const book = q.data as Book | undefined;
    if (q.isError || a.error) issues.push(a.name);
    if (!book) return;
    ready.add(a.name);
    const source = a.name + (a.env === "testnet" ? " · Testnet" : "");
    const { venue: whose, fee } = moneyOf(settings, a.name);
    const venue: Venue | undefined = a.env === "testnet" ? "test" : whose;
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
      positions.push({ venue, old:q.isError || !!a.error || undefined, unit:originalRisk || (match && riskStop ? Math.abs((match.t.entryPrice - riskStop) * p.amt) : 0) || undefined, fee, desk:{ account:a.name, id:match?.t.id }, opened:match ? Date.parse(match.t.entryTime) : undefined, r, guarded, stop:nearest(true), target:nearest(false),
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
      orders.push({ venue, desk:{ account:a.name, id:pending?.id }, parent: exit ? pos.key : undefined, pending: opening, tradeId:waitingSetId(a.name, pending?.setId),
        extraTargets:armed?.targets.slice(1).map(t => Number(t.stopPrice)).filter(px => px > 0),
        ticker: !pos && !o.reduceOnly && !o.closePosition ? tickerUrl(a.name, o.symbol) : undefined,
        entry:pending?.entryPrice ?? pos?.price, mark:pos?.mark, stop:pending ? Number(armed?.stop.stopPrice) || pending.initialStop : opening ? null : pos?.stop, target:pending ? Number(armed?.targets[0]?.stopPrice) || pending.initialTarget : opening ? null : pos?.target,
        key:JSON.stringify([a.name,o.symbol,o.orderId]), market:o.symbol, source, href:marketLink(o.symbol, a.name, o.positionSide),
        short:pos ? pos.side === "short" : o.positionSide === "SHORT" || (o.positionSide === "BOTH" && o.side === "SELL"),
        side:opening ? o.side === "BUY" ? "long" : "short" : o.side.toLowerCase(), kind:o.type.toLowerCase().replaceAll("_"," "), price:o.stopPrice || o.price, size:o.closePosition ? null : o.origQty - o.executedQty });
    }
  });
  // The coaches' sub-account has its own record, should the journal follow its wallet too.
  const follows = new Set((settings ?? []).filter((s) => coaches?.sub && s.wallet?.toLowerCase() === coaches.sub.toLowerCase()).map((s) => s.name));
  // A connected account's book includes unmanaged positions and protective orders.
  // Never count its journal copy a second time.
  for (const t of all.data ?? []) {
    if (t.paper || (t.status !== "open" && t.status !== "pending")) continue;
    const ref = parseTerminalRef(t.terminal);
    if (ref?.venue === "binance" && ready.has(ref.account)) continue;
    if (coaches && t.account && follows.has(t.account) && coachTrade(coaches, t)) continue;
    const mark = marks.data?.[t.id];
    const ledger = t.status === "open" && t.fills?.length ? positionLedger(t) : null;
    const value = t.status === "open" && mark ? stillOn(t,mark.price) : null;
    (t.status === "open" ? positions : orders).push({ ...moneyOf(settings, t.account), unit:plannedRisk(t) ?? undefined, old:t.status === "open" && (mark?.stale || marks.isError) || undefined, opened:t.status === "open" ? Date.parse(t.entryTime) : undefined, pending:t.status === "pending", tradeId:waitingSetId(t.account, t.setId), refs:["journal:" + t.id], desk:ref?.venue === "binance" ? { account:ref.account, id:t.id } : undefined, entry:t.entryPrice, r:value?.r, pnl:value?.pnl, mark:t.status === "pending" && (mark?.stale || marks.isError) ? undefined : mark?.price, stop:currentStop(t), target:t.initialTarget, key:"journal-" + t.id, market:t.symbol, side:t.direction, source:t.account ? t.account + " · Journal" : "Journal",
      price:ledger?.avgEntry ?? t.entryPrice, size:ledger?.openQty ?? positionQty(t), multiplier:t.pointValue ?? 1, href:"/trade/" + t.id, kind:"Entry" });
  }
  const personalOpen = positions.length;
  const personalOrders = orders.length;
  const theirs = coaches ? coachRows(coaches, undefined, !!settings && !follows.size) : null;
  if (hl.isError || (coaches && coachesStale(coaches))) issues.push(COACHES_HL);
  if (follow.isError || (ownit && ownitStale(ownit))) issues.push(OWNIT);
  const sourceOf = (id?: string | null) => id ? isHand(id) ? "Propr · Manual" : "Propr · Auto" : "Propr";
  // One no trade here is on was opened on Propr itself.
  const byOf = (list: { id: string; source: string; forced?: unknown }[]) => list.length ? list.map((t) => opener(t.source, isHand(t.id) || !!t.forced)) : [{ me: true }];
  const href = "/calls/propr";
  if (live && desk.data?.positions && desk.data.orders) {
    for (const p of desk.data.positions) {
      // Several trades can share one position: it began with the first, and its profit is measured against what they risked together.
      const sharing = live.trades.filter((x) => x.state === "open" && (x.id === p.trade || x.positionId === p.id));
      const t = sharing[0];
      const risk = sharing.reduce((sum, x) => sum + x.ticket.risk, 0);
      const r = risk > 0 ? p.pnl / risk : null;
      const began = sharing.flatMap((x) => x.filledAt ? [x.filledAt] : []);
      positions.push({ refs:sharing.map((x) => x.id), by:byOf(sharing.length ? sharing : live.trades.filter((x) => x.id === p.trade)), gap:t?.gap, opened:began.length ? Math.min(...began) : undefined, key:"p-"+p.id, href, market:t?.instrument ?? p.coin, side:p.side, source:sourceOf(p.trade ?? t?.id),
        price:p.entry, size:p.qty, pnl:p.pnl, mark:p.mark, r, stop:p.stop, target:p.target,
        initialRisk:risk || undefined, fee:t ? feeOf(t.ticket) : PROPR_FEE, liveRisk:desk.isError ? null : deskRisk(p,desk.data),
        management:!propr.isError && !desk.isError && !desk.isPaused && !propr.isPaused ? managedPosition(p,desk.data,live.trades,live.at,desk.dataUpdatedAt) : undefined });
    }
    for (const o of desk.data.orders) {
      const t = live.trades.find((t) => t.id === o.trade);
      // The server says which position an exit guards: one that came with an entry still waiting guards none yet.
      const own = o.position ? desk.data.positions.find((p) => p.id === o.position) : undefined;
      const pos = own ?? desk.data.positions.find((p) => p.coin === o.coin && p.side === o.side && !!o.trade && p.trade === o.trade);
      const pending = o.kind === "entry";
      const exit = own && !pending;
      orders.push({ refs:pending && o.trade ? [o.trade] : undefined, by:byOf(t ? [t] : []), parent: exit ? "p-" + own.id : undefined, groupId:o.groupId, tradeId:pending && o.trade ? JSON.stringify(["propr",o.trade]) : undefined, key:"o-"+o.id, href, market:o.coin, side:o.side, source:sourceOf(o.trade), price:o.price, size:o.qty, kind:o.kind,
        pending, coin:!pos ? o.coin : undefined, entry:pending ? o.price : pos?.entry, mark:pos?.mark,
        stop:pending ? t?.mine?.stop ?? t?.stop : pos?.stop, target:pending ? t?.noTarget ? null : t?.mine?.target ?? t?.ticket.target : pos?.target });
    }
  } else if (live) {
    for (const t of live.trades) {
      if (t.state === "done") continue;
      // Its own part of a position it shares.
      const p = livePart(t, live.positions.find((x) => x.id === t.positionId));
      (t.state === "open" ? positions : orders).push({ refs:[t.id], by:byOf([t]), gap:t.gap, opened:t.filledAt, key:"p-"+t.id, href, market:t.instrument, side:t.ticket.side, source:sourceOf(t.id),
        liveRisk:t.state === "open" ? null : undefined, initialRisk:t.ticket.risk, fee:feeOf(t.ticket), pending:t.state === "resting", coin:t.state === "resting" ? t.ticket.coin : undefined, entry:t.fill ?? t.ticket.entry, r:p && t.ticket.risk > 0 ? p.pnl / t.ticket.risk : null, stop:t.state === "open" ? t.stop : t.mine?.stop ?? t.stop, target:t.noTarget ? null : t.mine?.target ?? t.ticket.target, price:t.fill ?? t.ticket.entry, size:p?.qty ?? t.ticket.size, pnl:p?.pnl, mark:p?.mark, kind:"Entry" });
    }
  }
  if (theirs) {
    positions.push(...theirs.open);
    orders.push(...theirs.waiting);
  }
  if (ownit) {
    const its = ownitRows(ownit, live?.trades);
    positions.push(...its.open);
    orders.push(...its.waiting);
  }
  for (const [rows, n] of [[positions, personalOpen], [orders, personalOrders]] as const)
    for (const row of rows.slice(n)) row.venue = row.source === COACHES_HL ? "hl" : row.source === OWNIT ? "ownit" : "propr";
  markCopied([...positions, ...orders], board.data);
  // An account that did not answer: its prices are not of now.
  for (const row of positions.slice(personalOpen)) if (row.venue !== "ownit" && issues.includes(row.venue === "hl" ? COACHES_HL : "Propr")) row.old = true;
  const mids = useOrderMids(isPublic ? [] : [...orders, ...positions].flatMap(r => r.coin ? [r.coin] : []));
  const tickers = isPublic ? [] : [...new Set(orders.flatMap(r => r.ticker ? [r.ticker] : []))];
  const quotes = useQueries({ queries: tickers.map(url => ({
    queryKey: [url], refetchInterval: 15_000, retry: false,
    select: (data: Ticker) => data.mark ?? data.last,
  })) });
  if (ownit) for (const [i, row] of positions.entries()) if (row.source === OWNIT) {
    const mid = row.coin ? mids[row.coin] : undefined;
    // Its page may have been read hours ago: a price of now is from elsewhere.
    const at = ownitMarked(row, mid);
    positions[i] = { ...at, old: at.mark !== mid && ownitStale(ownit) };
  }
  // What each would leave if it was closed now.
  for (const [i, row] of positions.entries()) positions[i] = closedNow(row);
  for (const row of orders) {
    if (row.coin) row.mark = mids[row.coin];
    if (row.ticker) {
      const q = quotes[tickers.indexOf(row.ticker)];
      if (q?.isSuccess && q.data != null && q.data > 0) row.mark = q.data;
    }
  }
  const loading = all.isLoading || own.isLoading || (terminal && status.isLoading) || books.some((b) => b.isLoading) || propr.isLoading || hl.isLoading || follow.isLoading || (!!live && desk.isLoading);
  // Accounts that never answered: what is on them is not known, not even which markets. One of a firm can be in the journal and the Terminal too.
  const silent: { name: string; venue?: Venue }[] = [];
  const mixed = (name: string) => silent.push({ name }, ...(settings?.some((x) => x.kind === "evaluation") ? [{ name, venue: "firm" as const }] : []));
  if (all.isError && !all.data) mixed("Journal");
  if (terminal && status.isError && !status.data) mixed("Terminal");
  books.forEach((q, i) => {
    if (!q.data && (q.isError || accounts[i].error) && accounts[i].env !== "testnet") silent.push({ name: accounts[i].name, venue: moneyOf(settings, accounts[i].name).venue });
  });
  if (hl.isError && !hl.data) silent.push({ name: COACHES_HL, venue: "hl" });
  if ((propr.isError && !propr.data) || (live && desk.isError && !desk.data)) silent.push({ name: "Propr", venue: "propr" });
  // A page of half a day ago is no longer listed: positions that were on it may still be on.
  if ((follow.isError && !follow.data) || (ownit ? !ownit.page : follow.data?.page?.positions.length)) silent.push({ name: OWNIT, venue: "ownit" });
  return { silent, board: board.data, isPublic, accounts, journal, live, coaches, ownit, positions, orders, issues, loading, /** Nothing to add up yet: no prices, or not told whose each account or trade is. */ unsummed: marks.isLoading || (boarded && !board.isFetched) || !settings };
}

/** The rows with their exits, the waiting ones as the trades they belong to, and a trade on several accounts as one. */
export function bookOf(shown: Row[], waiting: Row[], board?: Board) {
  const { exits, separate } = groupExits(shown, waiting);
  const { plans, unmatched } = waitingPlans(separate);
  return { open: oneTrade<Row>(shown.map(p => ({ ...p, exits: exits.get(p.key) })), board), plans, waiting: oneTrade<Row>(plans, board), unmatched };
}

/** On the Terminal: the trade it was opened with, as its row stands now. Null once it is no longer there. */
export function HomeTradeFeed({ trade, onView }: { trade: Pick<TradeView, "key" | "refs" | "market" | "gap">; onView: (v: TradeView | null) => void }) {
  const { board, isPublic, positions, orders, loading, issues } = useHomeRows(true);
  const book = bookOf(positions, orders, board);
  const view = isPublic ? null : viewOf(trade, book.open, book.waiting, issues) ?? (loading ? undefined : null);
  const said = JSON.stringify(view);
  useEffect(() => {
    if (view !== undefined) onView(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [said, onView]);
  return null;
}

export default function TradingHome({ terminal }: { terminal: boolean }) {
  const { silent, board, isPublic, accounts, journal, live, coaches, ownit, positions, orders, issues, loading, unsummed } = useHomeRows(terminal);
  const { data: settings = [] } = useAccountSettings();
  const everyTrade = useAllTrades().data;
  const onOwnit = useFollow(!isPublic).data;
  const was = useMemo(() => isPublic ? [] : closedPlaces({ journal: everyTrade, settings, propr: live?.trades, coaches, ownit: onOwnit, with: board?.with }), [isPublic, everyTrade, settings, live?.trades, coaches, onOwnit, board?.with]);
  const all = [...positions, ...orders, ...was];
  const onProp = (rows: { venue?: Venue }[]) => rows.some((r) => listed("Prop", r.venue));
  const hasProp = !!live || !!ownit || onProp([...positions, ...orders, ...silent]);
  const filters = HOME_FILTERS.filter((f) => f === "Hyperliquid" ? coaches || all.some((r) => r.copied) : f === "Ownit" ? ownit || was.some((r) => r.venue === "ownit") : f === "Prop" ? hasProp || onProp(was) : true);
  const [chosen, setFilter] = useState<HomeFilter>("All");
  const [openPicked, setOpenPicked] = useState<string>();
  const [waitingPicked, setWaitingPicked] = useState<string>();
  const openFold = useFold("home-open");
  const waitingFold = useFold("home-waiting");
  const closedFold = useFold("home-closed");
  const [closedPicked, setClosedPicked] = useState<string>();
  const alone = openFold[0] !== waitingFold[0];
  // The list clicked first is on top while they are not side by side, so what was clicked doesn't move away.
  const [waitingLeads, setWaitingLeads] = useState(!waitingFold[0]);
  // An account that is not listed any more is not left chosen.
  const filter = filters.includes(chosen) ? chosen : "All";
  const personal = (journal.data ?? []).filter((t) => !t.paper && t.status === "closed");
  const fees = new Set(settings.filter((a) => a.makerFee > 0 || a.takerFee > 0).map((a) => a.name.trim().toLowerCase()));
  const gaps = journalHealth(personal, Date.now(), fees);
  const stats = aggregate(statTrades(personal));
  const missing = personal.filter((t) => !isReviewed(t));
  const shown = positions.filter((r) => listed(filter, r.venue, !!r.copied));
  const pendingOrders = orders.filter((r) => listed(filter, r.venue, !!r.copied));
  const { open, plans, waiting, unmatched } = bookOf(shown, pendingOrders, board);
  const closed = useMemo(() => closedTogether(was.filter((r) => listed(filter, r.venue, !!r.copied)), board?.with), [was, filter, board?.with]);
  const sums = (["real", "prop"] as const)
    .filter(m => m === "prop" ? hasProp && ["All", "Prop", OWNIT].includes(filter) : !["Prop", OWNIT].includes(filter))
    .map(money => {
      const missing = silent.filter(x => listed(money === "prop" ? "Prop" : "Personal", x.venue) &&
        (listed(filter, x.venue) || x.name === "Journal")).map(x => x.name);
      return {
        money, missing, coverage: openCoverage(open, money, missing.length > 0),
        risk: openRisk(open, money), pnl: openPnl(open, money),
      };
    });
  const charted = open.some((r) => r.key === openPicked) || waiting.some((r) => r.key === waitingPicked);
  usePositionBars(terminal && !isPublic, shown.map(onChart), plans.map(onChart));
  const partial = otherIssues(issues.filter((x) => x !== "Prices" && x !== "Accounts"), !!ownit);
  const old = ownit && ownitAge(ownit);
  // A named exclusion under a total already explains the missing account.
  // Keep the separate warning for stale data and for sources outside this filter.
  const excluded = new Set(loading || unsummed ? [] : sums.flatMap(s => s.missing));
  const unsure = issues.filter(x => !(old && x === OWNIT) && !excluded.has(x));
  // The journal follows his own Hyperliquid accounts by their wallets.
  const venueOf = (account: string): Logo | null =>
    account === "Propr" ? "propr" : account === OWNIT ? "ownit" : account === COACHES_HL || settings.some((a) => a.wallet && a.name === account) ? "hyperliquid" : null;
  const props = { alone, venueOf, filter, board, loading, partial, open: terminal ? { account: accounts[0]?.name } : undefined };
  if (isPublic) return <div className="space-y-4"><h1>Home</h1><p>Account details are hidden in public mode.</p><Link className={link} href="/journal">Journal</Link></div>;
  return (
    <div className="space-y-3 lg:space-y-5" data-testid="trading-home">
      <div className="grid min-w-0 items-start gap-x-7 gap-y-2 lg:grid-cols-2">
        <div className="min-w-0 space-y-1 lg:space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-display text-2xl font-semibold">Home</h1>
            <div className="flex items-center gap-4">
              <Link className={link} href="/journal">Journal <ArrowUpRight size={14}/></Link>
              <Link className="inline-flex min-h-9 items-center gap-1 rounded-sm bg-primary px-3 text-[13px] font-semibold text-primary-foreground hover:bg-primary/90" href="/journal/log"><Plus size={15}/>Log trade</Link>
            </div>
          </div>
          <fieldset className="account-filter">
            <legend className="sr-only">Filter positions and orders</legend>
            {filters.map(f => (
              <label key={f}>
                <input type="radio" name="home-account" value={f} checked={filter === f} onChange={() => setFilter(f)} />
                <span>{f}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <OpenSums loading={loading || unsummed} sums={sums}/>
      </div>
      <ExecutionHealth board={board}/>
      {old && <p role="status" className="text-xs text-amber-500" data-testid="ownit-age">{old}</p>}
      {unsure.length > 0 && <p role="status" className="text-xs text-amber-500">Missing or stale data · {unsure.join(", ")}</p>}
      <div className={columns}>
        <BookRows rows={open} fold={[openFold[0], () => { if (!charted) setWaitingLeads(false); openFold[1](); }]} picked={openPicked} setPicked={(key) => { if (!charted && !alone) setWaitingLeads(false); setOpenPicked(key); }} {...props}/>
        <BookRows rows={waiting} orders fold={[waitingFold[0], () => { if (!charted) setWaitingLeads(true); waitingFold[1](); }]} picked={waitingPicked} setPicked={(key) => { if (!charted && !alone) setWaitingLeads(true); setWaitingPicked(key); }} first={waitingLeads && (charted || alone)} {...props}/>
        <BookRows over rows={closed} fold={closedFold} picked={closedPicked} setPicked={setClosedPicked} {...props}/>
      </div>
      {!!unmatched.length && <details className={panel}>
        <summary className={`${title} cursor-pointer py-3 hover:text-primary`}>Unlinked orders <span className="ml-1 font-mono text-[13px] font-normal text-muted-foreground">{unmatched.length}</span></summary>
        {unmatched.map(o => <Link key={o.key} className="flex flex-wrap gap-3 px-4 py-2 text-xs hover:bg-secondary" href={o.href}>
          <b>{o.market}</b> {o.side} · {orderName(o.kind)} · {number(o.price)} · {o.source} ↗
        </Link>)}
      </details>}
      <div className={columns}>
        <section className={panel}>
          <div className="flex min-h-12 items-center justify-between"><h2 className={title}>Performance</h2><Link className={link} href="/stats">Stats <ArrowUpRight size={14}/></Link></div>
          <dl className="grid grid-cols-2 gap-3 border-t border-border py-3 text-xs [&_dt]:text-muted-foreground sm:grid-cols-[1.4fr_1fr_0.8fr_1.2fr]">
            <div><dt>Chapter P&amp;L</dt><dd className={`${figure} ${tone(stats.totalPnL)}`}>{stats.count ? fmtMoney(stats.totalPnL) : "—"}</dd></div>
            <div><dt>Closed trades</dt><dd className={figure}>{journal.data ? stats.count : "—"}</dd></div>
            <div><dt>Win rate</dt><dd className={figure}>{stats.measured ? Math.round(stats.winRate * 100) + "%" : "—"}</dd></div>
            <div><dt>Propr today</dt><dd className={`${figure} ${tone(live?.day)}`}>{live?.day == null ? "—" : fmtMoney(live.day)}</dd></div>
          </dl>
        </section>
        <section className={panel}>
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-2">
            <h2 className={title}>Personal journal</h2>
            <Link href={missing.length ? "/journal/review" : "/journal"} className={link}>{missing.length ? "Review trades" : "View journal"} <ArrowUpRight size={14}/></Link>
          </div>
          <p className="border-t border-border py-3 text-sm">{!journal.data ? "Journal unavailable" : missing.length ? `${missing.length} closed ${missing.length === 1 ? "trade" : "trades"} to review` : "All closed trades reviewed"}</p>
          {gaps.length > 0 && (
            <div className="divide-y divide-border/60 border-t border-border/60">
              {gaps.map((g) => <Link key={g.kind} href={`/trade/${g.trades[0].id}/edit`} title={HEALTH_LABELS[g.kind].why} className="flex min-h-10 items-center justify-between gap-3 text-[13px] hover:text-primary">
                {HEALTH_LABELS[g.kind].title}<span className="font-mono tabular-nums">{g.trades.length}</span>
              </Link>)}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
