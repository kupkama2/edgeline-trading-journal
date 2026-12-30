import { Practice } from "@/components/chart/practice";
import { useLayout } from "@/lib/layout";
import { EvidenceList, SetupGroups } from "@/components/trade-evidence";
import { useStatTrades } from "@/lib/stat-trades";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useRoute } from "wouter";
import { BarChart3, Repeat, Crosshair, ListChecks } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { StatsOverview } from "@/components/stats-overview";
import { StatsFilters } from "@/components/stats-filters";
import { StyleSwitcher } from "@/components/style-switcher";
import { EdgeScoreChip } from "@/components/edge-score";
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

const sections = [
  { id: "performance", label: "Performance", icon: BarChart3 },
  { id: "edge", label: "Edge", icon: Crosshair },
  { id: "execution", label: "Execution", icon: ListChecks },
  { id: "habits", label: "Discipline", icon: Repeat },
] as const;
type Half = (typeof sections)[number]["id"];

export default function Stats() {
  const focus = useLayout().version === "v5";
  // The two old addresses still name a half, and following one has to switch
  // to it even when this page is already mounted — otherwise a bookmark to
  // /analysis silently shows whichever half was last looked at.
  const [onDashboard] = useRoute("/dashboard");
  const [onAnalysis] = useRoute("/analysis");
  const [half, setHalf] = useState<Half>(onDashboard ? "habits" : focus && !onAnalysis ? "performance" : "edge");
  const current = focus || half==="edge" || half==="habits" ? half : "edge";
  useEffect(() => {
    if (onDashboard) setHalf("habits");
    else if (onAnalysis) setHalf("edge");
  }, [onDashboard, onAnalysis]);
  const query = useStatTrades();
  const { data: trades = [], isLoading } = query;
  const filtered = useStyleScopedTrades(trades);
  const scoped = useMemo(()=>focus ? filtered.filter(t=>!t.paper) : filtered,[focus,filtered]);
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

  if (!query.data && (query.isError || query.isPaused)) return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold tracking-tight">Stats</h1>
      <p role="status" className="text-sm text-muted-foreground">
        {query.isPaused ? "Offline. Waiting for the journal." : <>Journal unavailable. <button className="text-primary hover:underline" onClick={() => void query.refetch()}>Retry</button></>}
      </p>
    </div>
  );

  const tabs = (
      <div
        className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-secondary/30 p-0.5"
        role="tablist"
        aria-label="Statistics section"
      >
        {(focus ? sections : HALVES).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={current === id}
            tabIndex={current === id ? 0 : -1}
            onKeyDown={event => {
              const list = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
              if (!list?.length) return;
              const index = Array.from(list).indexOf(event.currentTarget);
              const to = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: list.length - 1 }[event.key];
              if (to == null) return;
              event.preventDefault();
              const tab = list[(to + list.length) % list.length];
              tab.focus();
              tab.click();
            }}
            onClick={() => setHalf(id)}
            // A pointer on its way to Habits starts the fetch before the click.
            onPointerEnter={id === "habits" ? () => void loadDashboard().catch(() => {}) : undefined}
            data-testid={`tab-stats-${id}`}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              current === id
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
        <EdgeScoreChip />
        <DenomToggle />
      </div> : <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Stats</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {isLoading ? "Loading…" : n + (n === 1 ? " closed trade" : " closed trades")}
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

      {query.data && (query.isError || query.isPaused) && <p role="status" className="text-xs text-amber-500">Showing saved trades. Journal refresh unavailable.</p>}
      {focus && tabs}
      {isLoading ? <Skeleton className="h-72 w-full" /> : focus ? <>
        {current === "performance" && <>
          <StatsOverview trades={scoped} tags={tags} />
          <details className="rounded-lg border bg-card px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium hover:text-primary">Closed trades · {n}</summary>
            <EvidenceList trades={closedTrades(scoped)} />
          </details>
        </>}
        {current === "edge" && <><SetupGroups trades={scoped}/><Analysis embedded overview /></>}
        {current === "execution" && <>
          <PlacementCard trades={scoped} />
          {!scoped.some(t=>t.status==="closed" && t.initialStop!=null && t.exitPrice!=null && !t.contract?.trim()) &&
            <p className="text-sm text-muted-foreground">No eligible closed trades with recorded risk in this view.</p>}
        </>}
      </> : <>
        <StatsAnswerCard trades={scoped} tags={tags} />
        {tabs}
        {current === "edge" && <><PlacementCard trades={scoped} /><Analysis embedded /></>}
      </>}
      {current === "habits" && <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <Dashboard embedded />
      </Suspense>}
    </div>
  );
}
