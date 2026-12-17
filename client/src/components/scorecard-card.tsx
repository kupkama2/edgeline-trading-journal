/**
 * The first thing you see: is the trading working?
 *
 * Four figures and a curve. Win rate never stands alone — it sits beside the
 * payoff that decides whether it means anything — and the curve is cumulative
 * R rather than dollars, so the shape reflects the decisions rather than the
 * size they were taken in.
 *
 * Every figure is a button, because a figure on a homepage is a conclusion and
 * the only honest thing to do with a conclusion is show the working: clicking
 * one lands on the card underneath it, on the right half of Stats, with the
 * card highlighted. The hints under each figure are the arithmetic that
 * produced it — "14 of 22", "$1,240 won ÷ $310 lost" — and nothing else, so
 * there is never a sentence here telling you how to feel about a number.
 *
 * The tone follows the record honestly. A rising curve is emerald and says so;
 * a falling one is not dressed up, because a journal that flatters you during
 * a drawdown is worse than no journal.
 */
import { statTrades } from "@/lib/stat-trades";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Card } from "@/components/ui/card";
import { TrendingUp } from "lucide-react";
import type { TradeWithTags } from "@shared/schema";
import { scorecard, SCORE_MIN_SAMPLE } from "@shared/scorecard";
import { fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { setJumpSection, type JumpSection } from "@/lib/jump";

/**
 * Cumulative R, trade by trade. Drawn at the size it is shown, so nothing is
 * stretched: a plain line, break-even dashed, the start and the end named at
 * the edges, and the trade under the pointer read out.
 */
export function Spark({
  curve,
  up,
  className = "h-16 w-full",
}: {
  curve: number[];
  up: boolean;
  /** The drawn height, as a class. */
  className?: string;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const geom = useMemo(() => {
    const { w, h } = size;
    if (curve.length < 2 || w < 10 || h < 10) return null;
    const lo = Math.min(0, ...curve);
    const hi = Math.max(0, ...curve);
    const span = hi - lo || 1;
    const pad = 4;
    // Room on the right for the end label.
    const right = w - 52;
    const x = (i: number) => (i / (curve.length - 1)) * right;
    const y = (v: number) => pad + (1 - (v - lo) / span) * (h - pad * 2);
    return { pts: curve.map((v, i) => [x(i), y(v)] as const), zero: y(0), right, x, y };
  }, [curve, size]);

  const stroke = up ? "stroke-gain" : "stroke-loss";
  const last = curve[curve.length - 1];
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geom) return;
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - box.left) / geom.right) * (curve.length - 1));
    setAt(i >= 0 && i < curve.length ? i : null);
  };

  return (
    <div ref={host} className={`relative ${className}`} data-testid="score-spark">
      {geom && (
        <svg width={size.w} height={size.h} className="block" onPointerMove={pick} onPointerLeave={() => setAt(null)} aria-label={`Cumulative R over ${curve.length} trades, now ${fmtR(last)}`} role="img">
          <line x1={0} x2={geom.right} y1={geom.zero} y2={geom.zero} className="stroke-border" strokeDasharray="3 4" />
          <polyline points={geom.pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")} fill="none" className={stroke} strokeWidth={1.5} strokeLinejoin="round" />
          <text x={geom.right + 6} y={Math.min(size.h - 2, Math.max(10, geom.pts[geom.pts.length - 1][1] + 4))} className={`font-mono text-[11px] ${up ? "fill-gain" : "fill-loss"}`}>
            {fmtR(last)}
          </text>
          <text x={geom.right + 6} y={Math.min(size.h - 2, Math.max(10, geom.zero + 4))} className="fill-muted-foreground font-mono text-[11px]" opacity={Math.abs(geom.zero - geom.pts[geom.pts.length - 1][1]) < 12 ? 0 : 1}>
            0R
          </text>
          {at != null && (
            <>
              <line x1={geom.pts[at][0]} x2={geom.pts[at][0]} y1={0} y2={size.h} className="stroke-muted-foreground/40" />
              <circle cx={geom.pts[at][0]} cy={geom.pts[at][1]} r={2.5} className={up ? "fill-gain" : "fill-loss"} />
            </>
          )}
        </svg>
      )}
      {at != null && geom && (
        <span className="pointer-events-none absolute top-0 rounded bg-background/90 px-1 font-mono text-[11px] text-muted-foreground" style={{ left: Math.min(Math.max(0, geom.pts[at][0] - 40), geom.right - 80) }}>
          trade {at + 1} · {fmtR(curve[at])}
        </span>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  hint,
  tone,
  testId,
  onClick,
  explains,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "good" | "bad";
  testId?: string;
  onClick?: () => void;
  /** Named in the aria-label, so the click target isn't just a number. */
  explains?: string;
}) {
  const body = (
    <>
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p
        className={`font-mono text-lg font-bold leading-tight ${
          tone === "good" ? "text-gain" : tone === "bad" ? "text-loss" : ""
        }`}
        data-testid={testId}
      >
        {value}
      </p>
      {hint && <p className="truncate text-[11px] text-muted-foreground">{hint}</p>}
    </>
  );

  if (!onClick) return <div className="min-w-0">{body}</div>;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label}: ${value}. Show ${explains ?? "where this comes from"}.`}
      data-testid={testId ? `${testId}-link` : undefined}
      className="group -mx-1.5 -my-1 min-w-0 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-secondary/50"
    >
      {body}
      <span className="mt-0.5 block h-px w-6 bg-transparent transition-colors group-hover:bg-primary/60" />
    </button>
  );
}

const ratio = (v: number) => (isFinite(v) ? v.toFixed(2) : "∞");

export function ScorecardCard({ trades }: { trades: TradeWithTags[] }) {
  const s = useMemo(() => scorecard(statTrades(trades)), [trades]);
  const [, navigate] = useLocation();

  if (s.count === 0) return null;

  const up = s.totalR >= 0;

  // Where each figure's working lives. The three R-based figures come out of
  // the same distribution; the dollar ones come out of the equity curve.
  const jump = (section: JumpSection) => () => {
    setJumpSection(section);
    navigate(section.half === "edge" ? "/analysis" : "/dashboard");
  };
  const toDistribution = jump({ half: "edge", anchor: "distribution" });
  const toEquity = jump({ half: "habits", anchor: "equity" });

  // One precision for both halves of the ratio, chosen by the larger.
  const pfDigits: 0 | 2 = Math.max(s.grossWin, s.grossLoss) >= 100 ? 0 : 2;

  return (
    <Card className="border-card-border bg-card p-4 sm:p-5" data-testid="card-scorecard">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <div className="mb-3 flex items-baseline gap-2">
            <TrendingUp className={`h-4 w-4 ${up ? "text-gain" : "text-loss"}`} />
            <h2 className="text-sm font-semibold tracking-tight">How it's going</h2>
            <span className="ml-auto font-mono text-[12px] text-muted-foreground">
              {s.count} closed
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-2">
            <Figure
              label="Win rate"
              value={`${Math.round(s.winRate * 100)}%`}
              hint={
                s.unmeasured > 0
                  ? `${s.wins} of ${s.measured} · ${s.unmeasured} with no stop left out`
                  : `${s.wins} of ${s.count}`
              }
              testId="score-winrate"
              onClick={toDistribution}
              explains="the distribution behind it"
            />
            <Figure
              label="Avg win : loss"
              value={`${ratio(s.payoff)}×`}
              hint={`break-even at ${ratio(s.winRate > 0 ? (1 - s.winRate) / s.winRate : 0)}×`}
              testId="score-payoff"
              onClick={toDistribution}
              explains="the distribution behind it"
            />
            <Figure
              label="Expectancy"
              value={fmtR(s.expectancyR)}
              hint="per trade, net of fees and funding"
              tone={s.expectancyR >= 0 ? "good" : "bad"}
              testId="score-expectancy"
              onClick={toDistribution}
              explains="the distribution behind it"
            />
            <Figure
              label="Profit factor"
              value={ratio(s.profitFactor)}
              hint={`${fmtAmount(s.grossWin, pfDigits)} won ÷ ${fmtAmount(
                s.grossLoss,
                pfDigits,
              )} lost`}
              tone={s.profitFactor >= 1 ? "good" : "bad"}
              testId="score-profit-factor"
              onClick={toEquity}
              explains="the equity curve"
            />
          </div>

          {/* The one way these net figures can overstate: a trade closed
              without a fee clicked in counts as if it traded free. Said
              here, beside the numbers it flatters, rather than nowhere. */}
          {s.noFee > 0 && (
            <p className="mt-2 text-[11px] leading-snug text-amber-500" data-testid="score-fee-gap">
              {s.noFee} of {s.count} closed trades have no fee logged and count as if they traded
              free. The journal lists them under &ldquo;closed without a fee&rdquo;.
            </p>
          )}
        </div>

        <div className="min-w-0">
          <button
            type="button"
            onClick={toEquity}
            className="group block w-full text-left"
            aria-label={`Cumulative R: ${fmtR(s.totalR)}. Show the equity curve.`}
            data-testid="score-total-r-link"
          >
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground transition-colors group-hover:text-foreground">
                Cumulative R
              </span>
              <span
                className={`font-mono text-sm font-bold ${up ? "text-gain" : "text-loss"}`}
                data-testid="score-total-r"
              >
                {fmtR(s.totalR)}{" "}
                <span className="text-[12px] font-normal text-muted-foreground">
                  {fmtMoney(s.totalPnL)}
                </span>
              </span>
            </div>
            <Spark curve={s.curve} up={up} />
          </button>

          {/* The grade, and — more usefully — which quarter of it is weakest. */}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-xs" data-testid="score-total">
              {s.score != null ? (
                <>
                  <span
                    className={
                      s.score >= 75
                        ? "text-gain"
                        : s.score >= 50
                          ? "text-foreground"
                          : "text-loss"
                    }
                  >
                    {s.score}
                  </span>
                  <span className="text-muted-foreground">/100</span>
                </>
              ) : (
                <span className="text-muted-foreground">
                  score at {SCORE_MIN_SAMPLE} trades
                </span>
              )}
            </span>
            {s.parts.map((p) => (
              <span
                key={p.label}
                className="flex items-center gap-1 text-[11px] text-muted-foreground"
                title={p.hint}
                data-testid={`score-part-${p.label}`}
              >
                {p.label}
                <span className="inline-block h-1 w-8 overflow-hidden rounded-full bg-secondary">
                  <span
                    className={`block h-full ${
                      p.points >= p.max * 0.75
                        ? "bg-gain"
                        : p.points >= p.max * 0.4
                          ? "bg-amber-400"
                          : "bg-primary"
                    }`}
                    style={{ width: `${(p.points / p.max) * 100}%` }}
                  />
                </span>
              </span>
            ))}
          </div>
          <p
            className="mt-1.5 text-[12px] leading-snug text-muted-foreground"
            data-testid="score-verdict"
          >
            {s.verdict}
          </p>
        </div>
      </div>
    </Card>
  );
}
