import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Why } from "@/components/why";
import { fmtR } from "@shared/metrics";
import { ANSWER_MIN_HABIT, ANSWER_MIN_R, ANSWER_MIN_TRADES, statsAnswer, type Factor } from "@shared/stats-answer";
import type { MistakeTag, TradeWithTags } from "@shared/schema";

/**
 * The answer, above both halves of the stats: one sentence, four numbers,
 * and what is making the result against what is taking from it. Everything
 * under it on the page is the evidence.
 *
 * In R whatever the unit switch says: R is the one figure that compares
 * across trades of different size, and the one safe to show with amounts
 * hidden. The cards below still answer in the unit chosen.
 */
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" });
const tone = (r: number) => (r > 0 ? "text-gain" : r < 0 ? "text-loss" : "text-muted-foreground");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Tile({ label, value, sub, cls = "" }: { label: string; value: string; sub: string; cls?: string }) {
  return (
    <div className="rounded-md bg-secondary/40 px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`font-mono text-xl font-semibold leading-tight ${cls}`}>{value}</p>
      <p className="text-[11px] leading-snug text-muted-foreground">{sub}</p>
    </div>
  );
}

function Side({ title, rows, good, none, testId }: { title: string; rows: Factor[]; good: boolean; none: string; testId: string }) {
  return (
    <div data-testid={testId}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {rows.length === 0 && <p className="mt-1.5 text-[12px] leading-snug text-muted-foreground">{none}</p>}
      <ul className="mt-2 space-y-2.5">
        {rows.map((f) => (
          <li key={f.id} data-testid={`answer-row-${f.id}`}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">{cap(f.label)}</span>
              <span className={`shrink-0 font-mono font-semibold ${good ? "text-gain" : "text-loss"}`}>{fmtR(f.totalR, 1)}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-secondary" aria-hidden>
              <div className={`h-1.5 rounded-full ${good ? "bg-gain" : "bg-loss"}`} style={{ width: `${Math.max(4, f.share * 100)}%` }} />
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {f.trades} {f.trades === 1 ? "trade" : "trades"}
              {f.winRate != null ? ` · ${Math.round(f.winRate * 100)}% won` : " · against the untouched plan"}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One line of the answer: the word, what it is, and its R over how many trades. */
function AnswerLine({ word, f }: { word: "edge" | "leak"; f: { label: string; totalR: number; trades: number } | undefined }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm" data-testid={`answer-${word}`}>
      <span className="w-9 shrink-0 text-muted-foreground">{word}</span>
      {f ? (
        <>
          <span className="font-medium">{f.label}</span>
          <span className={`font-mono ${tone(f.totalR)}`}>{fmtR(f.totalR, 1)}</span>
          <span className="text-muted-foreground">({f.trades})</span>
        </>
      ) : (
        <span className="text-muted-foreground">none big enough yet</span>
      )}
    </p>
  );
}

export function StatsAnswerCard({ trades, tags }: { trades: TradeWithTags[]; tags: MistakeTag[] }) {
  const a = useMemo(() => statsAnswer(trades, tags), [trades, tags]);
  return (
    <Card className="space-y-4 border-card-border bg-card p-4 sm:p-5" data-testid="card-stats-answer" data-tour="stats-answer">
      <div>
        {a.measured > 0 ? (
          <div className="space-y-1" data-testid="text-stats-answer">
            <p className={`font-mono text-xl font-semibold tracking-tight ${tone(a.totalR)}`}>
              {fmtR(a.totalR, 1)}{" "}
              <span className="text-sm font-normal text-muted-foreground">
                over {a.measured} {a.measured === 1 ? "trade" : "trades"}
                {a.trades > a.measured ? `, ${a.trades - a.measured} without a stop` : ""}
              </span>
            </p>
            <AnswerLine word="edge" f={a.working[0]} />
            <AnswerLine word="leak" f={a.costing[0]} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="text-stats-answer">
            {a.sentence}
          </p>
        )}
        <Why label="how the answer is picked" testId="why-toggle-answer">
          Every figure here is in R, whatever unit the cards below are set to. A setup, an entry type, an hour of entry or a symbol is named only with {ANSWER_MIN_TRADES} measured trades behind it; a habit (a mistake tag, tilt, a way of
          managing) with {ANSWER_MIN_HABIT}. Either way it must add up to at least {ANSWER_MIN_R}R, up or down, and must not be the whole record under another name. Groups overlap, so the rows do not sum to the total: a trade can be a limit
          entry, on BTC, at 14:00, all at once.
        </Why>
      </div>

      {a.measured > 0 && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-3" data-testid="stats-answer-tiles">
          <Tile label="Win rate" value={a.winRate == null ? "—" : `${Math.round(a.winRate * 100)}%`} sub={a.winRate == null ? "" : `${Math.round(a.winRate * a.measured)} of ${a.measured}`} />
          <Tile
            label="Avg win / loss"
            value={`${a.avgWinR == null ? "—" : a.avgWinR.toFixed(1)} / ${a.avgLossR == null ? "—" : Math.abs(a.avgLossR).toFixed(1)}`}
            sub={a.avgWinR != null && a.avgLossR != null && a.avgLossR < 0 ? `in R · a win is ${(a.avgWinR / Math.abs(a.avgLossR)).toFixed(1)} losses` : "in R"}
          />
          <Tile
            label="Worst drawdown"
            value={a.drawdown ? fmtR(-a.drawdown.r, 1) : "none"}
            cls={a.drawdown ? "text-loss" : ""}
            sub={a.drawdown ? `over ${a.drawdown.days} ${a.drawdown.days === 1 ? "day" : "days"} to ${day(a.drawdown.troughDay)}${a.drawdown.recovered ? ", since recovered" : ", not yet recovered"}` : "the curve never fell from a high"}
          />
        </div>
      )}

      {a.measured > 0 && (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Side title="Edge" rows={a.working} good none="none big enough yet" testId="stats-answer-working" />
          <Side title="Leak" rows={a.costing} good={false} none="none big enough yet" testId="stats-answer-costing" />
        </div>
      )}
    </Card>
  );
}
