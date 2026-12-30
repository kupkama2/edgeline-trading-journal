import { useLayout } from "@/lib/layout";
import { SymbolIcon } from "@/components/symbol-icon";
import { useEffect, useMemo, useRef, useState } from "react";
import { reportFailure } from "@/lib/report";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
} from "lucide-react";
import { useDailyNotes, useSaveDailyNote, useTrades } from "@/lib/data";
import { apiUrl, queryClient } from "@/lib/queryClient";
import { useStyleScopedTrades } from "@/lib/style-filter";
import { takeJumpDay } from "@/lib/jump";
import { useLocation } from "wouter";
import { StyleSwitcher } from "@/components/style-switcher";
import { CURRENT, ChapterSwitch, useChapters } from "@/lib/chapters";
import { dayKey, monthGrid, summarizeDays, tradesOnDay } from "@shared/daily";
import {
  METRIC_LABELS,
  byPeriod,
  metricOf,
  type Period,
  type PeriodMetric,
} from "@shared/periods";
import { computeMetrics, fmtMoney, fmtMoneyShort, fmtR } from "@shared/metrics";

/**
 * The day as the unit of review.
 *
 * One free-form file per day — dump anything, any time, edit it later — beside
 * the numbers that day actually produced. The calendar is the index: each cell
 * carries the day's realised P&L and trade count, so a month of trading reads
 * at a glance and any day is one click from its full report.
 *
 * Only the written note is stored. Everything quantitative is derived from the
 * trade log at render time, so this page can never disagree with the journal.
 */

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function monthLabel(year: number, month: number): string {
  return new Date(year, month, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
}

export default function Daily() {
  const focus = useLayout().version === "v5";
  const { data: trades = [], isLoading } = useTrades();
  const scoped = useStyleScopedTrades(trades);
  const { data: notes = [] } = useDailyNotes();
  const save = useSaveDailyNote();
  const [, navigate] = useLocation();
  // An older chapter is looked at here or on Stats, and left behind with the
  // page — the journal and its guards always go back to the current one.
  const { setView: setChapterView } = useChapters();
  useEffect(() => () => setChapterView(CURRENT), [setChapterView]);
  // Which zoom the left panel is at, and which figure its cells carry.
  const [period, setPeriod] = useState<Period>("day");
  const [metric, setMetric] = useState<PeriodMetric>("pnl");

  const today = dayKey(new Date());
  // A click on the equity curve arrives as a pending day; consuming it here
  // means the calendar opens on the day that was clicked, month and all.
  const [selected, setSelected] = useState(() => takeJumpDay() ?? today);
  const [view, setView] = useState(() => {
    const d = selected ? new Date(`${selected}T12:00:00`) : new Date();
    const valid = !isNaN(d.getTime()) ? d : new Date();
    return { year: valid.getFullYear(), month: valid.getMonth() };
  });

  const days = useMemo(() => summarizeDays(scoped), [scoped]);
  const noteByDay = useMemo(
    () => new Map(notes.map((n) => [n.day, n])),
    [notes],
  );

  /* ------------------------------ editor ------------------------------ */

  // The draft belongs to one day; switching days must never carry text across.
  /** What was typed and has not reached the server, by day. */
  const unsaved = useRef(new Map<string, string>());
  const stored = noteByDay.get(selected)?.body ?? "";
  const [draft, setDraft] = useState(stored);
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    // Text that is not saved yet, or whose save failed, is still here when its day is opened again.
    const kept = unsaved.current.get(selected);
    setDraft(kept ?? stored);
    setDirty(kept != null);
    setSaveFailed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  // Adopt a background refetch only while the editor has no unsaved typing.
  useEffect(() => {
    if (!dirty) setDraft(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  // Debounced autosave: the note should survive a tab close without a save
  // button, but not cost a write per keystroke.
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const send = (day: string, body: string) =>
    save.mutateAsync({ day, body }).then(
      () => {
        if (unsaved.current.get(day) !== body) return;
        unsaved.current.delete(day);
        if (selectedRef.current === day) (setDirty(false), setSaveFailed(false));
      },
      (err) => {
        if (selectedRef.current === day) setSaveFailed(true);
        reportFailure(`Note for ${day}`, err);
      },
    );
  function onType(next: string) {
    setDraft(next);
    setDirty(true);
    setSaveFailed(false);
    clearTimeout(timer.current);
    unsaved.current.set(selected, next);
    // Every day still waiting goes, not only the one typed in last.
    timer.current = setTimeout(() => {
      for (const [day, body] of Array.from(unsaved.current)) void send(day, body);
    }, 800);
  }
  /*
   * Leaving with a save still waiting sends it now. Cancelling the timer on
   * the way out threw away whatever was typed in the last 800ms — the end of
   * the sentence, as a rule. On a tab close the request is sent `keepalive`
   * so the browser finishes it after the page is gone.
   */
  useEffect(() => {
    const flush = () => {
      clearTimeout(timer.current);
      for (const [day, body] of Array.from(unsaved.current)) {
        void fetch(apiUrl(`/api/daily-notes/${day}`), {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body }),
          credentials: "include",
          keepalive: true,
        })
          .then(() => queryClient.invalidateQueries({ queryKey: ["/api/daily-notes"] }))
          .catch(() => {});
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  function stampTime() {
    const now = new Date().toLocaleTimeString(undefined, {
      hour: "2-digit", hourCycle: "h23",
      minute: "2-digit",
    });
    const sep = draft.trim().length ? "\n\n" : "";
    onType(`${draft}${sep}[${now}] `);
  }

  /* ----------------------------- day report ---------------------------- */

  const { entered, closed } = useMemo(
    () => tradesOnDay(scoped, selected),
    [scoped, selected],
  );
  const summary = days.get(selected);
  // Union, closed first: what the day settled reads before what it opened.
  const dayTrades = useMemo(() => {
    const ids = new Set(closed.map((t) => t.id));
    return [...closed, ...entered.filter((t) => !ids.has(t.id))];
  }, [entered, closed]);

  const cells = useMemo(() => monthGrid(view.year, view.month), [view]);
  // Newest first: a period list is read from the top, unlike a calendar.
  const periods = useMemo(
    () => byPeriod(scoped, period).reverse(),
    [scoped, period],
  );

  function shiftMonth(by: number) {
    setView(({ year, month }) => {
      const d = new Date(year, month + by, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  }

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Calendar</h1>
          {!focus && <p className="text-xs text-muted-foreground">
            One file per day. Dump anything, any time — the numbers fill themselves in.
          </p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ChapterSwitch />
          <StyleSwitcher />
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* ------------------------------ calendar ------------------------------ */}
        <Card className="border-card-border bg-card p-4" data-testid="card-calendar" data-tour="calendar">
          {/* Zoom and figure. Day keeps the calendar — a month of trading has a
              shape you can only see laid out — while week and month become a
              list, because twelve rows read better than twelve squares. */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5">
              {(["day", "week", "month"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPeriod(p)}
                  aria-selected={period === p}
                  data-testid={`button-period-${p}`}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium capitalize transition-colors ${
                    period === p
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
            <div className="ml-auto flex gap-0.5">
              {(Object.keys(METRIC_LABELS) as PeriodMetric[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMetric(m)}
                  aria-pressed={metric === m}
                  data-testid={`button-metric-${m}`}
                  className={`rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                    metric === m
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {METRIC_LABELS[m]}
                </button>
              ))}
            </div>
          </div>

          {period !== "day" ? (
            <div className="space-y-1" data-testid="period-list">
              {periods.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-muted-foreground">
                  Nothing closed yet.
                </p>
              ) : (
                periods.map((b) => {
                  const m = metricOf(b, metric);
                  const value =
                    metric === "pnl"
                      ? fmtMoney(b.totalPnL)
                      : metric === "r"
                        ? fmtR(b.totalR)
                        : metric === "trades"
                          ? String(b.closed)
                          : `${Math.round(b.winRate * 100)}%`;
                  return (
                    <button
                      key={b.key}
                      type="button"
                      /* Opens the first day of the period, so drilling in from
                         a bad week lands somewhere you can actually read. */
                      onClick={() => {
                        setSelected(b.start);
                        const d = new Date(`${b.start}T12:00:00`);
                        setView({ year: d.getFullYear(), month: d.getMonth() });
                        setPeriod("day");
                      }}
                      data-testid={`period-${b.key}`}
                      className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border/60 px-2.5 py-2 text-left transition-colors hover:border-primary/50"
                    >
                      <span className="text-xs font-medium">{b.label}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {b.closed} closed · {b.wins}W {b.losses}L · {b.activeDays}d active
                      </span>
                      <span
                        className={`ml-auto font-mono text-sm font-bold ${
                          m.tone === "good"
                            ? "text-gain"
                            : m.tone === "bad"
                              ? "text-loss"
                              : "text-foreground"
                        }`}
                      >
                        {value}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
          <>
          <div className="mb-3 flex items-center justify-between">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => shiftMonth(-1)}
              data-testid="button-prev-month"
              aria-label="Previous month"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-sm font-semibold" data-testid="text-month-label">
              {monthLabel(view.year, view.month)}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => shiftMonth(1)}
              data-testid="button-next-month"
              aria-label="Next month"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="grid grid-cols-7 gap-1">
            {WEEKDAYS.map((d) => (
              <div
                key={d}
                className="pb-1 text-center text-[11px] uppercase tracking-wider text-muted-foreground"
              >
                {d}
              </div>
            ))}
            {cells.map((date) => {
              const k = dayKey(date);
              const inMonth = date.getMonth() === view.month;
              const s = days.get(k);
              const hasNote = (noteByDay.get(k)?.body ?? "").trim().length > 0;
              const active = k === selected;
              return (
                <button
                  key={k}
                  onClick={() => setSelected(k)}
                  data-testid={`cell-day-${k}`}
                  className={`flex min-h-[52px] min-w-0 flex-col items-center justify-start overflow-hidden rounded-md border p-1 text-center transition-colors ${
                    active
                      ? "border-primary bg-primary/10"
                      : "border-transparent hover:border-border hover:bg-secondary/40"
                  } ${inMonth ? "" : "opacity-35"}`}
                >
                  <span
                    className={`text-[12px] leading-tight ${
                      k === today ? "font-bold text-primary" : ""
                    }`}
                  >
                    {date.getDate()}
                  </span>
                  {s && s.closed > 0 ? (
                    (() => {
                      // The cell carries whichever figure is selected above, so
                      // the calendar answers the same question as the list.
                      const cell = { ...s, winRate: s.closed ? s.wins / s.closed : 0 };
                      const m = metricOf(cell, metric);
                      const shown =
                        metric === "pnl"
                          ? fmtMoney(s.totalPnL)
                          : metric === "r"
                            ? fmtR(s.totalR)
                            : metric === "trades"
                              ? String(s.closed)
                              : `${Math.round(cell.winRate * 100)}%`;
                      return (
                        <>
                          <span
                            className={`font-mono text-[11px] leading-tight ${
                              m.tone === "good"
                                ? "text-gain"
                                : m.tone === "bad"
                                  ? "text-loss"
                                  : "text-muted-foreground"
                            }`}
                          >
                            {/* A phone's day is too narrow for whole dollars: the short figure there. */}
                            {metric === "pnl" ? (
                              <>
                                <span className="whitespace-nowrap text-[10px] sm:hidden">{fmtMoneyShort(s.totalPnL)}</span>
                                <span className="max-sm:hidden">{shown}</span>
                              </>
                            ) : (
                              shown
                            )}
                          </span>
                          <span className="font-mono text-[11px] leading-tight text-muted-foreground">
                            {/* Trades without a stop are neither, by the statistics' rule: then their number, not "0W 0L". */}
                            {s.wins + s.losses > 0 ? `${s.wins}W ${s.losses}L` : `${s.closed} closed`}
                          </span>
                        </>
                      );
                    })()
                  ) : (
                    // The dot marks a day that has words but no closed trades —
                    // a skipped day you wrote about is still a day reviewed.
                    hasNote && <span className="mt-1 h-1 w-1 rounded-full bg-primary/70" />
                  )}
                </button>
              );
            })}
          </div>
          </>
          )}
        </Card>

        {/* ----------------------------- day detail ----------------------------- */}
        <div className="min-w-0 space-y-4">
          <Card className="border-card-border bg-card p-4" data-testid="card-day-note">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold" data-testid="text-selected-day">
                {new Date(`${selected}T00:00:00`).toLocaleDateString(undefined, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </h2>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground" data-testid="text-save-state">
                  {save.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : saveFailed ? (
                    <button type="button" className="text-amber-500 underline" onClick={() => void send(selected, draft)}>
                      not saved · try again
                    </button>
                  ) : dirty ? (
                    "typing…"
                  ) : (noteByDay.get(selected) ?? null) ? (
                    <Check className="h-3 w-3 text-gain" />
                  ) : null}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[12px]"
                  onClick={stampTime}
                  data-testid="button-stamp-time"
                >
                  <Clock className="mr-1 h-3 w-3" />
                  Stamp time
                </Button>
              </div>
            </div>
            <Textarea
              value={draft}
              onChange={(e) => onType(e.target.value)}
              placeholder={
                selected === today
                  ? "What's happening today? Market context, state of mind, trades you skipped and why — dump it here as the day goes."
                  : "Nothing written for this day. You can still add it."
              }
              className="min-h-[180px] font-mono text-[12px] leading-relaxed"
              data-testid="input-day-note"
            />
          </Card>

          <Card className="border-card-border bg-card p-4" data-testid="card-day-report">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
              <Badge variant="secondary" className="font-mono" data-testid="badge-day-entered">
                {summary?.entered ?? 0} opened
              </Badge>
              <Badge variant="secondary" className="font-mono" data-testid="badge-day-closed">
                {summary?.closed ?? 0} closed
              </Badge>
              {summary && summary.closed > 0 && (
                <>
                  <Badge variant="secondary" className="font-mono">
                    {summary.wins}W / {summary.losses}L
                  </Badge>
                  <Badge
                    variant="secondary"
                    className={`font-mono ${
                      summary.totalPnL > 0
                        ? "text-gain"
                        : summary.totalPnL < 0
                          ? "text-loss"
                          : ""
                    }`}
                    data-testid="badge-day-pnl"
                  >
                    {fmtMoney(summary.totalPnL)}
                  </Badge>
                  <Badge variant="secondary" className="font-mono">
                    {fmtR(summary.totalR)}
                  </Badge>
                </>
              )}
            </div>

            {dayTrades.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                No trades on this day.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {dayTrades.map((t) => {
                  const m = computeMetrics(t);
                  const closedToday = closed.some((c) => c.id === t.id);
                  return (
                    <li
                      key={t.id}
                      onClick={() => navigate(`/trade/${t.id}`)}
                      className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2.5 py-1.5 transition-colors hover:border-primary/50"
                      data-testid={`row-day-trade-${t.id}`}
                    >
                      {t.direction === "long" ? (
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" />
                      ) : (
                        <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" />
                      )}
                      <span className="font-mono text-[12px] font-semibold"><SymbolIcon symbol={t.symbol} size={13} />{t.symbol}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        @ {t.entryPrice}
                      </span>
                      <span className="ml-auto flex items-center gap-2 font-mono text-[12px]">
                        {closedToday && m.actualR != null ? (
                          <>
                            <span
                              className={
                                m.actualR > 0
                                  ? "text-gain"
                                  : m.actualR < 0
                                    ? "text-loss"
                                    : ""
                              }
                            >
                              {fmtR(m.actualR)}
                            </span>
                            <span className="text-muted-foreground">
                              {fmtMoney(m.actualPnL)}
                            </span>
                          </>
                        ) : (
                          <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
                            {t.status}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
