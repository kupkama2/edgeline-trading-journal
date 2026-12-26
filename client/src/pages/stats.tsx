import { Practice } from "@/components/chart/practice";
import { useLayout } from "@/lib/layout";
/**
 * Everything the log adds up to, on one tab.
 *
 * Dashboard and Analysis were two nav items asking the same question from
 * different angles, and the split forced a choice before you knew which half
 * held the answer — so both were visited every time. They are one page now,
 * with a switch between the two halves:
 *
 *   Edge     — what the record is worth: equity, the distribution behind the
 *              expectancy, how far trades travelled, the slices, the
 *              simulation, the trades you skipped.
 *   Habits   — what you did with it: management against the untouched plan,
 *              exit quality, what the demons cost, the XP and the weekly
 *              review.
 *
 * The two halves keep their own files; this is the shell that owns the page
 * title, the book switcher and the switch. Both halves render lazily — only
 * the visible one is mounted, so the heavy charts on the other side cost
 * nothing until asked for.
 */
import { useStatTrades } from "@/lib/stat-trades";
import { lazy, Suspense, useEffect, useState } from "react";
import { useRoute } from "wouter";
import { BarChart3, Repeat } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { StatsOverview } from "@/components/stats-overview";
import { StatsFilters } from "@/components/stats-filters";
import { StyleSwitcher } from "@/components/style-switcher";
import { DenomToggle } from "@/lib/denom";
import { CURRENT, ChapterSwitch, useChapters } from "@/lib/chapters";
import { PlacementCard } from "@/components/placement-card";
import { ReviewGate, useReviewPressure } from "@/components/review-debt";
import { useStyleScopedTrades } from "@/lib/style-filter";
import { useMistakeTags } from "@/lib/data";
import { StatsAnswerCard } from "@/components/stats-answer";
import { closedTrades } from "@shared/breakdowns";
import Analysis from "@/pages/analysis";
// The Habits half is the only place the charting library is used, and it is most of this page's weight: fetched when that half is first asked for, not with the Edge half everyone lands on.
const loadDashboard = () => import("@/pages/dashboard");
const Dashboard = lazy(loadDashboard);

const HALVES = [
  { id: "edge", label: "Edge", icon: BarChart3 },
  { id: "habits", label: "Habits", icon: Repeat },
] as const;

type Half = (typeof HALVES)[number]["id"];

export default function Stats() {
  const focus = useLayout().version === "v5";
  // The two old addresses still name a half, and following one has to switch
  // to it even when this page is already mounted — otherwise a bookmark to
  // /analysis silently shows whichever half was last looked at.
  const [onDashboard] = useRoute("/dashboard");
  const [onAnalysis] = useRoute("/analysis");
  const [half, setHalf] = useState<Half>(onDashboard ? "habits" : "edge");
  useEffect(() => {
    if (onDashboard) setHalf("habits");
    else if (onAnalysis) setHalf("edge");
  }, [onDashboard, onAnalysis]);
  const { data: trades = [], isLoading } = useStatTrades();
  const scoped = useStyleScopedTrades(trades);
  const n = closedTrades(scoped).length;
  const { data: tags = [] } = useMistakeTags();
  const review = useReviewPressure();
  /*
   * An older chapter is something looked at HERE. Leaving the page puts the
   * journal back on the current one; otherwise the list, the calendar, and
   * the loss and tilt guards all went on reading last quarter.
   */
  const { setView, view, spans } = useChapters();
  // The stats open on the whole record, every chapter: one click narrows them to the current one.
  useEffect(() => {
    setView({ kind: "all" });
    return () => setView(CURRENT);
  }, [setView]);

  // The Stats link sits below the order book on Home, often a full screen down.
  useEffect(() => {
    if (focus) window.scrollTo(0, 0);
  }, [focus]);

  if (review.shut) {
    return (
      <div className="space-y-5">
        <h1 className="text-xl font-bold tracking-tight">Stats</h1>
        <ReviewGate pressure={review} what="The stats" />
      </div>
    );
  }

  const tabs = (
      <div
        className="inline-flex rounded-lg border border-border bg-secondary/30 p-0.5"
        role="tablist"
        aria-label="Which half of the stats"
      >
        {HALVES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={half === id}
            onClick={() => setHalf(id)}
            // A pointer on its way to Habits starts the fetch before the click.
            onPointerEnter={id === "habits" ? () => void loadDashboard().catch(() => {}) : undefined}
            data-testid={`tab-stats-${id}`}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              half === id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>
  );

  return (
    <div className={focus ? "mx-auto max-w-[1192px] space-y-4" : "space-y-5"}>
      {focus ? <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <h1 className="text-xl font-bold tracking-tight">Stats</h1>
        <span className="mr-auto text-xs text-muted-foreground" aria-live="polite">{isLoading ? "Loading…" : n + (n === 1 ? " closed trade" : " closed trades")}</span>
        <div className="order-last flex w-full flex-wrap items-center gap-2 sm:order-none sm:w-auto empty:hidden">
          <ChapterSwitch compact />
          <Practice trades={scoped}/>
          <StatsFilters count={n} />
        </div>
        <DenomToggle />
      </div> : <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Stats</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {n} closed {n === 1 ? "trade" : "trades"}
            {half === "edge"
              ? " — what the record is worth, and where it comes from."
              : " — what your management and your habits are doing to it."}
          </p>
        </div>
        {/* One switch for the whole page. R and dollars are not two
            renderings of one number — they agree only when the size never
            varies — so flipping card by card would let two cards on the same
            screen answer in different units. */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Which chapter. Here and on the calendar: every other page shows
              the current one, and the choice lasts until you leave. */}
          {spans.length > 0 && (
            <div className="inline-flex rounded-md border border-border p-0.5 text-xs" role="group" aria-label="Which trades">
              {(
                [
                  ["all", "All", { kind: "all" }],
                  ["current", "This chapter", CURRENT],
                ] as const
              ).map(([id, label, v]) => (
                <button key={id} type="button" aria-pressed={view.kind === id} onClick={() => setView(v)} className={`rounded px-2 py-1 font-medium ${view.kind === id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`} data-testid={`button-chapter-${id}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <ChapterSwitch />
          <DenomToggle />
          <StyleSwitcher />
        </div>
      </div>}

      {/* The answer first, whichever half is open: the cards under the switch are its evidence. */}
      {focus ? isLoading ? <Skeleton className="h-72 w-full" /> : <StatsOverview trades={scoped} tags={tags} /> : <StatsAnswerCard trades={scoped} tags={tags} />}

      {tabs}

      {half === "edge" && <PlacementCard trades={scoped} />}

      {half === "edge" ? (
        <Analysis embedded overview={focus} />
      ) : (
        <Suspense fallback={<Skeleton className="h-64 w-full" />}>
          <Dashboard embedded />
        </Suspense>
      )}
    </div>
  );
}
