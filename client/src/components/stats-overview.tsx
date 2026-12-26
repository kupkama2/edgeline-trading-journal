import { useMemo } from "react";
import { useLocation } from "wouter";
import { drawdown } from "@shared/streaks";
import { fmtMoney, fmtR } from "@shared/metrics";
import { statsAnswer, type Factor, ANSWER_MIN_HABIT, ANSWER_MIN_R, ANSWER_MIN_TRADES } from "@shared/stats-answer";
import type { MistakeTag, TradeWithTags } from "@shared/schema";
import { useDenom } from "@/lib/denom";
import { setJumpDay } from "@/lib/jump";
import { EquityCurve } from "./equity-curve";

const tone = (n: number) => n > 0 ? "text-gain" : n < 0 ? "text-loss" : "";
const date = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function Factors({ title, rows }: { title: string; rows: Factor[] }) {
  const row = (f: Factor) => (
    <li key={f.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
      <div className="min-w-0">
        <p className="break-words first-letter:uppercase" title={f.label}>{f.label.replace(/^management: /, "")}</p>
        <p className="text-xs text-muted-foreground">{f.trades} trades · {f.winRate == null ? "vs original plan" : Math.round(f.winRate * 100) + "% wins"}</p>
      </div>
      <b className={`shrink-0 tabular-nums ${tone(f.totalR)}`}>{fmtR(f.totalR, 1)}</b>
    </li>
  );
  return <section>
    <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
    <ul>{rows.slice(0, 2).map(row)}</ul>
    {rows.length > 2 && <details>
      <summary className="cursor-pointer py-1.5 text-xs text-muted-foreground hover:text-foreground">{rows.length - 2} more</summary>
      <ul>{rows.slice(2).map(row)}</ul>
    </details>}
  </section>;
}

export function StatsOverview({ trades, tags }: { trades: TradeWithTags[]; tags: MistakeTag[] }) {
  const a = useMemo(() => statsAnswer(trades, tags), [trades, tags]);
  const dd = useMemo(() => drawdown(trades), [trades]);
  const points = dd.equityR;
  const [, navigate] = useLocation();
  const usd = useDenom().denom === "USD";
  if (!a.trades) return <p data-tour="stats-answer" className="rounded-xl border p-5 text-sm text-muted-foreground">No closed trades in this view. Check the chapter and filters.</p>;
  const total = usd ? points.at(-1)?.cumulativePnL : a.measured ? a.totalR : undefined;
  const factors = !!(a.working.length || a.costing.length);
  const metrics = [
    ["Win rate", a.winRate == null ? "—" : Math.round(a.winRate * 100) + "%"],
    ["Avg win / loss", [a.avgWinR, a.avgLossR].map(x => x == null ? "—" : Math.abs(x).toFixed(1) + "R").join(" / ")],
    ["Max drawdown", usd ? fmtMoney(-dd.maxDrawdownPnL || 0) : a.drawdown ? fmtR(-a.drawdown.r, 1) : "0R"],
  ];
  return (
    <section data-tour="stats-answer" data-testid="card-stats-answer" className={`grid overflow-hidden rounded-xl border border-card-border bg-card ${factors ? "lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]" : ""}`}>
      <div className="min-w-0 p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="flex items-baseline gap-2 text-sm text-muted-foreground">
            {usd ? "Net P&L" : "Net R"}
            <strong className={`text-2xl font-semibold tracking-tight tabular-nums ${total == null ? "" : tone(total)}`}>{usd ? fmtMoney(total) : fmtR(total, 1)}</strong>
          </h2>
          <span className="text-xs text-muted-foreground">{a.measured < a.trades ? `${a.trades - a.measured} without a stop` : "Daily equity"}</span>
        </div>
        {points.length >= 2 && total != null ? <div className="mt-4">
          <EquityCurve compact key={usd ? "usd" : "r"} points={points} onSelect={day => { setJumpDay(day); navigate("/calendar"); }} />
          <div className="flex justify-between text-xs text-muted-foreground"><span>{date(points[0].day)}</span><span>{date(points[points.length - 1].day)}</span></div>
        </div> : <p className="mt-3 text-sm text-muted-foreground">{total == null ? "Add initial stops to measure results in R." : "The curve starts after two trading days."}</p>}
        {!!a.measured && <dl className="mt-4 grid grid-cols-3 gap-2 border-t pt-3 tabular-nums">
          {metrics.map(([label, value]) => <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-sm font-semibold sm:text-lg">{value}</dd>
          </div>)}
        </dl>}
      </div>
      {factors && <aside className="min-w-0 space-y-3 border-t p-4 sm:p-5 lg:border-l lg:border-t-0">
        {!!a.working.length && <Factors title="What helped" rows={a.working} />}
        {!!a.costing.length && <Factors title="What hurt" rows={a.costing} />}
        <details className="text-xs leading-relaxed text-muted-foreground">
          <summary className="cursor-pointer py-1.5 hover:text-foreground">How these are ranked</summary>
          Win rate and average win and loss use trades with a measurable R. Net P&L and its drawdown include closed trades without a stop. Groups need at least {ANSWER_MIN_TRADES} measured trades or {ANSWER_MIN_HABIT} for habits, and a gain or loss of at least {ANSWER_MIN_R}R. Groups overlap. Management compares the actual exit with the original plan.
        </details>
      </aside>}
    </section>
  );
}
