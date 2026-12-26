/**
 * The idea against what was done to it.
 *
 * A trade sent from the terminal carries its whole life: the plan as drawn,
 * every stop and target moved with the R it was moved at, every take and
 * add, the minute the tape reached the original stop or target, the exit.
 * This card lays that out and answers the one question all of it exists
 * for — would leaving the plan alone have paid more? — with the model's
 * read on the decisions under it once the trade is over.
 */
import { fmtR as sharedR } from "@shared/metrics";
import { parseReplay } from "@shared/placement";
import { practicePlan } from "@/lib/practice";
import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { GitCompareArrows, Loader2, Sparkles } from "lucide-react";
import type { TradeWithTags } from "@shared/schema";
import { computeMetrics, fmtMoney } from "@shared/metrics";
import { ideaOf, managementTimeline, parseTerminalRef, planVerdictOf, rAt } from "@shared/terminal";
import { useReviewTrade } from "@/lib/terminal";
import { useLayout } from "@/lib/layout";
import { useToast } from "@/hooks/use-toast";
import { num } from "@/components/trade-shared";

// The shared one, with this card's own word for "not known": it never prints a NaN.
const fmtR = (v: number | null | undefined, blank = "—") => (v == null || !Number.isFinite(v) ? blank : sharedR(v));
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function ManagementCard({ trade }: { trade: TradeWithTags }) {
  const ref = useMemo(() => parseTerminalRef(trade.terminal), [trade.terminal]);
  const review = useReviewTrade();
  const { toast } = useToast();
  const focus = useLayout().version === "v5";
  if (trade.status === "pending" || trade.status === "cancelled") return null;
  if (!ref) {
    // The existing journal verdict wins. A fallback simulation is only meaningful for a real, resolved plan.
    if (!focus || trade.status !== "closed" || trade.paper || trade.pairId || trade.scalp || trade.contract?.trim()) return null;
    const saved = parseReplay(trade.replay);
    const setup = practicePlan(trade);
    if (!saved || saved.how === "open" || !setup || Math.abs(setup.target-setup.entry)/setup.risk >= 30) return null;
    const metrics = computeMetrics(trade);
    if (metrics.actualR == null || metrics.managementDeltaR != null) return null;
    // The replay pays no costs, so what was made is taken before them too.
    const made = metrics.riskDollars > 0 && metrics.grossPnL != null ? metrics.grossPnL/metrics.riskDollars : metrics.actualR;
    const delta = made-saved.held;
    return <section className="flex flex-wrap items-baseline gap-2 rounded-lg border border-border bg-card px-4 py-3 text-xs" aria-label="Execution review">
      <strong>Execution review</strong>
      <span className="text-muted-foreground">Candle replay · {saved.how === "target" ? "TP" : "SL"} first · {fmtR(saved.held)}</span>
      <span className="ml-auto font-medium tabular-nums">Actual vs replay, before costs {fmtR(delta)}</span>
    </section>;
  }

  const idea = ideaOf(trade, ref);
  const plan = planVerdictOf(trade, ref);
  const m = computeMetrics(trade);
  const rows = managementTimeline(trade, ref);
  const closed = trade.status === "closed";
  // Net of costs where the metrics have it; gross from the idea otherwise.
  const planR = m.potentialR ?? plan.planR;
  const actualR = closed ? m.actualR : null;
  const delta = actualR != null && planR != null ? actualR - planR : null;
  /*
   * The same three in money. The plan is the idea as drawn — its size, its
   * stop — so its dollars are its R times what 1R was on it; what was made is
   * what hit the account, adds and takes included. The difference is what
   * managing this trade made or cost.
   */
  const oneR = m.riskDollars > 0 ? m.riskDollars : null;
  const planDollars = m.potentialPnL ?? (planR != null && oneR != null ? planR * oneR : null);
  const actualDollars = closed ? m.actualPnL : null;
  const deltaDollars = actualDollars != null && planDollars != null ? actualDollars - planDollars : null;
  const w = ref.planWatch;
  const touched = (ref.moves?.length ?? 0) > 0 || (trade.fills ?? []).some((f) => (f.note ?? "").startsWith("terminal"));
  const exitR = closed && trade.exitPrice != null ? rAt(trade.exitPrice, trade.entryPrice, idea.stop, trade.direction) : null;

  const planLine = plan.verdict
    ? `Left alone, the original ${plan.verdict === "stop_first" ? "stop" : "target"} would have been hit first${plan.at ? ` (${when(plan.at)})` : ""}.`
    : w?.first === "ambiguous"
      ? "The tape reached both original levels inside one minute — which came first is not knowable from candles."
      : w
        ? `Neither original level reached yet (watched to ${when(new Date(w.coveredTo).toISOString())}).`
        : "The original levels have not been watched yet.";

  return (
    <Card className="border-card-border bg-card p-3 sm:p-4" data-testid="card-management">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <GitCompareArrows className="h-4 w-4 text-sky-400" />
        <h3 className="text-sm font-semibold">Execution review</h3>
        {ref.review && (
          <span
            className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${
              ref.review.verdict === "helped" ? "bg-gain/15 text-gain" : ref.review.verdict === "hurt" ? "bg-loss/15 text-loss" : "bg-secondary text-muted-foreground"
            }`}
            data-testid="badge-management-verdict"
          >
            management {ref.review.verdict}
          </span>
        )}
        {!touched && <span className="text-[11px] text-muted-foreground">No recorded changes</span>}
      </div>

      {/* The three numbers. */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <Stat label="Original plan" value={fmtR(planR, plan.verdict ? "—" : "?")} money={planDollars} tone={planR == null ? "" : planR >= 0 ? "text-gain" : "text-loss"} testId="stat-plan-r" />
        <Stat label={closed ? "Actual" : "Open now"} value={closed ? fmtR(actualR) : "running"} money={actualDollars} tone={actualR == null ? "" : actualR >= 0 ? "text-gain" : "text-loss"} testId="stat-actual-r" />
        <Stat label="Difference" value={fmtR(delta)} money={deltaDollars} tone={delta == null ? "" : Math.abs(delta) < 0.1 ? "text-muted-foreground" : delta > 0 ? "text-gain" : "text-loss"} testId="stat-delta-r" />
      </div>
      <p className="mt-2 text-[12px] leading-snug text-muted-foreground" data-testid="text-plan-line">
        {planLine}
        {exitR != null && closed && ` You left at ${fmtR(exitR)} on the original risk.`}
      </p>

      {/* The timeline. */}
      <details open={!focus} className="mt-3 text-xs">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Execution history · {rows.length}</summary>
      <ol className="mt-3 space-y-1 border-l border-border/60 pl-3 text-[12px]" data-testid="list-management-timeline">
        {rows.map((r, i) => (
          <li key={i} className="relative">
            <span className={`absolute -left-[15px] top-1.5 h-1.5 w-1.5 rounded-full ${dot(r.kind)}`} />
            <span className="mr-2 font-mono text-[11px] text-muted-foreground">{when(r.at)}</span>
            <span className={r.kind === "plan-hit" ? "text-amber-400" : r.kind === "exit" ? "font-medium" : ""}>{r.text}</span>
          </li>
        ))}
      </ol>
      </details>

      {/* The read. */}
      {ref.review ? (
        <div className="mt-3 rounded-md border border-border/60 bg-background/40 p-2.5" data-testid="text-management-review">
          <p className="text-[12px] leading-snug">{ref.review.summary}</p>
          {ref.review.lesson && <p className="mt-1 text-[12px] leading-snug text-sky-300">Next time: {ref.review.lesson}</p>}
          <p className="mt-1 text-[11px] text-muted-foreground">
            read {when(ref.review.at)} · plan {ref.review.basis.planVerdict ?? "unknown"} · {num(idea.qty)} at {num(idea.entry)}
          </p>
        </div>
      ) : closed ? (
        <p className="mt-3 text-[11px] text-muted-foreground" data-testid="text-management-unreviewed">
          {plan.verdict ? "The read on this management is on its way." : "Waiting for the tape to reach one of the original levels before the management is read."}
        </p>
      ) : null}
      {closed && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2 h-7 px-2 text-[12px] text-muted-foreground"
          disabled={review.isPending}
          onClick={() =>
            review
              .mutateAsync(trade.id)
              .then(() => toast({ title: "Reviewed", description: "The management read is on the trade." }))
              .catch((err: any) => toast({ title: "Not reviewed", description: String(err?.message ?? err).replace(/^\d+:\s*/, "").slice(0, 200), variant: "destructive" }))
          }
          data-testid="button-management-review"
        >
          {review.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Sparkles className="mr-1 h-3 w-3" />}
          {ref.review ? "Read it again" : "Read it now"}
        </Button>
      )}
    </Card>
  );
}

function Stat({ label, value, money, tone, testId }: { label: string; value: string; money?: number | null; tone: string; testId: string }) {
  return (
    <div className="rounded-md bg-background/40 px-2 py-1.5">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-semibold ${tone}`} data-testid={testId}>
        {value}
      </div>
      {/* The same figure in money, under it: what it was in the account's own currency. */}
      <div className={`font-mono text-[12px] ${money == null ? "text-muted-foreground/60" : tone || "text-muted-foreground"}`} data-testid={`${testId}-dollars`}>
        {money == null ? "—" : fmtMoney(money)}
      </div>
    </div>
  );
}

function dot(kind: string): string {
  switch (kind) {
    case "stop":
      return "bg-loss";
    case "target":
      return "bg-gain";
    case "reduce":
    case "add":
      return "bg-sky-400";
    case "plan-hit":
      return "bg-amber-400";
    case "exit":
      return "bg-foreground";
    default:
      return "bg-muted-foreground";
  }
}
