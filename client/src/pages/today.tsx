import { SymbolIcon } from "@/components/symbol-icon";
import { VenueMarks, readOwnitSends, venuesOf } from "@/lib/venue-marks";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { reportFailure } from "@/lib/report";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ArrowDownRight, ArrowUpRight, Check, ChevronRight } from "lucide-react";
import { SEEN_EVENT, followedSeen, markFollowedSeen } from "@/components/followed-chip";
import { Textarea } from "@/components/ui/textarea";
import { useAccountSettings, useDailyNotes, useMarks, useMistakeTags, useSaveDailyNote, useTrades } from "@/lib/data";
import { useReviewPressure } from "@/components/review-debt";
import { owedOutcome } from "@shared/aftermath";
import { journalHealth } from "@shared/health";
import { useGuardRails } from "@/lib/prefs";
import { store } from "@/lib/scoped-storage";
import { useLayout } from "@/lib/layout";
import type { SessionResponse } from "@/components/login-gate";
import { calendarWarning, type CalendarView } from "@/lib/calendar-view";
import type { MoveEvent } from "@shared/position-moves";
import { edgeScore } from "@shared/edge-score";
import { fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { needsYou, standingBar, todayBoard, waitingStanding, type OpenLine, type Tally } from "@shared/today";
import { planTickers } from "@shared/plan-tickers";
import { waitingSets } from "@shared/trade-sets";
import { TodayEditBar } from "@/components/today-edit";
import { PairLegs, PairLine } from "@/components/pair-line";
import { foldPairs, pairLead, pairResult, type PairResult } from "@shared/pair-pnl";
import { initialRiskOnTrade } from "@shared/exposure";
import { parsePlanRead, type PlanItem, type PlanRead } from "@shared/plan-read";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { PlanFocus } from "@/components/plan-chart";

// The chart library is the heaviest thing on the page: fetched once the page is up, not before it.
const TodayCalls = lazy(() => import("@/components/call-sheet/today-calls"));
const TradeChart = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.TradeChart })));
const PlanChart = lazy(() => import("@/components/plan-chart"));

/**
 * Home under the V3 layout: everything the session needs at a glance, and
 * nothing that needs a click to be read. What is open and what it risks,
 * the day's plan and events, the score, and the way into the once-a-day
 * round of the portfolio pages.
 *
 * In R throughout, and no price is written without its chart: a level on
 * its own is a number to misread, so levels stay on the trade's chart.
 */
const localDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA");
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const tone = (r: number | null | undefined) => (r == null || r === 0 ? "text-muted-foreground" : r > 0 ? "text-gain" : "text-loss");
/** A size of risk, not a result: no sign. */
const risk = (r: number) => `${r.toFixed(1)}R`;
const usd = (n: number) => fmtAmount(n, 0);
/** A closed trade's day: today, a weekday within the week, a date before that. */
const closedOn = (iso: string, now: number) => {
  const at = new Date(iso).getTime();
  if (localDay(at) === localDay(now)) return "today";
  return now - at < 6 * 86400_000 ? new Date(at).toLocaleDateString([], { weekday: "short" }) : new Date(at).toLocaleDateString([], { day: "numeric", month: "short" });
};
const section = "min-w-0 space-y-3 border-t border-foreground/30 pt-3";
const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="font-display text-lg font-semibold leading-6">{children}</h2>;
// At phone widths the range needs its own line, including when a quote is missing.
const tradeColumns = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_8rem_6rem] sm:py-1.5";
const rangeColumn = "min-w-0 max-sm:order-last max-sm:col-span-full";

function Tile({ label, value, sub, cls = "" }: { label: string; value: string; sub: string; cls?: string }) {
  return (
    <div className="min-w-0 last:col-span-2 sm:last:col-span-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`my-1 font-mono text-lg font-medium leading-tight tabular-nums lg:text-xl ${cls}`}>{value}</p>
      <p className="text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}
const tally = (t: Tally) => ({ value: t.trades ? fmtR(t.r, 1) : "0R", sub: `${t.trades ? `${fmtMoney(t.usd)} · ` : ""}${t.trades} ${t.trades === 1 ? "trade" : "trades"}`, cls: t.trades ? tone(t.r) : "text-muted-foreground" });

/** Price between the stop and the target: the stop's side shaded, a tick at the entry, a marker where price is. */
function StandingBar({ t }: { t: OpenLine }) {
  const bar = standingBar(t);
  if (!bar) return <span className="block text-[11px] text-muted-foreground">{t.toStopR == null ? "no stop set" : t.toTargetR == null ? "no target set" : "no live price"}</span>;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  return (
    <span className="block" aria-hidden title="stop · entry · target">
      <span className="relative block h-1.5 rounded-full bg-secondary">
        {bar.entry != null && <span className="absolute left-0 top-0 h-2 rounded-l-full bg-loss/40" style={{ width: pct(bar.entry) }} />}
        {/* How far it went since the entry: a faint band from the worst to the best, a thin tick at each end. */}
        {bar.worst != null && bar.best != null && bar.best > bar.worst && <span className="absolute top-0 h-2 bg-foreground/10" style={{ left: pct(bar.worst), width: `${((bar.best - bar.worst) * 100).toFixed(1)}%` }} />}
        {bar.worst != null && <span className="absolute -top-0.5 h-3 w-px -translate-x-1/2 bg-loss" style={{ left: pct(bar.worst) }} title={t.worstR != null ? `Worst ${fmtR(t.worstR, 1)}` : undefined} data-testid={`today-worst-${t.id}`} />}
        {bar.best != null && <span className="absolute -top-0.5 h-3 w-px -translate-x-1/2 bg-gain" style={{ left: pct(bar.best) }} title={t.bestR != null ? `Best ${fmtR(t.bestR, 1)}` : undefined} data-testid={`today-best-${t.id}`} />}
        {bar.entry != null && <span className="absolute -top-1 h-4 w-0.5 bg-muted-foreground" style={{ left: pct(bar.entry) }} />}
        <span className={`absolute -top-1 h-4 w-2 -translate-x-1/2 rounded-sm ${(t.openR ?? 0) >= 0 ? "bg-gain" : "bg-loss"}`} style={{ left: pct(bar.price) }} />
        <span className="absolute -top-1 right-0 h-4 w-0.5 bg-gain" />
      </span>
    </span>
  );
}

/** A waiting order on the same stop-to-target bar: the entry marked, and where price is now. */
function WaitingBar({ bar }: { bar: ReturnType<typeof waitingStanding>["bar"] }) {
  if (!bar) return <span className="block text-[11px] text-muted-foreground">no stop or target set</span>;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  return (
    <span className="block" aria-hidden title="stop · entry · target">
      <span className="relative block h-1.5 rounded-full bg-secondary">
        <span className="absolute left-0 top-0 h-2 rounded-l-full bg-loss/40" style={{ width: pct(bar.entry) }} />
        {/* How far price went since the order was placed: a faint band, a thin tick each way. */}
        {bar.worst != null && bar.best != null && bar.best > bar.worst && <span className="absolute top-0 h-2 bg-foreground/10" style={{ left: pct(bar.worst), width: `${((bar.best - bar.worst) * 100).toFixed(1)}%` }} />}
        {bar.worst != null && <span className="absolute -top-0.5 h-3 w-px -translate-x-1/2 bg-loss" style={{ left: pct(bar.worst) }} />}
        {bar.best != null && <span className="absolute -top-0.5 h-3 w-px -translate-x-1/2 bg-gain" style={{ left: pct(bar.best) }} />}
        <span className="absolute -top-1 h-4 w-0.5 bg-muted-foreground" style={{ left: pct(bar.entry) }} />
        {bar.price != null && <span className="absolute -top-1 h-4 w-2 -translate-x-1/2 rounded-sm bg-foreground/80" style={{ left: pct(bar.price) }} />}
        <span className="absolute -top-1 right-0 h-4 w-0.5 bg-gain" />
      </span>
    </span>
  );
}

/** The day's plan: the day's own note, written here and read here all session. */
function Plan({ day }: { day: string }) {
  const notesQuery = useDailyNotes();
  const notes = notesQuery.data;
  const save = useSaveDailyNote();
  const saved = notes?.find((n) => n.day === day)?.body ?? "";
  const [text, setText] = useState<string | null>(null);
  // Plan is keyed by day. A save may finish after the next draft has been
  // started, even when that draft restores the original text.
  const typed = useRef<{ day: string; body: string } | null>(null);
  const sent = useRef<typeof typed.current>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const shown = text ?? saved;
  const dirty = text !== null && (text !== saved || save.isPending || saveFailed);
  useEffect(() => () => {
    const draft = typed.current;
    if (draft && draft !== sent.current) save.mutateAsync(draft).catch((err) => reportFailure("Plan", err));
  }, [save.mutateAsync]);
  // The tickers the plan names, with what to do with each, read as it is typed: the markets the journal has traded count as known.
  const { data: trades } = useTrades();
  const known = useMemo(() => new Set((trades ?? []).map((t) => t.symbol.toUpperCase().replace(/[-/]?(USDT|USDC|USD|PERP)$/, ""))), [trades]);
  const tickers = useMemo(() => planTickers(shown, known), [shown, known]);
  // The plan read by the model into what to get into, out of, watch, and the rest: made when it is saved, kept with the note.
  const note = notes?.find((n) => n.day === day);
  const read = parsePlanRead((note as { parsed?: string | null } | undefined)?.parsed, saved);
  const [reading, setReading] = useState<"idle" | "busy" | "failed">("idle");
  const [editing, setEditing] = useState(false);
  const [focus, setFocus] = useState<PlanFocus | null>(null);
  // Request one reading per saved revision, never while a newer edit is in progress.
  const requested = useRef<string | null>(null);
  useEffect(() => {
    if (!saved.trim() || read || text !== null || !note || save.isPending) return;
    const revision = JSON.stringify([note.updatedAt, saved]);
    if (requested.current === revision) return;
    requested.current = revision;
    setReading("busy");
    apiRequest("POST", `/api/daily-notes/${day}/read`)
      .then(() => queryClient.invalidateQueries({ queryKey: ["/api/daily-notes"] }))
      .then(() => { if (requested.current === revision) setReading("idle"); })
      .catch(() => { if (requested.current === revision) setReading("failed"); });
  }, [day, saved, Boolean(read), text, note?.updatedAt, save.isPending]);
  const commit = () => {
    const draft = typed.current;
    if (draft && draft === sent.current) return;
    if (!draft || !dirty) {
      typed.current = null;
      setText(null);
      setEditing(false);
      return;
    }
    sent.current = draft;
    setSaveFailed(false);
    save.mutate(draft, {
      onSuccess: () => {
        if (typed.current !== draft) return;
        typed.current = null;
        setText(null);
        setEditing(false);
        setReading("idle");
      },
      onError: (err) => {
        sent.current = null;
        if (typed.current === draft) setSaveFailed(true);
        reportFailure("Plan", err);
      },
    });
  };
  // A symbol clicked in the reading opens on the chart below, with the prices the plan gives for it.
  const open = (x: PlanItem, what: string) => setFocus((f) => ({ symbol: x.symbol, levels: x.levels.map((p) => ({ price: p, title: what })), n: (f?.n ?? 0) + 1 }));
  const chart = (
    <Suspense fallback={<p className="py-6 text-center text-[12px] text-muted-foreground">Loading the plan's chart…</p>}>
      <PlanChart day={day} focus={focus} />
    </Suspense>
  );
  if (!notes) return notesQuery.isError
    ? <p role="alert" className="text-sm text-muted-foreground">Plan unavailable. <button className="text-primary hover:underline" onClick={() => void notesQuery.refetch()}>Retry</button></p>
    : <p role="status" className="text-sm text-muted-foreground">Loading plan…</p>;
  if (read && !editing && !dirty && text === null)
    return (
      <div className="space-y-1.5">
        <PlanView read={read} onOpen={open} />
        <button type="button" onClick={() => setEditing(true)} className="text-[12px] text-muted-foreground hover:text-foreground" data-testid="today-plan-edit">
          Edit the plan
        </button>
        {chart}
      </div>
    );
  return (
    <div className="space-y-1.5">
      <Textarea
        value={shown}
        onChange={(e) => {
          setText(e.target.value);
          setSaveFailed(false);
          typed.current = { day, body: e.target.value };
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        autoFocus={editing}
        placeholder="Bias for the day, what would change it, and your limits. Saved when you click away."
        className="min-h-[7.5rem] scroll-mt-40 resize-y text-sm"
        aria-label="Today's plan"
        data-testid="today-plan"
      />
      {tickers.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="today-plan-tickers">
          {tickers.map((t) => (
            <span key={t.symbol} className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-xs font-semibold" title={t.intent === "watch" ? "Watching" : `Looking to go ${t.intent}`}>
              <span className={t.intent === "long" ? "text-gain" : t.intent === "short" ? "text-loss" : "text-muted-foreground"} aria-label={t.intent}>
                {t.intent === "long" ? "▲" : t.intent === "short" ? "▼" : "◦"}
              </span>
              {t.symbol}
            </span>
          ))}
        </div>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {saveFailed ? <span className="text-loss">Plan not saved. <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={commit}>Retry</button></span>
          : save.isPending ? "Saving…" : dirty ? "Click away or press Ctrl / ⌘ + Enter to save"
          : !saved ? "No note today." : reading === "busy" ? "Reading the plan…"
          : reading === "failed" ? "Saved. The plan could not be read just now." : "Saved in today's note."}
      </p>
      {/* The plan's levels live on a chart, never in the text: a price on its own is a number to misread. */}
      {chart}
    </div>
  );
}

/** The plan as read: what to get into and out of, what to watch, one line each, then the general points. A symbol opens its chart. */
function PlanView({ read, onOpen }: { read: PlanRead; onOpen: (x: PlanItem, what: string) => void }) {
  const row = (key: string, mark: React.ReactNode, x: PlanItem, note: string, what: string) => (
    <li key={key} className="flex min-w-0 items-baseline gap-2 text-sm">
      <span className="w-3 shrink-0 text-center text-xs">{mark}</span>
      <button type="button" onClick={() => onOpen(x, what)} className="w-16 shrink-0 truncate text-left font-semibold text-primary hover:underline" title={`Open ${x.symbol} on the chart`} data-testid={`plan-open-${x.symbol}`}>
        {x.symbol}
      </button>
      <span className="min-w-0 truncate text-muted-foreground">{note}</span>
    </li>
  );
  const group = (title: string, items: React.ReactNode[]) =>
    items.length > 0 && (
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
        <ul className="mt-0.5 space-y-0.5">{items}</ul>
      </div>
    );
  const empty = !read.enter.length && !read.exit.length && !read.watch.length && !read.general.length;
  return (
    <div className="space-y-2.5 rounded-md border border-border bg-secondary/20 p-3" data-testid="today-plan-read">
      {group(
        "Get into",
        read.enter.map((x, i) => row(`e${i}`, <span className={x.side === "long" ? "text-gain" : "text-loss"}>{x.side === "long" ? "▲" : "▼"}</span>, x, [x.side, x.note].filter(Boolean).join(" · "), x.side)),
      )}
      {group("Get out of", read.exit.map((x, i) => row(`x${i}`, <span className="text-muted-foreground">✕</span>, x, x.note, "exit")))}
      {group("Watch", read.watch.map((x, i) => row(`w${i}`, <span className="text-muted-foreground">◦</span>, x, x.note, "watch")))}
      {read.general.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-sm">
          {read.general.map((g, i) => (
            <li key={i}>{g}</li>
          ))}
        </ul>
      )}
      {empty && <p className="text-sm text-muted-foreground">Nothing to sort in this plan.</p>}
    </div>
  );
}

const ROUND_KEY = "edgeline.round.seen";
const STOPS = [
  { id: "money", name: "My money", href: "/portfolio", line: "Total value, wallets, Lulo" },
  { id: "vaults", name: "Vaults", href: "/portfolio/vaults", line: "Performance and risk" },
  { id: "following", name: "Following", href: "/portfolio/following", line: "Sigil Core and Astekz" },
];

/** The once-a-day pages, and whether each has been opened from here today. */
function Round({ day }: { day: string }) {
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      const v = JSON.parse(store.get(ROUND_KEY) ?? "null") as { day?: string; seen?: string[] } | null;
      return v?.day === day ? (v.seen ?? []) : [];
    } catch {
      return [];
    }
  });
  const mark = (id: string) => {
    const next = Array.from(new Set([...seen, id]));
    setSeen(next);
    store.set(ROUND_KEY, JSON.stringify({ day, seen: next }));
  };
  const moves = useQuery<{ events: MoveEvent[] }>({ queryKey: ["/api/followed/moves"], retry: false, staleTime: 10 * 60_000 });
  const cut = localDay(Date.now() - 2 * 86400_000);
  const fresh = (moves.data?.events ?? []).filter((e) => e.date >= cut).length;
  const left = STOPS.filter((s) => !seen.includes(s.id)).length;
  return (
    <section className={section} data-testid="today-round">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <H2>Daily round</H2>
        <span className="text-xs tabular-nums text-muted-foreground">{left ? `${left} of ${STOPS.length} left` : "Complete"}</span>
      </div>
      <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {STOPS.map((s) => {
          const done = seen.includes(s.id);
          return (
            <Link key={s.id} href={s.href} onClick={() => mark(s.id)} className="flex min-w-0 items-center gap-2 py-2 transition-colors hover:text-primary sm:px-3 sm:first:pl-0 sm:last:pr-0" data-testid={`today-round-${s.id}`}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{s.name}</span>
                <span className="block truncate text-[12px] text-muted-foreground">{s.id === "following" && fresh > 0 ? `${fresh} position ${fresh === 1 ? "change" : "changes"} in the last 3 days` : s.line}</span>
              </span>
              {done && <Check className="size-4 shrink-0 text-muted-foreground" aria-label="Seen" />}
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

export default function TodayPage() {
  const session = useQuery<SessionResponse>({ queryKey: ["/api/session"] });
  const { data: trades, isLoading, isError } = useTrades();
  const anyOpen = (trades ?? []).some((t) => (t.status === "open" || t.status === "pending") && !t.contract?.trim());
  const { data: marks } = useMarks(anyOpen);
  const { data: tags } = useMistakeTags();
  const rails = useGuardRails();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const day = localDay(now);
  const b = useMemo(() => (trades ? todayBoard(trades, marks, new Date(now)) : null), [trades, marks, now]);
  const score = useMemo(() => (trades ? edgeScore(trades, { rails, tags: tags ?? [] }) : null), [trades, rails, tags]);
  const cal = useQuery<CalendarView>({ queryKey: ["/api/calendar"], staleTime: 30 * 60_000 });
  const warning = calendarWarning(cal.data, cal.isError);
  const events = (cal.data?.events ?? []).filter((e) => localDay(new Date(e.at).getTime()) === day).sort((a, z) => a.at.localeCompare(z.at));
  const held = new Set((trades ?? []).filter((t) => t.status === "open").map((t) => t.symbol.toUpperCase()));

  /* What is waiting, gathered into one list. Each count comes from the helper its own page uses, so the numbers agree. */
  const pressure = useReviewPressure();
  const { data: accountSettings = [] } = useAccountSettings();
  const { data: notes } = useDailyNotes();
  const admin = Boolean(session.data?.admin);
  const { version } = useLayout();
  const scoreFirst = version === "v4";
  const moves = useQuery<{ events: MoveEvent[] }>({ queryKey: ["/api/followed/moves"], retry: false, staleTime: 10 * 60_000, enabled: admin });
  // Only the latest export's day is needed here, not the whole Sigil record.
  const sigilDay = useQuery<{ day: string | null }>({ queryKey: ["/api/sigil/latest-day"], retry: false, staleTime: 10 * 60_000, enabled: admin });
  // Moves already looked at stop counting: opening the list, or the check beside it, marks them.
  const [seenMoves, setSeenMoves] = useState(followedSeen);
  // The bell marks them too.
  useEffect(() => {
    const on = () => setSeenMoves(followedSeen());
    window.addEventListener(SEEN_EVENT, on);
    return () => window.removeEventListener(SEEN_EVENT, on);
  }, []);
  const freshMoves = useMemo(() => {
    const cut = localDay(now - 2 * 86400_000);
    return (moves.data?.events ?? []).filter((e) => e.date >= cut && !seenMoves.has(e.id));
  }, [moves.data, now, seenMoves]);
  const clearMoves = () => {
    markFollowedSeen(freshMoves.map((e) => e.id));
    setSeenMoves(followedSeen());
  };
  const needs = useMemo(() => {
    if (!b || !trades) return [];
    const feeAccounts = new Set(accountSettings.filter((a) => a.makerFee > 0 || a.takerFee > 0).map((a) => a.name.trim().toLowerCase()));
    const debt = pressure.debt;
    const unreviewed = debt.owed + debt.today.length;
    const oldest = debt.days[0]?.key ?? null;
    const latest = sigilDay.data?.day ?? null;
    return needsYou({
      open: b.open,
      unreviewed,
      oldestUnreviewed: oldest ? new Date(`${oldest}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" }) : null,
      reviewHref: debt.next ? `/review/day/${debt.next}` : "/review",
      noOutcome: owedOutcome(trades.filter((t) => t.status === "closed")).length,
      missing: journalHealth(trades, now, feeAccounts).reduce((n, i) => n + i.trades.length, 0),
      freshMoves: admin && moves.data ? freshMoves.length : null,
      exportAgeDays: admin && latest ? Math.max(0, Math.round((new Date(`${day}T12:00:00Z`).getTime() - new Date(`${latest}T12:00:00Z`).getTime()) / 86400_000)) : null,
      planWritten: !notes || Boolean(notes.find((n) => n.day === day)?.body.trim()),
    });
  }, [b, trades, accountSettings, pressure.debt, now, sigilDay.data, admin, moves.data, freshMoves, day, notes]);

  /*
   * A click on a trade opens its chart right under it, and a second click closes it. J and K move the
   * selection (an open chart follows it), Escape closes it, Enter opens the trade's page.
   */
  const [, navigate] = useLocation();
  // Limits placed together are one trade: one row, led by the limit nearest the price.
  const waitingRows = useMemo(
    () =>
      waitingSets(trades ?? [])
        .map((set) => {
          const near = set.trades
            .map((t) => ({ t, away: waitingStanding(t, marks?.[t.id]?.price).away }))
            .sort((a, x) => (a.away ?? Infinity) - (x.away ?? Infinity));
          return { set, lead: near[0].t, away: near[0].away };
        })
        .sort((a, x) => (a.away ?? Infinity) - (x.away ?? Infinity)),
    [trades, marks],
  );
  const waitingIds = useMemo(() => waitingRows.map((x) => x.lead.id), [waitingRows]);
  /*
   * A pair's legs are one line, with the pair's unrealised P&L summed, under the id of the leg it opens. What the
   * bigger leg holds beyond the pair is a line of its own, with its share of that leg's P&L.
   */
  const openLines = useMemo(() => {
    if (!b) return [];
    const byId = new Map((trades ?? []).map((t) => [t.id, t]));
    type Line = { kind: "trade"; id: number; line: OpenLine } | { kind: "pair"; id: number; legs: OpenLine[]; res: PairResult };
    return foldPairs(b.open).flatMap((f): Line[] => {
      if (f.kind === "trade") return [{ kind: "trade", id: f.t.id, line: f.t }];
      const legs = f.legs.map((l) => ({ ...l, size: byId.get(l.id)?.size ?? null, entryPrice: byId.get(l.id)?.entryPrice ?? null }));
      const res = pairResult(legs, (l) => l.openUsd, (l) => {
        const t = byId.get(l.id);
        return t ? initialRiskOnTrade(t) : null;
      });
      const out: Line[] = [{ kind: "pair", id: pairLead(legs, res.own?.id).id, legs: f.legs, res }];
      const own = res.own && f.legs.find((l) => l.id === res.own!.id);
      if (own && res.own) {
        const k = res.own.share;
        out.push({ kind: "trade", id: own.id, line: { ...own, openUsd: own.openUsd == null ? null : own.openUsd * k, bookedUsd: own.bookedUsd == null ? null : own.bookedUsd * k } });
      }
      return out;
    });
  }, [b, trades]);
  const rows = useMemo(() => (b ? [...openLines.map((x) => x.id), ...waitingIds, ...b.lastClosed.map((t) => t.id)] : []), [b, openLines, waitingIds]);
  const [picked, setPicked] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const selected = picked != null && rows.includes(picked) ? picked : (rows[0] ?? null);
  const shown = expanded ? selected : null;
  // Edit: rows are picked instead of opened, and the picked ones merged, paused or pulled together.
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const idsOf = (row: number) => {
    const pair = openLines.find((x) => x.kind === "pair" && x.id === row);
    if (pair?.kind === "pair") return pair.legs.map((l) => l.id);
    return waitingRows.find((x) => x.lead.id === row)?.set.trades.map((t) => t.id) ?? [row];
  };
  const pickedTrades = (trades ?? []).filter((t) => Array.from(chosen).some((row) => idsOf(row).includes(t.id)));
  const stopEditing = () => {
    setEditing(false);
    setChosen(new Set());
  };
  const toggle = (id: number) => {
    if (editing) {
      setChosen((x) => {
        const next = new Set(x);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    if (id === shown) setExpanded(false);
    else {
      setPicked(id);
      setExpanded(true);
    }
  };
  const chartFor = (id: number) => {
    if (id !== shown) return null;
    const t = (trades ?? []).find((x) => x.id === id);
    if (!t) return null;
    return (
      <div className="mt-1.5 space-y-1.5 rounded-md border border-border/60 p-2" data-testid={`today-expanded-${id}`}>
        <Suspense fallback={<p className="py-10 text-center text-xs text-muted-foreground">Loading the chart…</p>}>
          <TradeChart key={t.id} trade={t} bare />
        </Suspense>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* A waiting trade's limits can be paused or pulled here, all of the set at once. */}
          {t.status === "pending" ? <TodayEditBar single picked={(trades ?? []).filter((x) => x.status === "pending" && (x.id === t.id || ((t as any).setId && (x as any).setId === (t as any).setId)))} onDone={() => {}} /> : <span />}
          <Link href={`/trade/${t.id}`} className="text-[13px] text-primary underline-offset-2 hover:underline" data-testid="today-chart-open">
            Open the trade →
          </Link>
        </div>
      </div>
    );
  };
  // Where each trade is on: read once, from what the venue wrote and what this browser sent.
  const sends = useMemo(readOwnitSends, []);
  const marksFor = (id: number) => {
    const t = (trades ?? []).find((x) => x.id === id);
    return t ? <VenueMarks venues={venuesOf(t, sends)} /> : null;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !rows.length || editing) return;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || el.closest('[role="dialog"],[role="menu"],[role="listbox"],[cmdk-root],aside,header'))) return;
      const k = e.key.toLowerCase();
      const at = selected == null ? -1 : rows.indexOf(selected);
      if (k === "j") setPicked(rows[Math.min(rows.length - 1, at + 1)]);
      else if (k === "k") setPicked(rows[Math.max(0, at - 1)]);
      else if (e.key === "Escape") setExpanded(false);
      else if (e.key === "Enter" && selected != null && el?.tagName !== "BUTTON" && el?.tagName !== "A") navigate(`/trade/${selected}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, selected, navigate, editing]);
  /* The selected edge stays distinct from the trade's return. */
  const rowCls = (id: number, r?: number | null) =>
    editing
      ? `min-h-11 w-full border-l-2 text-left transition-colors ${chosen.has(id) ? "border-primary bg-primary/10" : "border-border hover:bg-secondary/40"}`
      : `min-h-11 w-full border-l-2 text-left transition-colors hover:bg-secondary/40 ${id === selected ? "border-primary bg-secondary/50" : r != null && r > 0 ? "border-gain/50" : r != null && r < 0 ? "border-loss/50" : "border-transparent"}`;
  /** The side as an arrow: up for a long, down for a short. */
  const Side = ({ d }: { d: string }) => (d === "short" ? <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" aria-label="short" /> : <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" aria-label="long" />);

  // V4 leads with the score; V3 ends on it.
  const scoreTiles = b && (
        <div className="grid grid-cols-2 gap-4 border-t border-foreground/30 pt-3 sm:grid-cols-5" data-testid="today-score">
          <Tile label="Today" {...tally(b.today)} />
          <Tile label="This week" {...tally(b.week)} />
          <Tile label="This month" {...tally(b.month)} />
          <Tile label="Win rate" value={b.recent.winRate == null ? "—" : `${Math.round(b.recent.winRate * 100)}%`} sub={`last ${b.recent.trades} trades`} />
          <Tile label="Process" value={score?.score == null ? "—" : String(score.score)} sub={score?.score == null ? "not enough trades yet" : score.grade} />
        </div>
      );

  return (
    <div className="space-y-5 lg:space-y-7" data-testid="page-today">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">Today</h1>
        <span className="font-display text-base text-muted-foreground">{new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</span>
      </div>

      {scoreFirst && scoreTiles}

      {/* ---------------------------- open trades ---------------------------- */}
      <section className={section} data-testid="today-open">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-3">
            <H2>Open trades</H2>
            {b && (b.open.length > 0 || b.waiting.trades > 0) && (
              <button type="button" onClick={() => (editing ? stopEditing() : setEditing(true))} className="min-h-8 text-[13px] text-primary hover:underline" data-testid="button-today-edit">
                {editing ? "Done" : "Edit"}
              </button>
            )}
          </div>
          {b && b.open.length > 0 && (
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>Open <span className={`font-mono ${tone(b.openR)}`}>{b.openR == null ? "no live price" : fmtR(b.openR, 1)}</span>
                {b.openUsd != null && <span className={`font-mono ${tone(b.openUsd)}`}> {fmtMoney(b.openUsd)}</span>}
              </span>
              <span>Booked <span className={`font-mono ${tone(b.bookedR)}`}>{fmtR(b.bookedR, 1)}</span>
                {b.bookedUsd !== 0 && <span className={`font-mono ${tone(b.bookedUsd)}`}> {fmtMoney(b.bookedUsd)}</span>}
              </span>
              <span>At risk <span className="font-mono text-amber-500">{risk(b.atRiskR)}</span>
                {b.atRiskDollars > 0 && <span className="font-mono"> ({usd(b.atRiskDollars)})</span>}
              </span>
              {b.unpriced > 0 && <span className="text-amber-500">{b.unpriced} with no stop</span>}
            </span>
          )}
        </div>
        {editing && <TodayEditBar picked={pickedTrades} onDone={() => setChosen(new Set())} />}
        {isLoading && <p className="py-3 text-xs text-muted-foreground">Reading the journal…</p>}
        {isError && !trades && <p className="py-3 text-xs text-amber-500">The journal could not be read just now.</p>}
        {b && b.open.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No open positions.{" "}
            <Link href="/trade/new" className="text-primary underline-offset-2 hover:underline">
              Log a trade
            </Link>
          </p>
        )}
        {b && b.open.length > 0 && (
          <div className="space-y-1">
            {openLines.map((x) => {
              if (x.kind === "pair")
                return (
                  <div key={`pair-${x.id}`}>
                    <button type="button" onClick={() => toggle(x.id)} onDoubleClick={() => !editing && navigate(`/trade/${x.id}`)} aria-pressed={x.id === selected} aria-expanded={x.id === shown} className={rowCls(x.id, x.res.r ?? x.res.pnl)} data-testid={`today-pair-${x.id}`}>
                      <span className="flex items-center px-3 py-1.5">
                        <PairLine legs={x.legs} r={x.res.r} pnl={x.res.pnl} rDigits={1} />
                      </span>
                    </button>
                    {x.id === shown && (
                      <div className="mt-1.5 space-y-1.5 rounded-md border border-border/60 p-2" data-testid={`today-expanded-${x.id}`}>
                        <PairLegs legs={x.legs.map((l) => (trades ?? []).find((t) => t.id === l.id)!).filter(Boolean)} pnlOf={(t) => x.legs.find((l) => l.id === t.id)?.openUsd ?? null} />
                        <div className="text-right">
                          <Link href={`/trade/${x.id}`} className="text-[13px] text-primary underline-offset-2 hover:underline" data-testid="today-chart-open">
                            Open the trade →
                          </Link>
                        </div>
                      </div>
                    )}
                  </div>
                );
              const t = x.line;
              return (
              <div key={t.id}>
              <button type="button" onClick={() => toggle(t.id)} onDoubleClick={() => !editing && navigate(`/trade/${t.id}`)} aria-pressed={t.id === selected} aria-expanded={t.id === shown} className={rowCls(t.id, t.openR)} data-testid={`today-open-${t.id}`}>
                <span className={tradeColumns}>
                  <span className="flex min-w-0 items-center gap-1.5 text-sm">
                    <Side d={t.direction} />
                    <SymbolIcon symbol={t.symbol} size={16} />
                    <span className="truncate font-semibold">{t.symbol}</span>
                    {marksFor(t.id)}
                    {t.crossed && <span className="text-[11px] font-semibold uppercase text-amber-500" title={`through its ${t.crossed}`}>!</span>}
                  </span>
                  <span className={rangeColumn}><StandingBar t={t} /></span>
                  <span className="flex flex-wrap items-baseline justify-end gap-x-1.5 text-right font-mono" title={t.toStopR == null ? undefined : `${fmtR(t.toStopR, 1).replace("+", "")} to stop`}>
                    <span className={`text-sm font-semibold ${tone(t.openR)}`}>{t.openR == null ? "—" : fmtR(t.openR, 1)}</span>
                    {t.openUsd != null && <span className={`text-xs ${tone(t.openUsd)}`}>{fmtMoney(t.openUsd)}</span>}
                  </span>
                  <span className="hidden whitespace-nowrap text-right font-mono text-[11px] sm:block" title={t.bookedR == null ? "booked, risk unknown" : t.bookedR ? `booked ${fmtR(t.bookedR, 1)}` : "nothing booked"}>
                    <span className="text-muted-foreground">{Math.round(t.leftPct)}%</span>
                    {t.bookedUsd ? <span className={`ml-1.5 ${tone(t.bookedUsd)}`}>{fmtMoney(t.bookedUsd)}</span> : null}
                  </span>
                </span>
              </button>
              {chartFor(t.id)}
              </div>
              );
            })}
          </div>
        )}
        {/* Limits resting on the venue: what would be on if they all filled. One line each; a click opens its chart below. */}
        {b && b.waiting.trades > 0 && (
          <div className="space-y-1 pt-1" data-testid="today-waiting">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-display text-base font-semibold">Waiting to fill <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{b.waiting.trades}</span></span>
              <span className="font-mono text-xs">
                +<span className="text-amber-500">{risk(b.waiting.r)}</span> {b.waiting.dollars > 0 && <span className="text-muted-foreground">({usd(b.waiting.dollars)})</span>} if all fill
                {b.waiting.unpriced > 0 && <span className="text-amber-500"> · {b.waiting.unpriced} with no stop</span>}
              </span>
            </div>
            {waitingRows
              .map(({ set, lead: t, away }) => ({ t, n: set.trades.length, paused: set.trades.every((x) => !!(x as any).pausedAt), w: { ...waitingStanding({ ...t, entryPrice: set.entry }, marks?.[t.id]?.price, marks?.[t.id]), away }, r: set.risk }))
              .map(({ t, n, paused, w, r }) => (
                <div key={t.id}>
                <button type="button" onClick={() => toggle(t.id)} onDoubleClick={() => !editing && navigate(`/trade/${t.id}`)} aria-pressed={t.id === selected} aria-expanded={t.id === shown} className={`block ${rowCls(t.id)}`} data-testid={`today-waiting-${t.id}`}>
                  <span className={tradeColumns}>
                    <span className="flex min-w-0 items-center gap-1.5 text-sm" title={`at ${t.entryPrice.toLocaleString("en-US", { maximumFractionDigits: 6 })}`}>
                      <Side d={t.direction} />
                      <SymbolIcon symbol={t.symbol} size={16} />
                    <span className="truncate font-semibold">{t.symbol}</span>
                      {marksFor(t.id)}
                      {n > 1 && <span className="font-mono text-[11px] text-muted-foreground" title={`${n} limits placed as one trade`}>×{n}</span>}
                      {paused && <span className="text-[11px] text-muted-foreground">paused</span>}
                    </span>
                    <span className={rangeColumn}><WaitingBar bar={w.bar} /></span>
                    <span className="whitespace-nowrap text-right font-mono text-sm" title="to entry">
                      {w.away == null ? "—" : `${(w.away * 100).toFixed(w.away < 0.01 ? 2 : 1)}%`}
                    </span>
                    <span className={`hidden whitespace-nowrap text-right font-mono text-[11px] sm:block ${r ? "text-muted-foreground" : "text-amber-500"}`} title={r ? "at risk if filled" : "risk unknown"}>
                      {r ? usd(r) : "no stop"}
                    </span>
                  </span>
                </button>
                {chartFor(t.id)}
                </div>
              ))}
          </div>
        )}
      </section>

      {/* The Call Sheet's new lines, right under the open trades: the two things looked at first. */}
      {admin && (
        <Suspense fallback={null}>
          <TodayCalls />
        </Suspense>
      )}

      {/* ------------------------------ needs you ----------------------------- */}
      {b && (
        <section className={section} data-testid="today-needs">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <H2>Needs attention</H2>
            {needs.length === 0 && <span className="text-xs text-muted-foreground">Nothing waiting</span>}
          </div>
          {needs.length > 0 && (
            <ul className="divide-y divide-border/60">
              {needs.map((n) => (
                <li key={n.id} className="flex items-stretch gap-1.5">
                  <Link
                    href={n.href}
                    // The plan is written on this page: its row puts the cursor in the box rather than going anywhere.
                    onClick={(e) => {
                      // Going to look at the moves is having seen them.
                      if (n.id === "moves") clearMoves();
                      if (n.id !== "plan") return;
                      e.preventDefault();
                      document.querySelector<HTMLTextAreaElement>('[data-testid="today-plan"]')?.focus();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 py-2.5 transition-colors hover:bg-secondary/40"
                    data-testid={`today-need-${n.id}`}
                  >
                    <span className="w-8 shrink-0 font-mono text-base font-medium tabular-nums">{n.n}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-semibold">{n.what}</span>
                      <span className="block text-xs text-muted-foreground">{n.why}</span>
                    </span>
                    <span className="shrink-0 text-[13px] text-primary">{n.act}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </Link>
                  {n.id === "moves" && (
                    <button type="button" onClick={clearMoves} className="flex w-9 shrink-0 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground" title="Seen: take it off the list" aria-label="Mark the moves as seen" data-testid="today-need-moves-seen">
                      <Check className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* --------------------------- plan and events -------------------------- */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-7">
        <section className={section}>
          <H2>Plan</H2>
          <Plan key={day} day={day} />
          {score?.weakest && score.weakest.score != null && score.weakest.score < 90 && (
            <p className="border-l-2 border-border px-3 text-xs" data-testid="today-fix">
              <span className="font-semibold">{score.weakest.label} ({score.weakest.score}/100)</span> <span className="text-muted-foreground">{score.weakest.tip}</span>
            </p>
          )}
        </section>
        <section className={section} data-testid="today-events">
          <div className="flex items-baseline justify-between gap-2">
            <H2>Events</H2>
            <Link href="/calendar" className="inline-flex items-center gap-1 text-[13px] font-medium text-primary underline-offset-4 hover:underline">
              Calendar <ArrowUpRight size={14} />
            </Link>
          </div>
          {cal.isLoading && <p className="text-xs text-muted-foreground">Reading the calendar…</p>}
          {warning && <p role="status" className="text-xs text-amber-500">{warning} {cal.isError &&
            <button type="button" className="text-primary hover:underline" onClick={() => void cal.refetch()}>Retry</button>}</p>}
          {cal.data && !warning && events.length === 0 && <p className="text-sm text-muted-foreground">No upcoming events today.</p>}
          <ul className="divide-y divide-border/60">
            {events.map((e) => {
              const past = new Date(e.at).getTime() < now;
              const mine = e.kind === "earnings" && held.has(e.tag.toUpperCase());
              return (
                <li key={e.id} className={`flex items-baseline gap-2.5 py-2 text-sm ${past ? "text-muted-foreground" : ""}`}>
                  <span className="w-11 shrink-0 font-mono text-xs text-muted-foreground">{hhmm(e.at)}</span>
                  <span className="min-w-0 flex-1 break-words">{e.title}</span>
                  <span className={`shrink-0 font-mono text-[12px] ${mine ? "text-amber-500" : e.impact === "high" ? "text-loss" : "text-muted-foreground"}`}>{mine ? "you hold it" : e.impact}</span>
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      {version === "v5" && scoreTiles ? (
        <details className="border-t border-foreground/30">
          <summary className="cursor-pointer py-3 font-display text-lg font-semibold hover:text-primary">Performance</summary>
          {scoreTiles}
        </details>
      ) : !scoreFirst && scoreTiles}

      {session.data?.admin && <Round day={day} />}

      {/* ----------------------------- last closed ---------------------------- */}
      {b && b.lastClosed.length > 0 && (
        <section className={section} data-testid="today-closed">
          <div className="flex items-baseline justify-between">
            <H2>Last closed</H2>
            <Link href="/journal" className="inline-flex items-center gap-1 text-[13px] font-medium text-primary underline-offset-4 hover:underline">
              Journal <ArrowUpRight size={14} />
            </Link>
          </div>
          <ul className="divide-y divide-border/60">
            {b.lastClosed.map((c) => (
              <li key={c.id} className="py-0.5">
                <button type="button" onClick={() => toggle(c.id)} onDoubleClick={() => navigate(`/trade/${c.id}`)} aria-pressed={c.id === selected} aria-expanded={c.id === shown} className={`${rowCls(c.id)} flex items-baseline gap-3 px-3 py-2 text-sm`} data-testid={`today-closed-${c.id}`}>
                  <span className="w-14 shrink-0 font-mono text-[11px] text-muted-foreground">{closedOn(c.exitTime, now)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold"><SymbolIcon symbol={c.symbol} size={14} />{c.symbol}</span> <span className="text-muted-foreground">{c.direction}{c.entryType ? ` · ${c.entryType}` : ""}</span>
                  </span>
                  <span className={`font-mono font-semibold ${tone(c.r)}`}>{c.r == null ? "—" : fmtR(c.r, 1)}</span>
                </button>
                {chartFor(c.id)}
              </li>
            ))}
          </ul>
        </section>
      )}

    </div>
  );
}
