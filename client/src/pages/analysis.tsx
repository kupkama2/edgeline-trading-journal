import { useStatTrades } from "@/lib/stat-trades";
import { Why } from "@/components/why";
import { Fold } from "@/components/fold";
import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Download, EyeOff, Flame, Snowflake, TrendingDown } from "lucide-react";
import { useMistakeTags } from "@/lib/data";
import { useStyleScopedTrades } from "@/lib/style-filter";
import { StyleSwitcher } from "@/components/style-switcher";
import { ImportCsvDialog } from "@/components/import-csv";
import { EquityCurve } from "@/components/equity-curve";
import { ExcursionChart } from "@/components/excursion-chart";
import { EdgeCard } from "@/components/edge-card";
import { CohortCard } from "@/components/cohort-card";
import { SizeCard } from "@/components/size-card";
import { EntryTypeCard } from "@/components/entry-type-card";
import { FixedTargetCard } from "@/components/fixed-target-card";
import { RDistributionChart } from "@/components/r-distribution";
import { describeShape, rDistribution } from "@shared/distribution";
import { setJumpDay } from "@/lib/jump";
import { useLocation } from "wouter";
import {
  byAccount,
  byEntryType,
  bySource,
  byHighlight,
  byHour,
  byMistake,
  bySetup,
  byConfluence,
  bySymbol,
  byWeekday,
  closedTrades,
  type Slice,
} from "@shared/breakdowns";
import { drawdown, streaks } from "@shared/streaks";
import { MIN_SAMPLE, simulate } from "@shared/montecarlo";
import { missedStats } from "@shared/missed";
import { excursions, exitTimingSummary, stopQuality, summariseExcursions } from "@shared/excursion";
import { fmtFees, fmtMoney, fmtR } from "@shared/metrics";
import { useDenom, useFig } from "@/lib/denom";

/**
 * Where the number comes from.
 *
 * The dashboard says what your trading is worth; this says which hour, which
 * weekday, which instrument and which setup produced it. Every figure is
 * derived from the trade log at render time — nothing here is stored, so it
 * cannot drift from the journal.
 *
 * Expectancy per trade leads every table rather than total R, because totals
 * reward the bucket you traded most and the question is which bucket is
 * actually better.
 */

const TABS = [
  { id: "hour", label: "Hour of day" },
  { id: "weekday", label: "Weekday" },
  { id: "symbol", label: "Instrument" },
  { id: "account", label: "Account" },
  { id: "entry", label: "Entry" },
  { id: "source", label: "Source" },
  { id: "setup", label: "Setup" },
  { id: "confluence", label: "Reasons" },
  { id: "mistake", label: "Demon" },
  { id: "highlight", label: "Green flag" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/** A bar that reads from a shared zero, so buckets are comparable at a glance. */
function ExpectancyBar({ value, scale }: { value: number; scale: number }) {
  const pct = scale > 0 ? Math.min(100, (Math.abs(value) / scale) * 100) : 0;
  const positive = value >= 0;
  return (
    <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-secondary/60">
      <div
        className={`absolute top-0 h-full ${positive ? "bg-gain/70" : "bg-loss/70"}`}
        style={{
          width: `${pct / 2}%`,
          left: positive ? "50%" : `${50 - pct / 2}%`,
        }}
      />
      <div className="absolute left-1/2 top-0 h-full w-px bg-border" />
    </div>
  );
}

function SliceTable({ rows, empty }: { rows: Slice[]; empty: string }) {
  const fig = useFig();
  const { denom } = useDenom();
  /* The BAR always reads R, whichever unit the columns are in. It exists to
     compare buckets against each other, and in dollars a bucket of big
     positions towers over a better one that happened to be traded small —
     which is the exact confusion this page is meant to remove. */
  const scale = Math.max(...rows.map((r) => Math.abs(r.expectancyR)), 0.5);
  // The fees column only earns its width once something is actually paying it.
  const showFees = rows.some((r) => r.totalFees > 0);

  if (!rows.length) {
    return <p className="py-6 text-center text-[12px] text-muted-foreground">{empty}</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-[12px]">
        <thead>
          <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted-foreground">
            <th className="py-1.5 pr-2 text-left font-medium">Bucket</th>
            <th className="px-2 py-1.5 text-right font-medium">n</th>
            <th className="px-2 py-1.5 text-right font-medium">Win %</th>
            <th className="px-2 py-1.5 text-right font-medium">{denom === "USD" ? "Exp $" : "Exp R"}</th>
            <th className="px-2 py-1.5 text-right font-medium">{denom === "USD" ? "Total $" : "Total R"}</th>
            <th className="px-2 py-1.5 text-right font-medium">
              {showFees ? "Net P&L" : "P&L"}
            </th>
            {showFees && <th className="px-2 py-1.5 text-right font-medium">Fees</th>}
            {/* Always the R bar, whichever unit the columns show — said out
                loud, because a bar that did not follow the column it sits
                beside would otherwise read as a mislabelled one. */}
            <th className="w-28 py-1.5 pl-2 text-left font-medium">
              vs zero{denom === "USD" ? " (R)" : ""}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.key}
              className="border-b border-border/40 last:border-0"
              data-testid={`slice-row-${r.key}`}
            >
              <td className="py-1.5 pr-2 font-medium">{r.label}</td>
              <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">{r.count}</td>
              <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">
                {(r.winRate * 100).toFixed(0)}%
              </td>
              <td
                className={`px-2 py-1.5 text-right font-mono font-semibold ${
                  r.expectancyR >= 0 ? "text-gain" : "text-loss"
                }`}
              >
                {fig(r.expectancyR, r.count ? r.totalPnL / r.count : 0)}
              </td>
              <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">
                {fig(r.totalR, r.totalPnL)}
              </td>
              <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">
                {fmtMoney(r.totalPnL)}
              </td>
              {showFees && (
                <td
                  className="px-2 py-1.5 text-right font-mono text-muted-foreground/70"
                  data-testid={`slice-fees-${r.key}`}
                >
                  {r.totalFees > 0 ? `−${fmtFees(r.totalFees)}` : "—"}
                </td>
              )}
              <td className="py-1.5 pl-2">
                <ExpectancyBar value={r.expectancyR} scale={scale} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "good" | "bad";
  testId?: string;
}) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p
        className={`font-mono text-sm font-semibold ${
          tone === "good" ? "text-gain" : tone === "bad" ? "text-loss" : ""
        }`}
        data-testid={testId}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export default function Analysis({ embedded = false, overview = false }: { embedded?: boolean; overview?: boolean } = {}) {
  const fig = useFig();
  const { denom } = useDenom();
  const { data: trades = [], isLoading } = useStatTrades();
  const { data: tags = [] } = useMistakeTags();
  const scoped = useStyleScopedTrades(trades);
  const [, navigate] = useLocation();
  const [tab, setTab] = useState<TabId>("hour");
  const [importOpen, setImportOpen] = useState(false);
  const [horizon, setHorizon] = useState(100);
  // Streaky mode draws blocks of 4 consecutive trades, so the loss clusters
  // you actually produced survive into the simulation.
  const [blocky, setBlocky] = useState(false);

  const closed = useMemo(() => closedTrades(scoped), [scoped]);
  const dd = useMemo(() => drawdown(scoped), [scoped]);
  const st = useMemo(() => streaks(scoped), [scoped]);
  const sim = useMemo(
    () => simulate(scoped, { horizon, runs: 2000, blockSize: blocky ? 4 : 1 }),
    [scoped, horizon, blocky],
  );
  const missed = useMemo(() => missedStats(scoped), [scoped]);
  const dist = useMemo(() => rDistribution(scoped), [scoped]);
  const shape = useMemo(() => (dist ? describeShape(dist) : null), [dist]);
  const exc = useMemo(() => excursions(scoped), [scoped]);
  const excSummary = useMemo(() => summariseExcursions(exc), [exc]);
  const timing = useMemo(() => exitTimingSummary(scoped), [scoped]);
  const stops = useMemo(() => stopQuality(scoped), [scoped]);

  const rows = useMemo(() => {
    switch (tab) {
      case "hour":
        return byHour(scoped);
      case "weekday":
        return byWeekday(scoped);
      case "symbol":
        return bySymbol(scoped);
      case "account":
        return byAccount(scoped);
      case "entry":
        return byEntryType(scoped);
      case "source":
        return bySource(scoped);
      case "setup":
        return bySetup(scoped);
      case "confluence":
        return byConfluence(scoped);
      case "mistake":
        return byMistake(scoped, tags);
      case "highlight":
        return byHighlight(scoped);
    }
  }, [tab, scoped, tags]);

  if (isLoading) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  const tools = (
    <div className="flex flex-wrap items-start justify-between gap-3">
        {embedded ? (
          <span />
        ) : (
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Analysis</h1>
            <p className="text-[12px] text-muted-foreground">
              {closed.length} closed {closed.length === 1 ? "trade" : "trades"} sliced by when,
              what and why.
            </p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {!embedded && <StyleSwitcher />}
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-[12px]"
            onClick={() => setImportOpen(true)}
            data-testid="button-open-csv-import"
          >
            Import CSV
          </Button>
          {/* A plain link, not fetch-and-blob: the browser's own download path
              handles the Content-Disposition header and streams large files. */}
          <a href="/api/export.csv" download>
            <Button size="sm" variant="outline" className="h-7 text-[12px]" data-testid="button-export-csv">
              <Download className="mr-1.5 h-3 w-3" />
              Export CSV
            </Button>
          </a>
        </div>
      </div>
  );

  return (
    <div className={embedded ? "space-y-4" : "space-y-4 p-4 sm:p-6"}>
      {!overview && tools}

      {/* ---------------------------- the curve ---------------------------- */}
      <Fold id="stats.Streaks and drawdown" title="Streaks and drawdown">
      <Card className="border-card-border bg-card p-4">
        {!overview && <h2 className="mb-3 text-sm font-semibold tracking-tight">Streaks and drawdown</h2>}
        {!overview && dd.equityR.length >= 2 && (
          <div className="mb-4">
            <p className="mb-1 text-[11px] uppercase tracking-wider text-muted-foreground">
              Equity, cumulative {denom === "USD" ? "P&L" : "R"} by day
            </p>
            <EquityCurve
              points={dd.equityR}
              onSelect={(day) => {
                setJumpDay(day);
                navigate("/calendar");
              }}
            />
          </div>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Stat
            label="Max drawdown"
            /* Both legs negated: a drawdown is a fall, and fmtR signs its
               input — so the positive magnitude the module reports would
               print as "+2.00R", which reads as a gain. */
            value={fig(-dd.maxDrawdownR, -dd.maxDrawdownPnL)}
            hint={
              dd.troughDay
                ? `${dd.troughLengthDays}d to ${dd.troughDay}${dd.recovered ? " · recovered" : " · not recovered"}`
                : "no decline yet"
            }
            tone={dd.maxDrawdownR > 0 ? "bad" : undefined}
            testId="stat-max-drawdown"
          />
          <Stat
            label="Currently"
            value={dd.currentDrawdownR > 0 ? fig(-dd.currentDrawdownR, -dd.currentDrawdownPnL) : "at highs"}
            hint={dd.currentDrawdownR > 0 ? "below your peak" : "no open drawdown"}
            tone={dd.currentDrawdownR > 0 ? "bad" : "good"}
          />
          <Stat
            label="Longest win run"
            value={`${st.longestWin}`}
            hint="consecutive winners"
            tone={st.longestWin > 0 ? "good" : undefined}
          />
          <Stat
            label="Longest loss run"
            value={`${st.longestLoss}`}
            hint="consecutive losers"
            tone={st.longestLoss > 0 ? "bad" : undefined}
          />
          <Stat
            label="Best day"
            value={dd.bestDay ? fmtMoney(dd.bestDay.pnl) : "—"}
            hint={dd.bestDay?.day}
            tone="good"
          />
          <Stat
            label="Worst day"
            value={dd.worstDay ? fmtMoney(dd.worstDay.pnl) : "—"}
            hint={dd.worstDay?.day}
            tone="bad"
          />
        </div>

        {st.current !== 0 && (
          <div className="mt-3 flex items-center gap-1.5 text-[12px]">
            {st.current > 0 ? (
              <Flame className="h-3 w-3 text-gain" />
            ) : (
              <Snowflake className="h-3 w-3 text-loss" />
            )}
            <span className="text-muted-foreground">
              Right now: {Math.abs(st.current)} {st.current > 0 ? "winner" : "loser"}
              {Math.abs(st.current) === 1 ? "" : "s"} in a row.
            </span>
          </div>
        )}
      </Card>
      </Fold>

      {/* --------------------------- R distribution -------------------------- */}
      {dist && (
        <Card
          className="scroll-mt-20 border-card-border bg-card p-4 transition-shadow"
        >
          <div className="mb-3">
            <h2 className="text-sm font-semibold tracking-tight">The shape of the edge</h2>
            <Why>
              Every closed trade sorted into {dist.binSize}R buckets. Expectancy is one number;
              this is the distribution it came from.
            </Why>
          </div>
          <RDistributionChart d={dist} />
          <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {/* Read in whichever unit is switched on. Deliberately not a
                conversion of one another: the dollar figures come off the
                trades' own realised P&L, so a positive median R beside a
                negative median dollar says the trades above the middle were
                the small ones — which no single unit can tell you. */}
            <Stat
              label="Typical trade"
              value={fig(dist.medianR, dist.medianPnL)}
              hint="median — half above, half below"
              tone={(denom === "USD" ? dist.medianPnL : dist.medianR) >= 0 ? "good" : "bad"}
              testId="stat-median-r"
            />
            <Stat
              label="Average trade"
              value={fig(dist.meanR, dist.meanPnL)}
              hint="expectancy per trade"
              tone={(denom === "USD" ? dist.meanPnL : dist.meanR) >= 0 ? "good" : "bad"}
            />
            <Stat
              label="Best single win"
              value={`${Math.round(dist.topWinShare * 100)}%`}
              hint="of everything you won"
              tone={dist.topWinShare >= 0.4 ? "bad" : undefined}
              testId="stat-top-win-share"
            />
            <Stat
              label="Range"
              value={`${fig(dist.worstR, dist.worstPnL)} … ${fig(dist.bestR, dist.bestPnL)}`}
              hint={`${dist.count} closed trades`}
            />
          </div>
          {shape && (
            <p
              className="mt-3 text-[12px] leading-snug text-muted-foreground"
              data-testid="text-shape-verdict"
            >
              {shape}
            </p>
          )}
        </Card>
      )}

      {/* --------------------- Where the management edge is -------------------- */}
      {/* Sits directly above the travel chart on purpose: that one shows how far
          each trade went, this one says what your decisions did with it. */}
      <Fold id="stats.Where the management edge is" title="Where the management edge is" tour="stats-management">
        <EdgeCard trades={scoped} />
      </Fold>

      {/* The same trades, sliced the other way. The card above files them by
          what the plan was going to do; this one by how they finished and
          whether you touched them, which is the slice you actually think in
          after a week. They can disagree, and where they do is the finding. */}
      <Fold id="stats.By how they finished" title="By how they finished">
        <CohortCard trades={scoped} />
      </Fold>

      {/* The third slice of the same trades: not what you did after the entry,
          but how much you had on when you did it. */}
      <Fold id="stats.By size" title="By size">
        <SizeCard trades={scoped} />
      </Fold>

      {/* How the trade was entered: whether waiting for a limit beats taking the market. */}
      <Fold id="stats.Limit vs market entries" title="Limit vs market entries">
        <EntryTypeCard trades={scoped} />
      </Fold>

      {/* Not how you managed the exit, but whether one plain target would
          have beaten it — and which. */}
      <Fold id="stats.A fixed target instead" title="A fixed target instead">
        <FixedTargetCard trades={scoped} />
      </Fold>

      {/* ------------------------ MAE / MFE excursion ------------------------ */}
      <Fold id="stats.How far each trade travelled" title="How far each trade travelled" tour="stats-excursion">
      <Card className="border-card-border bg-card p-4">
        <div className="mb-3">
          {!overview && <h2 className="text-sm font-semibold tracking-tight">How far each trade travelled</h2>}
          <Why>
            Best reach and worst dip per trade, with your exit marked. Green above your exit
            is give-back — the move offered it while you held. Red below is heat the trade
            took first. Grey is what happened once you were out: on top, ground it made
            without you; underneath, how much worse it got — on a stop-out, what the stop
            saved you.
          </Why>
        </div>

        {exc.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-muted-foreground" data-testid="excursion-empty">
            No path data yet. Add MAE/MFE when closing a trade — drop the outcome chart or type
            them — and each trade's travel appears here.
          </p>
        ) : (
          <>
            <ExcursionChart
              rows={exc}
              onSelect={(id) => navigate(`/trade/${id}`)}
            />
            {excSummary && (
              // Four base stats plus up to two aftermath ones. Six goes to two
              // rows of three rather than one row of six, which at this size
              // stops being a row of numbers and becomes a wall of them.
              <div
                className={`mt-3 grid grid-cols-2 gap-4 ${
                  excSummary.avgLeftBehindR != null && excSummary.avgAvoidedR != null
                    ? "sm:grid-cols-3"
                    : excSummary.avgLeftBehindR != null || excSummary.avgAvoidedR != null
                      ? "sm:grid-cols-5"
                      : "sm:grid-cols-4"
                }`}
              >
                <Stat
                  label="Avg best reach"
                  value={`${fmtR(excSummary.avgMfeR)}`}
                  hint="how far trades ran"
                  tone="good"
                />
                <Stat
                  label="Avg you kept"
                  value={excSummary.avgCapture != null ? `${Math.round(excSummary.avgCapture * 100)}%` : "—"}
                  hint="of the favourable move"
                  tone={excSummary.avgCapture != null && excSummary.avgCapture < 0.5 ? "bad" : undefined}
                  testId="stat-avg-capture"
                />
                <Stat
                  label="Avg worst dip"
                  value={`${fmtR(excSummary.avgMaeR)}`}
                  hint="heat taken per trade"
                  tone="bad"
                />
                <Stat
                  label="Deepest winner dip"
                  value={`${fmtR(excSummary.deepestWinnerMaeR)}`}
                  hint="how tight is too tight"
                />
                {/* Deliberately averaged over the trades that recorded a
                    post-exit peak only. Counting the unmeasured ones as zero
                    would read as "it never runs on after I leave" — a claim
                    the data has not made. */}
                {excSummary.avgLeftBehindR != null && (
                  <Stat
                    label="Avg ran on after"
                    value={`${fmtR(excSummary.avgLeftBehindR)}`}
                    hint={`without you, on ${excSummary.leftBehindCount} measured`}
                    tone={excSummary.avgLeftBehindR >= 0.5 ? "bad" : undefined}
                    testId="stat-avg-left-behind"
                  />
                )}
                {/* Its counterweight. Shown as GOOD when it is large: this is
                    the one number here that argues for the exit rather than
                    against it, and a log where every stat can only ever say
                    "you got out too soon" teaches one thing, forever. */}
                {excSummary.avgAvoidedR != null && (
                  <Stat
                    label="Avg exit avoided"
                    value={`${fmtR(excSummary.avgAvoidedR)}`}
                    hint={`it got worse without you, on ${excSummary.avoidedCount} measured`}
                    tone={excSummary.avgAvoidedR >= 0.5 ? "good" : undefined}
                    testId="stat-avg-avoided"
                  />
                )}
              </div>
            )}
            {/* The two halves of "it went higher", finally separated: given
                back is the late story (in-trade peak, closed below it), left
                behind is the early one (it ran on after the exit). Which total
                is chronically bigger answers "do I cut winners or hold them
                past the move" with a number instead of a feeling. */}
            {timing && (timing.gaveBackTrades > 0 || timing.leftBehindTrades > 0) && (
              <div
                className="mt-3 rounded-md border border-border/60 px-3 py-2 text-[12px]"
                data-testid="exit-timing-summary"
              >
                <span className="font-semibold">Exit timing:</span>{" "}
                gave back {timing.gaveBackTotalR.toFixed(1)}R across {timing.gaveBackTrades}{" "}
                {timing.gaveBackTrades === 1 ? "trade" : "trades"} · left behind{" "}
                {timing.leftBehindTotalR.toFixed(1)}R across {timing.leftBehindTrades}{" "}
                {timing.leftBehindTrades === 1 ? "trade" : "trades"}
                {timing.lean === "early" && (
                  <span className="text-amber-500">
                    {" "}— the bigger cost is closing early. The data agrees with letting them run.
                  </span>
                )}
                {timing.lean === "late" && (
                  <span className="text-amber-500">
                    {" "}— the bigger cost is holding past the move.
                  </span>
                )}
              </div>
            )}
            {/* The other half of the exit-timing argument, and the only one
                that can come out in the stop's favour. Give-back and runs
                left behind both say "stay in longer"; nothing else in this
                card ever says a stop earned its money. */}
            {stops && stops.verdict && (
              <div
                className="mt-2 rounded-md border border-border/60 px-3 py-2 text-[12px]"
                data-testid="stop-quality-summary"
              >
                <span className="font-semibold">Your stops:</span> saved{" "}
                {stops.savedTotalR.toFixed(1)}R across {stops.vindicated}{" "}
                {stops.vindicated === 1 ? "stop-out" : "stop-outs"} that kept going ·{" "}
                {stops.wickedOut} wicked out and came back {stops.wickedTotalR.toFixed(1)}R
                {stops.verdict === "too tight" && (
                  <span className="text-amber-500">
                    {" "}— more often the low than the escape. Room, or a smaller size, buys
                    the same risk with fewer of these.
                  </span>
                )}
                {stops.verdict === "earning its keep" && (
                  <span className="text-gain">
                    {" "}— the stop is doing its job. Widening it would have cost more than
                    it saved.
                  </span>
                )}
                <span className="text-muted-foreground">
                  {" "}({stops.measured} stop-outs with the aftermath recorded)
                </span>
              </div>
            )}
            <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
              {excSummary && excSummary.avgCapture != null && excSummary.avgCapture < 0.5
                ? "You're keeping under half of the average move — the edge finds runs the exit gives back. Look at trailing wider or targeting further."
                : "Winners that routinely dip well past your stop distance before working are the sign a tighter stop would cut good trades."}
              {" "}Showing {exc.length} {exc.length === 1 ? "trade" : "trades"} with recorded path.
            </p>
          </>
        )}
      </Card>
      </Fold>

      {/* -------------------------- the breakdowns -------------------------- */}
      <Fold id="stats.Breakdowns" title="Breakdowns">
      <Card className="border-card-border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {TABS.map((t) => (
            <Button
              key={t.id}
              size="sm"
              variant={tab === t.id ? "default" : "ghost"}
              className="h-7 text-[12px]"
              onClick={() => setTab(t.id)}
              data-testid={`tab-${t.id}`}
            >
              {t.label}
            </Button>
          ))}
        </div>
        <SliceTable
          rows={rows}
          empty={
            tab === "setup"
              ? "No setups tagged yet — write a rationale when logging and they appear here."
              : tab === "confluence"
                ? "No closed trades yet — once there are, this says whether trades with more reasons behind them do better."
              : tab === "mistake"
                ? "No demons tagged on closed trades yet."
                : tab === "highlight"
                  ? "Nothing marked as done right yet — flag what you nailed when closing a trade."
                  : tab === "entry"
                    ? "No closed trades yet."
                  : tab === "account"
                    ? "No accounts recorded yet — pick one when logging a trade and it shows up here."
                    : tab === "source"
                      ? "No closed trades yet — once you have some, this splits them by whose idea they were."
                      : "No closed trades yet."
          }
        />
        {(tab === "mistake" || tab === "setup" || tab === "highlight") && rows.length > 0 && (
          <p className="mt-2 text-[11px] text-muted-foreground">
            A trade can carry more than one{" "}
            {tab === "mistake" ? "demon" : tab === "highlight" ? "green flag" : "setup"}, so these
            rows overlap and will not sum to your totals.
          </p>
        )}
      </Card>
      </Fold>

      {/* --------------------------- monte carlo --------------------------- */}
      <Fold id="stats.If this edge keeps running" title="If this edge keeps running">
      <Card className="border-card-border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            {!overview && <h2 className="text-sm font-semibold tracking-tight">If this edge keeps running</h2>}
            <Why>
              2,000 simulated runs, resampling your own closed trades. Read the drawdown row, not
              the median.
            </Why>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {[50, 100, 250].map((h) => (
              <Button
                key={h}
                size="sm"
                variant={horizon === h ? "default" : "ghost"}
                className="h-7 text-[12px]"
                onClick={() => setHorizon(h)}
                data-testid={`horizon-${h}`}
              >
                {h}
              </Button>
            ))}
            <span className="mx-1 h-4 w-px bg-border" />
            {/* Independent draws assume results never cluster; streaky mode
                resamples runs of 4 consecutive trades so your actual loss
                clusters survive into the simulation. */}
            {(
              [
                [false, "independent"],
                [true, "streaky"],
              ] as const
            ).map(([mode, label]) => (
              <Button
                key={label}
                size="sm"
                variant={blocky === mode ? "default" : "ghost"}
                className="h-7 text-[12px]"
                onClick={() => setBlocky(mode)}
                title={
                  mode
                    ? "Blocks of 4 consecutive trades — keeps your loss clustering"
                    : "Each trade drawn independently"
                }
                data-testid={`mc-mode-${label}`}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>

        {!sim ? (
          <p className="py-4 text-center text-[12px] text-muted-foreground" data-testid="mc-too-few">
            Needs at least {MIN_SAMPLE} closed trades to say anything honest — you have{" "}
            {closed.length}.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              {(
                [
                  ["Worst 5%", sim.finalR.p5],
                  ["Lower quartile", sim.finalR.p25],
                  ["Median", sim.finalR.p50],
                  ["Upper quartile", sim.finalR.p75],
                  ["Best 5%", sim.finalR.p95],
                ] as const
              ).map(([label, v]) => (
                <Stat
                  key={label}
                  label={label}
                  value={fmtR(v)}
                  tone={v >= 0 ? "good" : "bad"}
                  testId={`mc-${label.replace(/\s+/g, "-").toLowerCase()}`}
                />
              ))}
            </div>

            <div className="rounded-md border border-border p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5">
                <TrendingDown className="h-3 w-3 text-muted-foreground" />
                <span className="text-[12px] font-semibold">
                  Drawdown you should expect to sit through
                </span>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Typical (median)" value={`${sim.maxDrawdownR.p50.toFixed(2)}R`} />
                <Stat label="1 run in 4" value={`${sim.maxDrawdownR.p75.toFixed(2)}R`} />
                <Stat label="1 run in 10" value={`${sim.maxDrawdownR.p90.toFixed(2)}R`} />
                <Stat
                  label="1 run in 20"
                  value={`${sim.maxDrawdownR.p95.toFixed(2)}R`}
                  tone="bad"
                  testId="mc-dd-p95"
                />
              </div>
              <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
                {blocky
                  ? "Streaky mode: blocks of 4 consecutive trades, so the loss runs you actually produced are in these numbers."
                  : "Sampled independently, so clustered losses are not modelled — if your losers come in runs, real drawdowns will be deeper than this. Try streaky mode."}
              </p>
            </div>

            <div className="flex flex-wrap gap-2 text-[12px]">
              <Badge variant="secondary" className="font-mono" data-testid="mc-prob-losing">
                {(sim.probLosing * 100).toFixed(0)}% of runs end below break-even
              </Badge>
              <Badge variant="outline" className="font-mono">
                {(sim.probDrawdown10R * 100).toFixed(0)}% touch −10R
              </Badge>
              <Badge variant="outline" className="font-mono">
                from {sim.sampleSize} trades · {fmtR(sim.expectancyR)} each
              </Badge>
            </div>
          </div>
        )}
      </Card>
      </Fold>

      {/* -------------------------- missed trades -------------------------- */}
      {missed.count > 0 && (
        <Card className="border-card-border bg-card p-4" data-testid="card-missed">
          <div className="mb-3 flex items-start gap-2">
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-sm font-semibold tracking-tight">The ones you didn't take</h2>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                {missed.resolved} of {missed.count} resolved. Winners priced at their planned R,
                losers at −1R.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat
              label="Would have won"
              value={`${missed.wouldHaveWon}`}
              hint={`${fmtR(missed.forgoneR)} forgone`}
              tone={missed.wouldHaveWon > 0 ? "bad" : undefined}
            />
            <Stat
              label="Would have lost"
              value={`${missed.wouldHaveLost}`}
              hint={`${missed.avoidedR.toFixed(2)}R avoided`}
              tone={missed.wouldHaveLost > 0 ? "good" : undefined}
            />
            <Stat
              label="Net"
              value={fmtR(missed.netR)}
              hint={missed.netR >= 0 ? "hesitation cost you" : "your filter earned this"}
              tone={missed.netR > 0 ? "bad" : "good"}
              testId="stat-missed-net"
            />
            <Stat
              label="Unresolved"
              value={`${missed.count - missed.resolved}`}
              hint="mark what they did"
            />
          </div>

          {missed.resolved > 0 && (
            <p className="mt-3 text-[12px] leading-snug text-muted-foreground">
              {missed.netR > 0
                ? "Skipped setups would have made money. The trades you talk yourself out of are worth more than the ones you avoid."
                : "Skipped setups would have lost money. Whatever is making you pass is working — the discomfort is the price of a good rule."}
            </p>
          )}
        </Card>
      )}

      {overview && tools}
      <ImportCsvDialog open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
