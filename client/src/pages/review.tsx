import { weeklyFocus } from "@/lib/practice";
import { useLayout } from "@/lib/layout";
import { useMemo } from "react";
import { useLocation, useRoute } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useTrades } from "@/lib/data";
import { dayKey, isReviewed, reviewProgress, weekBefore, weekKey, weekStart } from "@shared/review";
import { ReviewRow } from "@/components/review-row";
import { VenueCheck } from "@/components/venue-check";

/**
 * The week, one trade at a time.
 *
 * Every trade here was written up in the minute after it closed, with the
 * screen still in front of you. That is the only moment you will ever record
 * what you were thinking and the worst moment to judge it — and judging is
 * what this screen is for. Six trades read in a row say things no single one
 * of them says.
 *
 * It is a list rather than a wizard: a wizard would make skipping one feel
 * like failing, and the point is to get through the week, not to be marched
 * through it. Each trade carries its own numbers so the judgement can be
 * made here, a box for what the second pass has to say, and one button. The
 * bar at the top is the only pressure applied.
 */
function parseWeek(param: string | undefined): Date {
  if (param && /^\d{4}-\d{2}-\d{2}$/.test(param)) {
    const [y, m, d] = param.split("-").map(Number);
    const at = new Date(y, m - 1, d, 12);
    if (!Number.isNaN(at.getTime())) return weekStart(at);
  }
  return weekStart(new Date());
}

export default function Review() {
  const focus = useLayout().version === "v5";
  const [, params] = useRoute("/review/:week");
  const [, navigate] = useLocation();
  const { data: trades, isLoading } = useTrades();
  // Keyed on the route's string, so the memo below can actually hit.
  const week = useMemo(() => parseWeek(params?.week), [params?.week]);
  const p = useMemo(() => reviewProgress(focus ? (trades ?? []).filter((t) => t.status === "closed" && !t.paper) : trades ?? [], week), [focus, trades, week]);

  const drill = useMemo(() => focus ? weeklyFocus(p.trades) : null, [focus,p.trades]);
  const go = (d: Date) => navigate(`/review/${weekKey(d)}`);
  const thisWeek = weekKey(new Date());

  if (isLoading) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight">Weekly review</h1>
          {!focus && <p className="mt-0.5 text-xs text-muted-foreground">
            Review closed trades together.
          </p>}
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={() => go(weekBefore(week))}
            aria-label="The week before"
            data-testid="button-week-back"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-36 text-center font-mono text-[12px]" data-testid="text-week-label">
            {p.label}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            disabled={weekKey(week) >= thisWeek}
            onClick={() => go(weekBefore(week, -1))}
            aria-label="The week after"
            data-testid="button-week-forward"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {drill && <section className="rounded-xl border border-card-border bg-card p-4" aria-label="Weekly focus">
        <div className="flex flex-wrap items-baseline gap-2 text-sm">
          <strong>Weekly focus</strong>
          <span className="text-muted-foreground capitalize">{drill.axis} · {drill.label}</span>
          <span className="ml-auto text-xs text-muted-foreground">{drill.count} of {drill.graded} graded</span>
        </div>
        <p className="mt-1 text-sm">{drill.prompt}</p>
      </section>}
      <Card className="border-card-border bg-card p-4" data-testid="card-review-progress" data-tour="review-progress">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-semibold tracking-tight" data-testid="text-review-count">
            {p.trades.length === 0
              ? "Nothing closed this week"
              : p.done
                ? `All ${p.trades.length} reviewed`
                : `${p.reviewed} of ${p.trades.length} reviewed`}
          </span>
          <div className="flex min-w-32 flex-1 items-center gap-1" data-testid="review-bar">
            {p.trades.map((t) => (
              <span
                key={t.id}
                className={`h-1.5 flex-1 rounded-sm ${
                  isReviewed(t) ? "bg-gain" : "bg-border"
                }`}
              />
            ))}
          </div>
          {!focus && p.done && p.trades.length > 0 && (
            <span className="flex items-center gap-1 text-[12px] font-semibold text-gain">
              <Check className="h-3.5 w-3.5" /> done
            </span>
          )}
          {/* The other distance. A day gone over the evening it happened is
              already gone over here — one flag — so this is a shortcut into
              the same work, not a second copy of it. */}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 text-[12px] text-muted-foreground"
            onClick={() => navigate(`/review/day/${dayKey(new Date())}`)}
            data-testid="button-to-today"
          >
            Today →
          </Button>
        </div>
        {!p.done && (
          <p className="mt-2 text-[12px] leading-snug text-muted-foreground">
            You can mark a trade reviewed without adding a note.
          </p>
        )}
      </Card>

      {p.trades.length === 0 ? (
        <Card className="border-card-border bg-card p-6 text-center">
          <p className="text-sm">No closed trades in this week.</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {p.trades.map((t) => (
            <ReviewRow key={t.id} trade={t} />
          ))}
        </div>
      )}

      {/* The week as the venue has it, beside the week as it was logged —
          for the trades that never made it in, or were never closed. */}
      <details data-testid="review-venue-check">
        <summary className="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">Check against the venue</summary>
        <div className="mt-3"><VenueCheck /></div>
      </details>
    </div>
  );
}
