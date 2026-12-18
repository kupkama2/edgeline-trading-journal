import { SymbolIcon } from "@/components/symbol-icon";
/**
 * A pair trade on one line, and the pair's legs: the long side, "pair", the short side, and the pair's one figure.
 * The figures are summed in shared/pair-pnl.ts; what the bigger leg holds beyond the pair is its own line, drawn by
 * the list it sits in.
 */
import { useMemo } from "react";
import { Link } from "wouter";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useAllTrades, useMarks } from "@/lib/data";
import type { TradeWithTags } from "@shared/schema";
import { computeMetrics, fmtMoney, fmtR } from "@shared/metrics";
import { standingOf, type Mark } from "@shared/marks";
import { foldPairs, pairLead, pairNames, pairResult, type PairResult } from "@shared/pair-pnl";

const tone = (v: number | null | undefined) => (v == null || v === 0 ? "text-muted-foreground" : v > 0 ? "text-gain" : "text-loss");

/** A leg's P&L as it stands: realised once closed, unrealised at the live price while open. */
export function legPnl(t: TradeWithTags, mark: Mark | null | undefined): number | null {
  if (t.status === "closed") return computeMetrics(t).actualPnL;
  if (t.status === "open" && mark) return standingOf(t, mark.price).pnl;
  return null;
}
/** What the leg risked, when it is known. */
export function legRisk(t: TradeWithTags): number | null {
  const r = computeMetrics(t).riskDollars;
  return r > 0 ? r : null;
}

/** The line's own content, in whatever row the list draws: marker, the long side, "pair", the short side, R and money. */
export function PairLine({ legs, r, pnl, rDigits = 2 }: { legs: { symbol: string; direction: string }[]; r: number | null; pnl: number | null; rDigits?: number }) {
  const n = pairNames(legs);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2" title={legs.map((l) => `${l.symbol} ${l.direction}`).join(" · ")}>
      <span className="h-3.5 w-1.5 shrink-0 rounded-sm bg-purple-500" />
      <span className="min-w-0 truncate font-mono text-sm font-semibold">{n.longs}</span>
      <span className="shrink-0 text-[12px] text-purple-400">pair</span>
      <span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold">{n.shorts}</span>
      {r != null && <span className={`w-16 shrink-0 text-right font-mono text-sm font-bold tabular-nums ${tone(r)}`}>{fmtR(r, rDigits)}</span>}
      <span className={`w-20 shrink-0 text-right font-mono text-xs tabular-nums ${tone(pnl)}`}>{pnl == null ? "—" : fmtMoney(pnl)}</span>
    </span>
  );
}

/** The pair's legs, one line each with its P&L; a line opens its trade. */
export function PairLegs({ legs, pnlOf }: { legs: TradeWithTags[]; pnlOf: (t: TradeWithTags) => number | null }) {
  return (
    <div className="space-y-0.5" data-testid="pair-legs">
      {legs.map((l) => {
        const p = pnlOf(l);
        return (
          <Link key={l.id} href={`/trade/${l.id}`} className="flex items-center gap-2 rounded px-2 py-1 font-mono text-sm transition-colors hover:bg-secondary/50" data-testid={`pair-leg-${l.id}`}>
            {l.direction === "long" ? <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" aria-label="long" /> : <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" aria-label="short" />}
            <span className="min-w-0 flex-1 truncate font-semibold"><SymbolIcon symbol={l.symbol} size={14} />{l.symbol}</span>
            <span className={`text-xs tabular-nums ${tone(p)}`}>{p == null ? "—" : fmtMoney(p)}</span>
          </Link>
        );
      })}
    </div>
  );
}

/** On a leg's own page: the pair it is part of, with every leg. */
export function PairSection({ trade }: { trade: TradeWithTags }) {
  const pairId = trade.pairId;
  const { data: all } = useAllTrades();
  const legs = useMemo(() => (pairId ? (all ?? []).filter((t) => t.pairId === pairId && !t.paper) : []), [all, pairId]);
  const { data: marks } = useMarks(legs.some((t) => t.status === "open" && !t.contract?.trim()));
  if (legs.length < 2) return null;
  const pnlOf = (t: TradeWithTags) => legPnl(t, marks?.[t.id]);
  const res = pairResult(legs, pnlOf, legRisk);
  return (
    <Card className="space-y-1.5 border-card-border bg-card p-4" data-testid="pair-section">
      <div className="flex items-center gap-2 px-2">
        <PairLine legs={legs} r={res.r} pnl={res.pnl} />
      </div>
      <PairLegs legs={legs} pnlOf={pnlOf} />
    </Card>
  );
}

/** A journal list's line: a trade (with the share of its P&L that is its own, 1 unless it is a pair's surplus), or a pair. */
export type JournalLine =
  | { kind: "trade"; id: number; t: TradeWithTags; share: number }
  | { kind: "pair"; id: number; lead: TradeWithTags; legs: TradeWithTags[]; res: PairResult };

/** A journal list with each pair's legs as one line, opened on its lead leg, and the bigger leg's surplus as its own line. */
export function journalLines(rows: TradeWithTags[], marks: Record<number, Mark> | null | undefined): JournalLine[] {
  return foldPairs(rows).flatMap((f): JournalLine[] => {
    if (f.kind === "trade") return [{ kind: "trade", id: f.t.id, t: f.t, share: 1 }];
    const res = pairResult(f.legs, (t) => legPnl(t, marks?.[t.id]), legRisk);
    const lead = pairLead(f.legs, res.own?.id);
    const out: JournalLine[] = [{ kind: "pair", id: lead.id, lead, legs: f.legs, res }];
    const own = res.own && f.legs.find((t) => t.id === res.own!.id);
    if (own && res.own) out.push({ kind: "trade", id: own.id, t: own, share: res.own.share });
    return out;
  });
}

/** A pair as a journal row: one line, a click selects it like any row. */
export function PairRow({ line, expanded = false, onSelect }: { line: Extract<JournalLine, { kind: "pair" }>; expanded?: boolean; onSelect: () => void }) {
  return (
    <div
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`flex cursor-pointer items-center rounded-md px-3 py-2 transition-colors hover:bg-secondary/40 ${expanded ? "bg-secondary/40" : ""}`}
      data-testid={`row-v2-pair-${line.id}`}
      data-expanded={expanded ? "true" : undefined}
      aria-expanded={expanded}
    >
      <PairLine legs={line.legs} r={line.res.r} pnl={line.res.pnl} />
    </div>
  );
}
