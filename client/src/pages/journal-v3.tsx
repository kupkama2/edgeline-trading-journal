import { TradeExpansion } from "@/components/trade-expansion";
import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLayout } from "@/lib/layout";
import { Link, useLocation } from "wouter";
import { ClipboardPaste, EyeOff, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryError } from "@/components/error-boundary";
import { TrackedGateBanner } from "@/components/gate-card";
import { useAccountSettings, useAllTrades, useMarks, useMistakeTags, useTrades } from "@/lib/data";
import { filterByScope, scopeActive, useStyleFilter } from "@/lib/style-filter";
import { DailyGuardCard, useTiltGuard } from "@/components/daily-guard";
import { ReviewDebtBanner, ReviewGate, useReviewPressure } from "@/components/review-debt";
import { StyleSwitcher } from "@/components/style-switcher";
import { MissedTradeDialog } from "@/components/missed-trade";
import { ResolveTradeDialog } from "@/components/resolve-trade";
import { ClosedTradeRowV2, OpenTradeRowV2 } from "@/components/trade-rows-v2";
import { PendingTradeRow } from "@/components/trade-rows";
import { PairRow, PairSection, journalLines } from "@/components/pair-line";
import { ReviewRow } from "@/components/review-row";
import { QuickEntryBar } from "@/components/v3/quick-entry";
import { AttentionRow } from "@/pages/journal-v2";
import { FillDialog, ImportTradesDialog } from "@/lib/lazy-parts";
import { useOutcomeWatch } from "@/lib/outcome-watch";
import type { TradeWithTags } from "@shared/schema";
import { fmtMoney, fmtR } from "@shared/metrics";
import { dayLabel, groupByDay } from "@shared/verdict";
import { openRisk } from "@shared/exposure";
import { splitOpen } from "@shared/managed";
import { dayKey, isReviewed } from "@shared/review";
import { nextUnreviewed, stepSelection } from "@shared/journal-select";

// The chart library is the heaviest thing on the page: fetched once the page is up.
const TradeChart = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.TradeChart })));

/**
 * V5 expands the selected trade inside the list. V3 and V4 keep their pane below the list.
 *
 * The same record as the V2 journal, drawn from the same rows and hooks. What
 * differs is where a trade opens: not as a panel pushed into the list, but
 * in a pane under it that is always there and always holds whichever row is
 * selected. A closed trade's pane is its review, the very one the day's
 * review page uses, so going over the week is J, a sentence, a verdict, and
 * on to the next one, with the list never leaving the screen.
 *
 * Logging is one line at the top (components/v3/quick-entry). The full form
 * is one press away and is where the bar sends anything it will not decide.
 */
const DAY_PREVIEW = 5;
type Show = "all" | "open" | "unreviewed";

export default function JournalV3() {
  const { data: trades, isLoading, isError, error, refetch } = useTrades();
  const loadFailed = isError && !trades;
  const { data: accountSettings = [] } = useAccountSettings();
  const feeAccounts = useMemo(() => new Set(accountSettings.filter((a) => a.makerFee > 0 || a.takerFee > 0).map((a) => a.name.trim().toLowerCase())), [accountSettings]);
  const focus = useLayout().version === "v5";
  const { data: marks, isError: marksFailed } = useMarks((trades ?? []).some((t) => (t.status === "open" || (focus && t.status === "pending")) && !t.contract?.trim()));
  const { data: tags = [] } = useMistakeTags();
  const { activeStyleId, scope } = useStyleFilter();
  const [path, navigate] = useLocation();
  const [logging, setLogging] = useState(path === "/journal/log");
  const [tools, setTools] = useState(false);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [loggingMissed, setLoggingMissed] = useState(false);
  const [resolving, setResolving] = useState<TradeWithTags | null>(null);
  const [filling, setFilling] = useState<{ trade: TradeWithTags; kind: "add" | "partial" } | null>(null);
  const [show, setShow] = useState<Show>(focus && path === "/journal/review" ? "unreviewed" : "all");
  const [waiting,setWaiting] = useState(false);
  const [allDays, setAllDays] = useState(false);

  const scoped = useMemo(() => filterByScope(focus ? (trades ?? []).filter((t) => !t.paper) : trades ?? [], scope), [trades, scope, focus]);
  // The guard reads the whole day, tilt included, whichever book the page is showing.
  const { data: everyTrade } = useAllTrades();
  const dayTrades = useMemo(() => filterByScope(everyTrade ?? [], { ...scope, book: "both" }), [everyTrade, scope]);
  const open = useMemo(() => scoped.filter((t) => t.status === "open").sort((a, b) => b.entryTime.localeCompare(a.entryTime)), [scoped]);
  const { toManage, managed } = useMemo(() => splitOpen(open), [open]);
  const pending = useMemo(() => scoped.filter((t) => t.status === "pending"), [scoped]);
  const closed = useMemo(() => scoped.filter((t) => t.status === "closed"), [scoped]);
  const exposure = useMemo(() => openRisk(scoped), [scoped]);
  const filtered = scopeActive(scope);

  const tilt = useTiltGuard(dayTrades);
  const guardLoud = tilt.meter.state !== "calm" || tilt.locked;
  useOutcomeWatch(closed.length > 0);
  const review = useReviewPressure();

  const unreviewed = useMemo(() => closed.filter((t) => !isReviewed(t)), [closed]);
  const days = useMemo(() => groupByDay(show === "unreviewed" ? unreviewed : closed), [show, closed, unreviewed]);
  // Whether a day is reviewed, by the rule its review page uses: every trade it finished, whatever book is on screen.
  const reviewedDays = useMemo(() => {
    const owed = new Set([...review.debt.days.map((d) => d.key), ...(review.debt.today.length ? [dayKey(new Date())] : [])]);
    return new Set(days.map((g) => g.key).filter((k) => !owed.has(k)));
  }, [days, review.debt]);
  const shownDays = show === "open" || review.shut ? [] : allDays || show === "unreviewed" ? days : days.slice(0, DAY_PREVIEW);
  const shownOpen = show === "unreviewed" ? [] : [...toManage, ...managed.map((m) => m.t)];

  // A pair's legs are one line, opened on its lead leg.
  const openLines = useMemo(() => journalLines(shownOpen, marks), [shownOpen, marks]);
  const dayLines = useMemo(() => new Map(shownDays.map((g) => [g.key, journalLines(g.trades, marks)])), [shownDays, marks]);
  // V5 expands the selected row. A filtered-out choice must never open a different trade.
  const order = useMemo(() => [
    ...openLines.map(x => x.id),
    ...(focus && waiting && show !== "unreviewed" ? pending.map(t => t.id) : []),
    ...shownDays.flatMap(g => (dayLines.get(g.key) ?? []).map(x => x.id)),
  ], [openLines, shownDays, dayLines, focus, show, pending, waiting]);
  const [picked, setPicked] = useState<number | null>(null);
  const previous = useRef(path);
  const [entryKey, setEntryKey] = useState(0);
  useEffect(() => {
    const from = previous.current;
    previous.current = path;
    if (!focus) return;
    if (path === "/journal/review") {
      setLogging(false);
      setShow("unreviewed");
    } else if (from === "/trade/new" && /^\/trade\/\d+$/.test(path)) {
      setLogging(false);
      setEntryKey((n) => n + 1);
      setShow("all");
      setPicked(Number(path.split("/").pop()));
    } else if (from.startsWith("/journal") && path.startsWith("/journal") && from !== path) {
      setLogging(path === "/journal/log");
      setShow("all");
    }
  }, [path, focus]);
  const selected = picked != null && order.includes(picked) ? picked : focus ? null : (order[0] ?? null);
  // A trade picked while it waits, such as one just logged: its folded group opens, or it could not show.
  useEffect(() => {
    if (focus && picked != null && pending.some((t) => t.id === picked)) setWaiting(true);
    // Only as it is picked or arrives: folded again by hand, it stays folded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, picked, pending.some((t) => t.id === picked)]);
  // V3/V4 keep one pane after the entire list. An explicit choice should
  // reveal it even when the list is several screens tall.
  const pane = useRef<HTMLDivElement>(null);
  const revealPane = (id: number) => {
    setPicked(id);
    requestAnimationFrame(() => {
      const node = pane.current;
      if (!node || node.dataset.tradeId !== String(id)) return;
      node.focus({ preventScroll: true });
      const { top } = node.getBoundingClientRect();
      // The sticky header can wrap onto three lines on a phone.
      const header = node.closest('[data-testid="shell-v3"]')?.querySelector(":scope > header");
      const inset = (header?.getBoundingClientRect().bottom ?? 0) + 8;
      if (top < inset || top > window.innerHeight / 2) window.scrollBy({ top: top - inset });
    });
  };
  const toggle = (id: number) => {
    if (focus) setPicked(id === selected ? null : id);
    else revealPane(id);
  };
  const selectedTrade = selected == null ? null : (scoped.find((t) => t.id === selected) ?? null);
  const unreviewedIds = useMemo(() => new Set(unreviewed.map((t) => t.id)), [unreviewed]);
  const next = nextUnreviewed(order, selected, unreviewedIds);
  // Reviewing a trade removes it from this list and selects the next row.
  const listed = useRef(order);
  useLayoutEffect(() => {
    const was = listed.current;
    listed.current = order;
    if (!focus || show !== "unreviewed" || picked == null || order.includes(picked)) return;
    const at = was.indexOf(picked);
    const left = scoped.find((t) => t.id === picked);
    if (at < 0 || !left || !isReviewed(left)) return;
    const to = was.slice(at + 1).find((id) => order.includes(id)) ?? order[0];
    // The button just pressed went with its row, and the focus with it: go to the next trade, so nobody grades it
    // without seeing which it is. Someone already typing elsewhere stays there.
    if (to != null && document.activeElement === document.body) moveTo(to);
    else setPicked(to ?? null);
  }, [order, focus, show, picked, scoped]);
  // Keep the keyboard on the new row after J/K or Next to review, away from trade actions.
  const focusRow = (id: number) => {
    const row = document.querySelector(`[data-row="${id}"]`);
    row?.querySelector<HTMLElement>("[aria-expanded]")?.focus({ preventScroll: true });
    if (!focus) row?.scrollIntoView({ block: "center" });
  };
  const moveTo = (id: number) => {
    if (!focus && pane.current?.contains(document.activeElement)) return revealPane(id);
    setPicked(id);
    // In V3 and V4 the row only comes into view: with the focus on it, Enter would open the pane instead of the trade.
    if (focus) focusRow(id);
    else document.querySelector(`[data-row="${id}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const goNext = () => {
    if (next == null) return;
    moveTo(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.isComposing || path.startsWith("/trade/") || e.ctrlKey || e.metaKey || e.altKey || !order.length) return;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || el.closest?.('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"],[cmdk-root]'))) return;
      const k = e.key.toLowerCase();
      if (k === "j" || k === "k") {
        const to = stepSelection(order, selected, k === "j" ? 1 : -1);
        if (to == null) return;
        moveTo(to);
      } else if (e.key === "]") {
        goNext();
      } else if (!focus && e.key === "Enter" && selected != null && el?.tagName !== "BUTTON" && el?.tagName !== "A") {
        navigate(`/trade/${selected}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, selected, next, navigate, focus, path]);

  const editTrade = (t: TradeWithTags) => navigate(`/trade/${t.id}/edit`);
  const listFilter = (id: Show, label: string) => (
    <button
      type="button"
      onClick={() => setShow(id)}
      aria-pressed={show === id}
      className={`-mb-px min-h-10 border-b-2 px-1 text-xs font-medium transition-colors sm:px-2 ${show === id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
      data-testid={`journal-show-${id}`}
    >
      {label}
    </button>
  );

  const extraTools = (
    <>
      <Button variant="ghost" size="sm" className="h-9 px-1.5 text-xs sm:h-8 sm:px-2 text-muted-foreground" onClick={() => setLoggingMissed(true)} aria-label="Log a missed trade" data-testid="button-open-missed">
        <EyeOff className="hidden sm:block" />
        Missed trade
      </Button>
      <Button variant="ghost" size="sm" className="h-9 px-1.5 text-xs sm:h-8 sm:px-2 text-muted-foreground" onClick={() => setImporting(true)} data-testid="button-open-import">
        <ClipboardPaste className="hidden sm:block" />
        Import
      </Button>
    </>
  );
  const paneAction = "min-h-9 min-w-8 font-medium text-foreground underline-offset-2 hover:underline sm:min-h-8";
  const journalActions = selectedTrade && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {/* A pair shares a row but the actions here apply to the selected leg. */}
      {(!focus || selectedTrade.pairId) && (
        <h2 className="min-w-0 text-base font-bold [overflow-wrap:anywhere]">
          {selectedTrade.symbol} <span className="font-normal text-muted-foreground">{selectedTrade.direction}</span>{" "}
          <span className="text-[11px] font-normal text-muted-foreground">
            {selectedTrade.status === "closed" ? (isReviewed(selectedTrade) ? "reviewed" : "not reviewed yet") : selectedTrade.status}
          </span>
        </h2>
      )}
      <div role="group" aria-label="Trade actions" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs max-sm:w-full">
        {!focus && (
          <button type="button" className="min-h-9 text-muted-foreground hover:text-foreground sm:min-h-8" onClick={() => focusRow(selectedTrade.id)} data-testid="pane-back">
            ↑ Back to row
          </button>
        )}
        {selectedTrade.status === "open" && (
          <>
            <button type="button" className={paneAction} aria-label="Take partial" onClick={() => setFilling({ trade: selectedTrade, kind: "partial" })} data-testid="pane-take">
              Take<span className="hidden sm:inline"> partial</span>
            </button>
            <button type="button" className={paneAction} onClick={() => setFilling({ trade: selectedTrade, kind: "add" })} data-testid="pane-add">
              Add
            </button>
            <button type="button" className={paneAction} onClick={() => editTrade(selectedTrade)} data-testid="pane-close">
              Close or edit
            </button>
          </>
        )}
        {focus && selectedTrade.status === "closed" && (
          <button type="button" className={paneAction} onClick={() => editTrade(selectedTrade)}>Edit record</button>
        )}
        <Link href={`/trade/${selectedTrade.id}`} className="ml-auto inline-flex min-h-9 items-center rounded-md border border-border px-2 font-medium hover:bg-secondary sm:min-h-8" data-testid="pane-open">
          Open trade
        </Link>
      </div>
    </div>
  );
  const detail = selectedTrade && (
    <Card
      ref={focus ? undefined : pane}
      tabIndex={focus ? undefined : -1}
      data-trade-id={selectedTrade.id}
      role="region"
      aria-label={`${selectedTrade.symbol} ${selectedTrade.direction} ${selectedTrade.status}`}
      className={focus ? "space-y-3 border-0 bg-transparent shadow-none" : "space-y-3 border-card-border bg-card p-3 focus-visible:ring-2 focus-visible:ring-ring sm:p-4"}
      data-testid="journal-pane"
    >
      {!focus && journalActions}
      {!focus && selectedTrade.pairId && <PairSection trade={selectedTrade} />}
      {selectedTrade.status === "closed" ? (
        /* The review itself: the same row the day's review page uses, chart up, so nothing is written twice or differently. */
        <ReviewRow embedded={focus} key={selectedTrade.id} trade={selectedTrade} chartOpen />
      ) : (
        <Suspense fallback={<p className="py-10 text-center text-xs text-muted-foreground">Loading the chart…</p>}>
          <TradeChart key={selectedTrade.id} trade={selectedTrade} />
        </Suspense>
      )}
      {focus && journalActions}
      {focus && selectedTrade.pairId && <PairSection trade={selectedTrade} />}
      {closed.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <span className="text-xs text-muted-foreground" data-testid="pane-progress">
            {unreviewed.length === 0 ? "All trades reviewed." : `${closed.length - unreviewed.length} of ${closed.length} reviewed`}
          </span>
          {next != null && (
            <Button size="sm" variant="outline" className="h-9 sm:h-8" onClick={goNext} data-testid="pane-next">
              Next to review <span className="ml-2 hidden font-mono text-[11px] text-muted-foreground sm:inline">]</span>
            </Button>
          )}
        </div>
      )}
    </Card>
  );
  const inlineDetail = (id: number) => focus && selectedTrade?.id === id && (
    <TradeExpansion symbol={selectedTrade.symbol} onClose={() => setPicked(null)}>
      {detail}
    </TradeExpansion>
  );

  return (
    <div className="space-y-3 sm:space-y-4" data-testid="page-journal-v3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-xl font-bold tracking-tight">Journal</h1>
          {!focus && <span className="hidden font-mono text-[11px] text-muted-foreground lg:inline">J K move · Enter opens · ] next to review · N full form</span>}
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className={`h-9 px-1.5 text-xs sm:h-8 sm:px-2 ${filtered ? "text-primary" : "text-muted-foreground"}`} onClick={() => setFiltersOpen((x) => !x)} aria-expanded={filtersOpen} data-testid="button-toggle-filters">
            <SlidersHorizontal className="hidden sm:block" />
            {filtered ? "Filtered" : "Filter"}
          </Button>
          {focus ? (
            <>
              <Button variant="ghost" size="sm" className="h-9 px-1.5 text-xs sm:h-8 sm:px-2" aria-expanded={tools} onClick={() => setTools(!tools)}>More</Button>
              <Button size="sm" className="h-9 px-2 text-xs sm:h-8 sm:px-3" aria-expanded={logging} onClick={() => setLogging(!logging)}>{logging ? "Hide form" : "+ Log trade"}</Button>
            </>
          ) : extraTools}
        </div>
      </div>

      {focus && tools && <div className="flex justify-end gap-2">{extraTools}</div>}
      {filtersOpen && <StyleSwitcher />}
      {review.shut && <ReviewGate pressure={review} what="Your record" />}
      {(!focus || (review.mode === "enforce" && review.debt.level === "overdue")) && <ReviewDebtBanner pressure={review} />}
      {guardLoud && <DailyGuardCard trades={dayTrades} tags={tags} styleId={activeStyleId} />}
      <TrackedGateBanner trades={scoped} />
      {(!focus || tools) && <AttentionRow closed={closed} scoped={scoped} feeAccounts={feeAccounts} onOpen={editTrade} />}

      <div hidden={focus && !logging}>
        {focus && <p className="mb-2 text-xs text-muted-foreground">Record a filled trade. No order will be sent.</p>}
        <QuickEntryBar key={entryKey} onLogged={(id) => {
          if (focus) { setShow("all"); setLogging(false); }
          setPicked(id);
        }} />
      </div>

      <div className="space-y-4">
      {/* ------------------------------- the list ------------------------------ */}
      <div className="space-y-2" data-testid="journal-list">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border sm:gap-x-4">
          {listFilter("all", "All")}
          {(!focus || open.length > 0 || pending.length > 0 || show === "open") && listFilter("open", `Open ${open.length}`)}
          {listFilter("unreviewed", `To review ${unreviewed.length}`)}
          {exposure.trades > 0 && (
            <span className="ml-auto whitespace-nowrap py-1 text-xs text-muted-foreground" data-testid="text-open-count">
              {/* Amber marks risk. The selected list never changes total exposure. */}
              <span className="font-mono font-semibold text-amber-500">{exposure.r.toFixed(2)}R</span> at risk
            </span>
          )}
        </div>

        {isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : loadFailed ? (
          <QueryError what="Your trades" error={error} onRetry={() => void refetch()} testId="journal-load-error" />
        ) : (
          <>
            {show !== "unreviewed" && (
              <div className="space-y-1.5">
                {shownOpen.length === 0 && (!focus || show === "open" || !closed.length) && <p className="px-3 py-2 text-xs text-muted-foreground">Nothing open.</p>}
                {openLines.map((x) => {
                  if (x.kind === "pair")
                    return (
                      <div key={`pair-${x.id}`} data-row={x.id}>
                        <PairRow line={x} expanded={x.id === selectedTrade?.id} onSelect={() => toggle(x.id)} />
                        {inlineDetail(x.id)}
                      </div>
                    );
                  const t = x.t;
                  return (
                  <div key={t.id} data-row={t.id}>
                    <OpenTradeRowV2
                      t={t}
                      share={x.share}
                      mark={marksFailed && marks?.[t.id] ? { ...marks[t.id], stale: true } : marks?.[t.id] ?? null}
                      managed={managed.find((m) => m.t.id === t.id)?.why ?? null}
                      expanded={t.id === selectedTrade?.id}
                      onSelect={() => toggle(t.id)}
                      onEdit={() => editTrade(t)}
                      onResolve={() => setResolving(t)}
                      onAdd={() => setFilling({ trade: t, kind: "add" })}
                      onTake={() => setFilling({ trade: t, kind: "partial" })}
                    />
                    {inlineDetail(t.id)}
                  </div>
                  );
                })}
              </div>
            )}

            {show !== "unreviewed" && pending.length > 0 && (
              <div className="space-y-1.5">
                {focus ? <button type="button" onClick={()=>setWaiting(!waiting)} aria-expanded={waiting} className="min-h-9 w-full rounded-md border px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-secondary">
                  {waiting ? "▾" : "▸"} Waiting to fill · {pending.length}
                </button> : <p className="px-0.5 text-xs font-medium text-muted-foreground">Waiting to be filled · {pending.length}</p>}
                <div className={focus ? "space-y-1.5" : "grid gap-2 [&>*]:min-w-0 md:grid-cols-2"}>
                  {(!focus || waiting) && pending.map((t) => (
                    <div key={t.id} data-row={t.id}>
                      <PendingTradeRow expanded={focus ? selected === t.id : undefined} onSelect={focus ? () => toggle(t.id) : undefined}
                        mark={marksFailed || marks?.[t.id]?.stale ? undefined : marks?.[t.id]?.price} t={t} onEdit={() => editTrade(t)} onResolve={() => setResolving(t)} />
                      {inlineDetail(t.id)}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {show === "unreviewed" && unreviewed.length === 0 && <p className="px-3 py-2 text-sm text-gain">All trades reviewed.</p>}
            {shownDays.map((g, i) => (
              <div key={g.key} data-testid={`day-${g.key}`} data-tour={i === 0 ? "journal-day" : undefined}>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border/50 px-3 pb-1">
                  <span className="text-xs font-semibold tracking-tight">{dayLabel(g.date)}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {g.trades.length}
                    {g.tilt > 0 ? ` · ${g.tilt} tilt` : ""}
                  </span>
                  {(!focus || g.trades.length > 1) && <span className="ml-auto flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                    {g.r != null && <span className={g.r >= 0 ? "text-gain/80" : "text-loss/80"}>{fmtR(g.r)}</span>}
                    <span className={`font-semibold ${g.pnl >= 0 ? "text-gain" : "text-loss"}`}>{fmtMoney(g.pnl)}</span>
                    <span className={`text-[11px] uppercase tracking-wider ${reviewedDays.has(g.key) ? "text-gain/80" : "text-amber-500"}`} data-testid={`day-state-${g.key}`}>
                      {reviewedDays.has(g.key) ? "reviewed" : "to review"}
                    </span>
                  </span>}
                </div>
                <div className="mt-1 space-y-0.5">
                  {(dayLines.get(g.key) ?? []).map((x) =>
                    x.kind === "pair" ? (
                      <div key={`pair-${x.id}`} data-row={x.id}>
                        <PairRow line={x} expanded={x.id === selectedTrade?.id} onSelect={() => toggle(x.id)} />
                        {inlineDetail(x.id)}
                      </div>
                    ) : (
                      <div key={x.id} data-row={x.id}>
                        <ClosedTradeRowV2 t={x.t} share={x.share} expanded={x.id === selectedTrade?.id} onSelect={() => toggle(x.id)} onEdit={() => editTrade(x.t)} />
                        {inlineDetail(x.id)}
                      </div>
                    ),
                  )}
                </div>
              </div>
            ))}
            {show === "all" && !review.shut && days.length > DAY_PREVIEW && (
              <button type="button" onClick={() => setAllDays((x) => !x)} className="min-h-9 text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline" data-testid="button-show-all-closed">
                {allDays ? `Show only the last ${DAY_PREVIEW} days` : `Show all ${days.length} days`}
              </button>
            )}
          </>
        )}
      </div>

      {!focus && detail}

      </div>

      <ImportTradesDialog open={importing} seedRows={null} seedPositions={null} onClose={() => setImporting(false)} />
      <ResolveTradeDialog trade={resolving} onClose={() => setResolving(null)} />
      <MissedTradeDialog open={loggingMissed} onClose={() => setLoggingMissed(false)} />
      <FillDialog trade={filling?.trade ?? null} kind={filling?.kind ?? "partial"} onClose={() => setFilling(null)} />
    </div>
  );
}
