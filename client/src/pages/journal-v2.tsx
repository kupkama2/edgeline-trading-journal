import { statTrades } from "@/lib/stat-trades";
import { QueryError } from "@/components/error-boundary";
import { TrackedGateBanner } from "@/components/gate-card";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useCloseCardPaste } from "@/lib/close-paste";
import { saysAnythingAboutClose, type CloseCard } from "@shared/close-card";
import { useToast } from "@/hooks/use-toast";
import type { PositionRow } from "@shared/positions-read";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ChevronDown,
  ClipboardPaste,
  EyeOff,
  SlidersHorizontal,
} from "lucide-react";
import {
  useAllTrades,
  useTrades,
  useMistakeTags,
  useAccountSettings,
  useMarks,
} from "@/lib/data";
import { filterByScope, scopeActive, useStyleFilter } from "@/lib/style-filter";
import type { TradeWithTags } from "@shared/schema";
import { fmtMoney, fmtR } from "@shared/metrics";
import { scorecard } from "@shared/scorecard";
import { groupByDay, dayLabel } from "@shared/verdict";
import { owedOutcome } from "@shared/aftermath";
import { journalHealth } from "@shared/health";
import { openRisk } from "@shared/exposure";
import { DailyGuardCard, useDailyStats, useTiltGuard } from "@/components/daily-guard";
import { dayKey } from "@shared/review";
import { ReviewDebtBanner, ReviewGate, useReviewPressure } from "@/components/review-debt";
import { Spark } from "@/components/scorecard-card";
import { StyleSwitcher } from "@/components/style-switcher";
import { MissedTradeDialog } from "@/components/missed-trade";
import { ResolveTradeDialog } from "@/components/resolve-trade";
import type { ImportCandidate } from "@shared/import-parse";
import { NewTradeCard } from "@/components/new-trade-card";
import { ClosedTradeRowV2, OpenTradeRowV2 } from "@/components/trade-rows-v2";
import { splitOpen, type ManagedWhy } from "@shared/managed";
// Opened, not landed on: these arrive when asked for (lib/lazy-parts.tsx).
import { FillDialog, ImportTradesDialog, PartFallback, TradeBody, TradeEditor } from "@/lib/lazy-parts";
import { PendingTradeRow } from "@/components/trade-rows";
import { PairRow, journalLines } from "@/components/pair-line";
import { OwedCard } from "@/components/owed-card";
import { HealthCard } from "@/components/health-card";
import { useSideBySide } from "@/hooks/use-mobile";
import { ScalpLog } from "@/components/scalp-log";
import { useOutcomeWatch } from "@/lib/outcome-watch";

/**
 * The journal, quiet.
 *
 * Same data, same numbers, far less of it on screen. The organising idea is
 * that a journal page has exactly two jobs — let you log what just happened,
 * and let you find the trade you are thinking about — and that everything
 * which is neither of those is a card you scroll past every day until you stop
 * seeing any of them. So the advisory cards are folded into one line of chips
 * that open on demand, the figures are one strip rather than a scorecard, and
 * a closed trade is four things on a row.
 *
 * Two things deliberately keep their full voice. The tilt meter, because a
 * fail-safe you made smaller is a fail-safe you removed: the moment the meter
 * leaves calm, the whole guard card comes back at full size. And the entry
 * form, because logging is the one thing this page is FOR.
 */

/** How many days of closes are shown before you ask for the rest. */
const DAY_PREVIEW = 3;

/* ============================== figures =============================== */

/** One figure: the number, and the word for what it is. Nothing else. */
function Fig({
  label,
  value,
  tone = "",
  testId,
}: {
  label: string;
  value: string;
  tone?: string;
  testId?: string;
}) {
  return (
    <div className="min-w-0">
      <div className={`font-mono text-sm font-medium leading-tight tabular-nums [overflow-wrap:anywhere] sm:text-base lg:text-lg ${tone}`} data-testid={testId}>
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
    </div>
  );
}

/**
 * The day and the record, side by side.
 *
 * V1 opens with a scorecard: four figures, each with its arithmetic under it,
 * a sparkline and a verdict. All of that is genuinely good and it is also a
 * thing you read once a week, not every time you open the page — so here it is
 * six numbers and a link to the page where the working lives.
 */
function FiguresStrip({ trades }: { trades: TradeWithTags[] }) {
  /*
   * Today reads the SCOPED list, the same one the day groups below are built
   * from, so the figure at the top of the page and the "Today" header further
   * down can never disagree about what today came to.
   *
   * It used to read the day list the guard uses, which forces the book to
   * "both" — so today's money always counted tilt while the day header never
   * did, and the same page showed two different answers. The guard still gets
   * the forced list, because a tilt meter that cannot see tilt trades is not a
   * meter; but that is the guard's business, not this strip's.
   */
  const s = useDailyStats(trades);
  const card = useMemo(() => scorecard(statTrades(trades)), [trades]);

  return (
    <Card className="rounded-none border-x-0 border-y border-border bg-transparent py-3" data-testid="card-figures" data-tour="journal-figures">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <Fig
          label="today"
          value={s.total ? fmtMoney(s.pnl) : "—"}
          tone={!s.total ? "text-muted-foreground" : s.pnl >= 0 ? "text-gain" : "text-loss"}
          testId="fig-today"
        />
        <Fig
          label={s.total === 1 ? "trade today" : "trades today"}
          value={s.total ? `${s.wins}W ${s.losses}L` : "0"}
          testId="fig-today-count"
        />
        <Fig
          label="net R"
          value={card.count ? fmtR(card.totalR) : "—"}
          tone={!card.count ? "text-muted-foreground" : card.totalR >= 0 ? "text-gain" : "text-loss"}
          testId="fig-total-r"
        />
        <Fig
          label="net"
          value={card.count ? fmtMoney(card.totalPnL) : "—"}
          tone={!card.count ? "text-muted-foreground" : card.totalPnL >= 0 ? "text-gain" : "text-loss"}
          testId="fig-total-pnl"
        />
        <Fig
          label="win rate"
          value={card.measured ? `${Math.round(card.winRate * 100)}%` : "—"}
          testId="fig-win-rate"
        />
        <Fig
          label="per trade"
          value={card.measured ? fmtR(card.expectancyR) : "—"}
          tone={!card.measured ? "text-muted-foreground" : card.expectancyR >= 0 ? "text-gain" : "text-loss"}
          testId="fig-expectancy"
        />
      </div>
      {/* The curve stays, because it is the one thing here that is a SHAPE
          rather than a number: six figures tell you where the record stands
          and only the line tells you how it got there — a flat month and a
          round trip through a drawdown come to the same totals. Shorter than
          V1's and without its labels; the working is a click away. */}
      {card.curve.length > 1 && (
        <div className="mt-3" data-testid="v2-curve">
          <Spark curve={card.curve} up={card.totalR >= 0} className="h-12 w-full sm:h-16" />
        </div>
      )}
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/50 pt-1">
        <span className="text-[12px] text-muted-foreground">
          {card.count} closed{card.unmeasured > 0 ? ` · ${card.unmeasured} without a stop, so no R` : ""}
        </span>
        <Link
          href="/stats"
          className="flex min-h-8 shrink-0 items-center text-[12px] text-foreground/80 underline underline-offset-2 transition-colors hover:text-foreground hover:underline"
          data-testid="link-full-scorecard"
        >
          View stats →
        </Link>
      </div>
    </Card>
  );
}

/* ============================= attention ============================== */

/**
 * Everything the journal wants from you, on one line.
 *
 * V1 stacks three cards here — the week you owe, the trades whose outcome is
 * unanswered, the fields left blank — each of which is right to exist and none
 * of which needs to be open. A chip says how many; clicking it opens the card
 * that was always there. When there is nothing owed the line disappears
 * entirely, which is the state worth designing for.
 */
function Chip({
  tone,
  children,
  ...rest
}: {
  tone: "amber" | "red";
  children: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const tones = {
    amber: "border-amber-500/40 bg-amber-500/5 text-amber-500 hover:bg-amber-500/10",
    red: "border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/15",
  };
  return (
    <button
      type="button"
      className={`flex min-h-9 items-center rounded-md border px-2.5 py-1 sm:min-h-8 text-[12px] font-medium transition-colors ${tones[tone]}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function AttentionRow({
  closed,
  scoped,
  feeAccounts,
  onOpen,
}: {
  closed: TradeWithTags[];
  scoped: TradeWithTags[];
  feeAccounts: ReadonlySet<string>;
  onOpen: (t: TradeWithTags) => void;
}) {
  const [open, setOpen] = useState<"owed" | "health" | null>(null);
  const owed = owedOutcome(closed);
  const issues = journalHealth(scoped, Date.now(), feeAccounts);
  const missing = issues.reduce((n, i) => n + i.trades.length, 0);
  // The review owed is no longer a chip here: the banner above carries it,
  // day by day, and a second message about one debt is the one ignored.

  if (owed.length === 0 && missing === 0) return null;

  return (
    <div className="space-y-2" data-testid="attention-row">
      <div className="flex flex-wrap items-center gap-2">
        {owed.length > 0 && (
          <Chip
            tone="amber"
            onClick={() => setOpen((v) => (v === "owed" ? null : "owed"))}
            aria-expanded={open === "owed"}
            data-testid="chip-owed"
          >
            {owed.length} {owed.length === 1 ? "outcome" : "outcomes"} to check
          </Chip>
        )}
        {missing > 0 && (
          <Chip
            tone="amber"
            onClick={() => setOpen((v) => (v === "health" ? null : "health"))}
            aria-expanded={open === "health"}
            data-testid="chip-health"
          >
            {missing} missing
          </Chip>
        )}
      </div>
      {open === "owed" && <OwedCard trades={closed} onOpen={onOpen} />}
      {open === "health" && (
        <HealthCard trades={scoped} onOpen={onOpen} feeAccounts={feeAccounts} />
      )}
    </div>
  );
}

/* ================================ page ================================ */

export default function JournalV2() {
  const { data: trades, isLoading, isError, error, refetch } = useTrades();
  // Failed with nothing to show: said so, with a way to ask again. "Nothing open" would be a different, and wrong, statement.
  const loadFailed = isError && !trades;
  const { data: accountSettings = [] } = useAccountSettings();
  const feeAccounts = new Set(
    accountSettings
      .filter((a) => a.makerFee > 0 || a.takerFee > 0)
      .map((a) => a.name.trim().toLowerCase()),
  );
  const { data: marks, isError: marksFailed } = useMarks(
    (trades ?? []).some((t) => t.status === "open" && !t.contract?.trim()),
  );
  const { data: tags = [] } = useMistakeTags();
  const { activeStyleId, scope } = useStyleFilter();
  const sideBySide = useSideBySide();
  const [path, navigate] = useLocation();
  const openTrade = (t: TradeWithTags) => navigate(`/trade/${t.id}/edit`);

  const [importing, setImporting] = useState(false);
  const [loggingMissed, setLoggingMissed] = useState(false);
  const [resolving, setResolving] = useState<TradeWithTags | null>(null);
  const [filling, setFilling] = useState<{ trade: TradeWithTags; kind: "add" | "partial" } | null>(null);
  const [importSeed, setImportSeed] = useState<ImportCandidate[] | null>(null);
  const [positionsSeed, setPositionsSeed] = useState<PositionRow[] | null>(null);
  const [entryOpen, setEntryOpen] = useState(false);
  const [scalpOpen, setScalpOpen] = useState(false);
  // Shut by default. The filters are how you ask the record a question, and
  // most of the time you are not asking one — but a filter left on and out of
  // sight would silently change every number on the page, so the control says
  // when one is.
  const [filtersOpen, setFiltersOpen] = useState(false);
  /*
   * A trade opens IN the list rather than over it.
   *
   * The overlay is still there for a link arriving from somewhere else, but
   * clicking a row in the journal expands it in place the way the log card
   * expands: the page keeps its scroll, the rows around it stay where they
   * are, and closing it does not re-run the page you were already on. One at
   * a time — two expanded trades is a page you scroll rather than read.
   */
  const [openId, setOpenId] = useState<number | null>(null);
  /*
   * And the full editor is a state of the expanded trade, not a second place.
   * Most corrections never reach it: the figures inside answer to a
   * double-click. It is here for the fields a number box cannot hold — the
   * exit reason, the tags, a second target, the written note.
   */
  const [editingId, setEditingId] = useState<number | null>(null);
  const toggleTrade = (t: TradeWithTags) => {
    setEditingId(null);
    setPastedCard(null);
    setOpenId((cur) => (cur === t.id ? null : t.id));
  };

  /*
   * A screenshot pasted while a trade is open belongs to that trade, not to
   * a new one. The trade's gallery keeps the picture (its own listener), and
   * this reads it the way the trade window does: a fills table or a position
   * card that says how the trade ended opens the editor with the exit filled
   * in. Only with nothing open — or the new-trade form opened on purpose —
   * does a paste start a new trade (NewTradeCard stands down otherwise).
   */
  const { toast: pasteToast } = useToast();
  const [pastedCard, setPastedCard] = useState<CloseCard | null>(null);
  const expandedTrade = openId != null ? (trades ?? []).find((t) => t.id === openId) ?? null : null;
  useCloseCardPaste({
    trade: expandedTrade,
    enabled: expandedTrade != null && editingId == null && !entryOpen && !path.startsWith("/trade/"),
    surface: "panel",
    onCard: (c) => {
      if (!expandedTrade) return;
      if (!saysAnythingAboutClose(c)) {
        if (expandedTrade.status !== "closed")
          pasteToast({
            title: `Attached to ${expandedTrade.symbol}`,
            description: "Nothing in it to close the trade with — a fills table or a position card is what gets read.",
          });
        return;
      }
      setPastedCard(c);
      setEditingId(expandedTrade.id);
    },
    onError: (message) =>
      pasteToast({ title: "Couldn't read that screenshot", description: message, variant: "destructive" }),
  });

  /*
   * Folding it away without finding the row again: a click anywhere outside
   * the open trade, or Esc. Not while the full editor is open — a stray click
   * should not throw away an edit — and not for a click inside something the
   * trade itself opened on top of the page (a dialog, a dropdown, a toast),
   * which renders outside it but belongs to it.
   */
  useEffect(() => {
    if (openId == null || editingId != null || filling || resolving || path.startsWith("/trade/")) return;
    const OVERLAY =
      '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper], [data-sonner-toaster], ol[tabindex="-1"]';
    const onDown = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (!el?.closest) return;
      if (el.closest(`[data-trade-open="${openId}"]`) || el.closest(OVERLAY)) return;
      // Mid-sentence in the trade's own note or a figure: a stray tap outside must not fold it away with the words in it.
      const typing = document.activeElement as HTMLElement | null;
      if (typing && (typing.tagName === "TEXTAREA" || typing.tagName === "INPUT") && typing.closest(`[data-trade-open="${openId}"]`)) return;
      setOpenId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = document.activeElement;
      if (el?.closest(OVERLAY)) return;
      // Esc in a text box belongs to the box.
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable)) return;
      setOpenId(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openId, editingId, filling, resolving, path]);
  const [showClosed, setShowClosed] = useState(true);
  const [allDays, setAllDays] = useState(false);

  const scoped = useMemo(() => filterByScope(trades ?? [], scope), [trades, scope]);
  // The day is the day: the guard reads every trade taken today, tilt
  // included, whichever book the rest of the page is showing.
  // Every chapter: a fresh start mid-session must not reset today's loss
  // stop or tilt lock — the guard is about the day, not the record.
  const { data: everyTrade } = useAllTrades();
  const dayTrades = useMemo(
    () => filterByScope(everyTrade ?? [], { ...scope, book: "both" }),
    [everyTrade, scope],
  );
  const open = useMemo(
    () =>
      scoped
        .filter((t) => t.status === "open")
        .sort((a, b) => b.entryTime.localeCompare(a.entryTime)),
    [scoped],
  );
  // The ones that want a decision first; majority out or risk off below them.
  const { toManage, managed } = useMemo(() => splitOpen(open), [open]);
  const pending = useMemo(() => scoped.filter((t) => t.status === "pending"), [scoped]);
  const closed = useMemo(() => scoped.filter((t) => t.status === "closed"), [scoped]);
  const days = useMemo(() => groupByDay(closed), [closed]);
  const exposure = useMemo(() => openRisk(scoped), [scoped]);
  const filtered = scopeActive(scope);

  // The fail-safe. Everything else on this page got quieter; this one gets
  // exactly as loud as it was, the moment there is anything to be loud about.
  const tilt = useTiltGuard(dayTrades);
  const guardLoud = tilt.meter.state !== "calm" || tilt.locked;

  useOutcomeWatch(closed.length > 0);
  const review = useReviewPressure();
  /*
   * Whether a day is reviewed, by the same rule its review page uses: every
   * trade it finished, tilt and passes included. The rows shown here are the
   * filtered book, so "every row reviewed" said "reviewed" over a day the
   * review page still counted as 3 of 4.
   */
  const reviewedDays = useMemo(() => {
    const owed = new Set([...review.debt.days.map((d) => d.key), ...(review.debt.today.length ? [dayKey(new Date())] : [])]);
    return new Set(days.map((g) => g.key).filter((k) => !owed.has(k)));
  }, [days, review.debt]);

  const shown = allDays ? days : days.slice(0, DAY_PREVIEW);

  /**
   * The expanded trade, under the row it belongs to.
   *
   * Indented and railed so it reads as belonging to the row above rather than
   * as the next item in the list — the same gesture the log card makes when it
   * opens.
   */
  /** A pair's legs as one line, opened on its lead leg; the trade underneath it carries the pair. */
  const pairRow = (x: Extract<ReturnType<typeof journalLines>[number], { kind: "pair" }>) => (
    <div key={`pair-${x.id}`} data-trade-open={openId === x.id ? x.id : undefined}>
      <PairRow line={x} expanded={openId === x.id} onSelect={() => toggleTrade(x.lead)} />
      {panel(x.lead)}
    </div>
  );
  const openRows = (list: TradeWithTags[], why: (t: TradeWithTags) => ManagedWhy | null = () => null) =>
    journalLines(list, marks).map((x) => (x.kind === "pair" ? pairRow(x) : openRow(x.t, why(x.t), x.share)));
  const openRow = (t: TradeWithTags, why: ManagedWhy | null = null, share = 1) => (
    <div key={t.id} data-trade-open={openId === t.id ? t.id : undefined}>
      <OpenTradeRowV2
        t={t}
        share={share}
        mark={marksFailed && marks?.[t.id] ? { ...marks[t.id], stale: true } : marks?.[t.id] ?? null}
        managed={why}
        expanded={openId === t.id}
        onSelect={() => toggleTrade(t)}
        onEdit={() => {
          setOpenId(t.id);
          setEditingId(t.id);
          setPastedCard(null);
        }}
        onResolve={() => setResolving(t)}
        onAdd={() => setFilling({ trade: t, kind: "add" })}
        onTake={() => setFilling({ trade: t, kind: "partial" })}
      />
      {panel(t)}
    </div>
  );

  const panel = (t: TradeWithTags) =>
    openId !== t.id ? null : (
      <div
        className="ml-2 mt-1 rounded-md border border-primary/30 bg-card/60 p-3 sm:p-4"
        data-testid={`panel-trade-${t.id}`}
        /* A click inside the trade is not a click on the row, and the rows
           above and below both open on click. Without this, correcting a
           figure would collapse the thing being corrected. */
        onClick={(e) => e.stopPropagation()}
      >
        {/* No header of its own: TradeBody's is the sticky one and carries
            the way out. A bar here as well put the ticker on screen three
            times — row, bar, header — with two sets of the same buttons. */}
        <Suspense fallback={<PartFallback />}>
        {editingId === t.id ? (
          /* Cancel returns to the trade rather than closing the panel, which
             is the right destination: you came from the trade. */
          <TradeEditor
            trade={t}
            card={pastedCard}
            onClose={() => {
              setEditingId(null);
              setPastedCard(null);
            }}
          />
        ) : (
          <TradeBody
            trade={t}
            onEdit={() => (setPastedCard(null), setEditingId(t.id))}
            onResolve={() => setResolving(t)}
            onFill={(kind) => setFilling({ trade: t, kind })}
            onDeleted={() => setOpenId(null)}
            onDismiss={() => {
              setEditingId(null);
              setOpenId(null);
            }}
          />
        )}
        </Suspense>
      </div>
    );

  return (
    <div className="space-y-3 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold tracking-tight">Journal</h1>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className={`h-9 px-1.5 text-xs sm:h-8 sm:px-2 ${
              filtered ? "text-primary" : "text-muted-foreground"
            }`}
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            aria-label="Filters"
            title={filtered ? "A filter is on — this page is a subset" : "Styles, accounts, sources, book"}
            data-testid="button-toggle-filters"
          >
            <SlidersHorizontal className="hidden sm:block" />
            {filtered ? "Filtered" : "Filter"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-9 px-1.5 text-xs sm:h-8 sm:px-2 text-muted-foreground"
            onClick={() => setLoggingMissed(true)}
            aria-label="Log a missed trade"
            data-testid="button-open-missed"
          >
            <EyeOff className="hidden sm:block" />
            Missed trade
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-9 px-1.5 text-xs sm:h-8 sm:px-2 text-muted-foreground"
            onClick={() => setImporting(true)}
            data-testid="button-open-import"
          >
            <ClipboardPaste className="hidden sm:block" />
            Import
          </Button>
        </div>
      </div>

      {filtersOpen && <StyleSwitcher />}

      {/* The review owed. With enforcement on and something late, the gate
          takes the figures' place, and the record below stays shut too. */}
      {review.shut ? <ReviewGate pressure={review} what="Your record and today's figures" /> : <FiguresStrip trades={scoped} />}
      <ReviewDebtBanner pressure={review} />

      {guardLoud && <DailyGuardCard trades={dayTrades} tags={tags} styleId={activeStyleId} />}

      {/* A position the tracker found, asked the gate after the fact. */}
      <TrackedGateBanner trades={scoped} />

      <AttentionRow
        closed={closed}
        scoped={scoped}
        feeAccounts={feeAccounts}
        onOpen={openTrade}
      />

      <div
        className={`grid items-start gap-5 ${
          entryOpen && sideBySide
            ? "grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"
            : "grid-cols-1"
        }`}
      >
        {/* Two ways in, two buttons. Shut, they are a pair of short labels on
            one line — the page should not spend a third of its height on two
            things you are not currently doing. Whichever you open takes the
            row to itself, because a half-width form is a worse form. */}
        <div
          className={
            entryOpen || scalpOpen ? "space-y-3" : "grid grid-cols-2 items-start gap-3"
          }
          data-testid="log-row"
        >
          <NewTradeCard
            onOrdersDetected={(rows) => {
              setImportSeed(rows);
              setImporting(true);
            }}
            onPositionsDetected={(rows) => {
              setPositionsSeed(rows);
              setImporting(true);
            }}
            onExpandedChange={setEntryOpen}
            narrow={sideBySide}
            compact
          />
          {/* Hidden while the setup form is open: it would sit under a tall
              form as an orphan, and the two are alternatives anyway. */}
          {!entryOpen && <ScalpLog compact onOpenChange={setScalpOpen} />}
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold tracking-tight">Open</h2>
            <span className="min-w-0 text-right font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="text-open-count">
              {open.length}
              {exposure.trades > 0 && (
                <>
                  {" · "}
                  {/* Amber, not the loss colour: this is what the stops would cost, not money lost. */}
                  <span className="font-semibold text-amber-500" data-testid="open-risk-r">
                    {fmtR(-exposure.r)}
                  </span>{" "}
                  <span className="font-semibold text-amber-500" data-testid="open-risk-dollars">
                    {fmtMoney(-exposure.dollars)}
                  </span>{" "}
                  at risk
                  {exposure.oneWay.side && exposure.trades > 1 &&
                    (exposure.long.trades === 0 || exposure.short.trades === 0) && (
                      <span className="text-amber-500" data-testid="open-risk-one-way">
                        {" "}· all one way
                      </span>
                    )}
                </>
              )}
            </span>
          </div>
          {isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : loadFailed ? (
            <QueryError what="Your trades" error={error} onRetry={() => void refetch()} testId="journal-load-error" />
          ) : open.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">Nothing open.</p>
          ) : (
            <div className="border-t border-border">
              {openRows(toManage)}
              {toManage.length === 0 && (
                <p className="px-3 py-1.5 text-xs text-muted-foreground" data-testid="text-nothing-to-manage">
                  Nothing left to manage — every open trade is majority out or risk off.
                </p>
              )}
            </div>
          )}
          {/* Lower down, not gone: still open, still in the risk figure above,
              one click from the trade. */}
          {managed.length > 0 && (
            <div className="space-y-1.5 pt-1" data-testid="section-open-managed">
              <div className="flex items-baseline justify-between px-0.5">
                <h3 className="text-[12px] font-medium text-muted-foreground">Managed</h3>
                <span className="font-mono text-[11px] text-muted-foreground" data-testid="text-managed-count">
                  {managed.length} running · majority out or risk off
                </span>
              </div>
              <div className="opacity-80 transition-opacity hover:opacity-100">
                {openRows(managed.map((m) => m.t), (t) => managed.find((m) => m.t.id === t.id)?.why ?? null)}
              </div>
            </div>
          )}
        </div>
      </div>

      {pending.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold tracking-tight">Waiting to be filled</h2>
            <span className="font-mono text-[12px] text-muted-foreground" data-testid="text-pending-count">
              {pending.length} could open
            </span>
          </div>
          <div className="grid gap-2 [&>*]:min-w-0 md:grid-cols-2">
            {pending.map((t) => (
              <PendingTradeRow
                key={t.id}
                t={t}
                onEdit={() => openTrade(t)}
                onResolve={() => setResolving(t)}
              />
            ))}
          </div>
        </div>
      )}

      {/* The record. A day at a time, because that is the unit it happened in —
          which is also what lets every row underneath drop its timestamp. */}
      {!review.shut && (
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowClosed((v) => !v)}
            aria-expanded={showClosed}
            className="flex items-center gap-1.5 text-sm font-semibold tracking-tight transition-colors hover:text-primary"
            data-testid="button-toggle-closed-section"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${showClosed ? "" : "-rotate-90"}`}
            />
            Closed
          </button>
          <span className="font-mono text-[12px] text-muted-foreground">{closed.length} logged</span>
        </div>

        {showClosed &&
          (loadFailed ? null : closed.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">Nothing closed yet.</p>
          ) : (
            <>
              <div className="space-y-4">
                {shown.map((g, i) => (
                  <div key={g.key} data-testid={`day-${g.key}`} data-tour={i === 0 ? "journal-day" : undefined}>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border/50 px-3 pb-1">
                      <span className="text-xs font-semibold tracking-tight" data-testid={`day-label-${g.key}`}>
                        {dayLabel(g.date)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {g.trades.length}
                        {g.tilt > 0 ? ` · ${g.tilt} tilt` : ""}
                      </span>
                      <span className="ml-auto flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                        {g.r != null && (
                          <span className={g.r >= 0 ? "text-gain/80" : "text-loss/80"}>
                            {fmtR(g.r)}
                          </span>
                        )}
                        <span
                          className={`font-semibold ${g.pnl >= 0 ? "text-gain" : "text-loss"}`}
                          data-testid={`day-pnl-${g.key}`}
                        >
                          {fmtMoney(g.pnl)}
                        </span>
                        {/* Go over the day while you still remember it. Anything
                            done here is done for the week too — one flag. */}
                        <button
                          type="button"
                          onClick={() => navigate(`/review/day/${g.key}`)}
                          title="Go over this day's trades"
                          className={`rounded px-2.5 py-1.5 text-[12px] sm:px-1.5 sm:py-0.5 sm:text-[11px] uppercase tracking-wider transition-colors ${
                            reviewedDays.has(g.key)
                              ? "text-gain/80 hover:text-gain"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                          data-testid={`button-review-day-${g.key}`}
                        >
                          {reviewedDays.has(g.key) ? "reviewed" : "review"}
                        </button>
                      </span>
                    </div>
                    <div className="mt-1 space-y-0.5">
                      {journalLines(g.trades, marks).map((x) => {
                        if (x.kind === "pair") return pairRow(x);
                        const t = x.t;
                        return (
                        <div key={t.id} data-trade-open={openId === t.id ? t.id : undefined}>
                          <ClosedTradeRowV2
                            t={t}
                            share={x.share}
                            expanded={openId === t.id}
                            onSelect={() => toggleTrade(t)}
                            onEdit={() => {
                              setOpenId(t.id);
                              setEditingId(t.id);
                              setPastedCard(null);
                            }}
                          />
                          {panel(t)}
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              {days.length > DAY_PREVIEW && (
                <button
                  type="button"
                  onClick={() => setAllDays((v) => !v)}
                  className="text-[12px] text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                  data-testid="button-show-all-closed"
                >
                  {allDays
                    ? `Show only the last ${DAY_PREVIEW} days`
                    : `Show all ${days.length} days`}
                </button>
              )}
            </>
          ))}
      </div>
      )}

      <ImportTradesDialog
        open={importing}
        seedRows={importSeed}
        seedPositions={positionsSeed}
        onClose={() => {
          setImporting(false);
          setImportSeed(null);
          setPositionsSeed(null);
        }}
      />
      <ResolveTradeDialog trade={resolving} onClose={() => setResolving(null)} />
      <MissedTradeDialog open={loggingMissed} onClose={() => setLoggingMissed(false)} />
      <FillDialog
        trade={filling?.trade ?? null}
        kind={filling?.kind ?? "partial"}
        onClose={() => setFilling(null)}
      />
    </div>
  );
}
