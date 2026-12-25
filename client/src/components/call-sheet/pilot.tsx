import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fmtMoney } from "@shared/metrics";
import { coachName, fmtCallPrice } from "@shared/call-sheet-view";
import { PILOT_RISK, PILOT_RISK_INFERRED, pilotWhy, wasFilled, type PilotDoc, type PilotPos, type PilotStats, type PilotTierStats } from "@shared/pilot";
import { coachColor } from "@/lib/call-sheet";
import { SideWord, fmtCallTime, rText, tone } from "./record-bits";
import type { SectionProps } from "./traders";
import ProprTest from "./propr-test";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));

interface PilotData {
  enabled: boolean;
  run: { at: string; moved: number; failed: string[] } | null;
  doc: PilotDoc | null;
  stats: PilotStats | null;
  marks: Record<string, number>;
}
const label = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const HOW: Record<string, string> = { target: "target", stop: "stop", coach: "closed", cancelled: "cancelled", expired: "expired", missed: "missed", time: "time" };
const WAY: Record<string, [string, string]> = { confirm: ["conf", "Built from a level: entered on the pullback after the confirmation candle"], limit: ["limit", "Built from a level: a resting order at the box"] };

/** Where a running position stands, in R: what is banked plus what is still on, at the latest price. */
const liveR = (p: PilotPos, mark: number | undefined): number | null => {
  const per = Math.abs(p.entry - p.stop0);
  if (mark == null || !(per > 0) || !(p.risk > 0)) return null;
  const dir = p.side === "long" ? 1 : -1;
  return (p.realised + dir * (mark - p.entry) * p.qty * p.left) / p.risk;
};

function Tier({ name, risk, s }: { name: string; risk: string; s: PilotTierStats }) {
  return (
    <div className="flex items-baseline gap-4 tabular-nums" data-testid={`pilot-tier-${name}`}>
      <span className={`${label} w-24`}>{name} <span className="font-normal normal-case tracking-normal">{risk}</span></span>
      <b className={`w-20 text-right ${tone(s.pnl)}`}>{fmtMoney(s.pnl)}</b>
      <span className={`w-14 text-right ${tone(s.r)}`}>{rText(s.r)}</span>
      <span className="w-16 text-right text-muted-foreground">{s.n ? `${s.wins}/${s.n}` : "–"}</span>
      <span className="text-[11px] text-muted-foreground">{s.open} open · {s.waiting} waiting</span>
    </div>
  );
}

/** The paper account that takes every coach trade: what it holds, what it waits for, what it did. One line each; the trade's page has the rest. */
export default function PilotSection({ sheet, go }: SectionProps) {
  const q = useQuery<PilotData>({ queryKey: ["/api/call-sheet/pilot"], refetchInterval: 60_000 });
  const d = q.data;
  // The row opened: its trade on the chart, as the Terminal draws one.
  const [shown, setShown] = useState<string | null>(null);
  if (!d) return <p className="text-sm text-muted-foreground">{q.isError ? "The pilot could not be read." : "Loading…"}</p>;
  if (!d.doc || !d.stats) return <p className="text-sm text-muted-foreground">{d.enabled ? "The pilot has not run yet." : "The pilot is switched off."}</p>;
  const { doc, stats } = d;
  const ctx = sheet.ctx;
  const row = (p: PilotPos) => {
    const r = p.state === "done" ? (wasFilled(p) ? p.r ?? null : null) : p.state === "open" ? liveR(p, d.marks[p.instrument]) : null;
    const why = pilotWhy(p, ctx.trades.find((x) => x.id === p.id));
    return (
      <div key={p.id} className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => (x === p.id ? null : p.id))} aria-expanded={shown === p.id} className="flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50" data-testid={`pilot-row-${p.id}`}>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(ctx, p.source) }} />
        <span className="w-28 truncate text-muted-foreground">{coachName(ctx, p.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={p.instrument} size={14} />{p.instrument}</b>
        <span className="w-12"><SideWord side={p.side} /></span>
        <span className="w-24 text-right text-muted-foreground">{fmtCallPrice(p.entry, p.instrument)}</span>
        <span className="w-10 text-center text-[11px] text-muted-foreground" title={p.strategy ? WAY[p.strategy][1] : p.tier === 2 ? "Something in this setup was inferred: half risk" : "The coach's own numbers"}>{p.strategy ? WAY[p.strategy][0] : p.tier === 2 ? "½" : ""}</span>
        <b className={`w-16 text-right ${tone(r)}`}>{r != null ? rText(r) : "–"}</b>
        <span className="w-20 text-right text-[11px] text-muted-foreground">{p.state === "done" ? HOW[p.how ?? ""] ?? "" : p.chased ? "market" : ""}</span>
        <span className="ml-auto text-[11px] text-muted-foreground">{fmtCallTime(p.closedAt ?? p.filledAt ?? p.seenAt)}</span>
      </button>
      {why && <p className="pb-1.5 pl-[1.125rem] pr-1 text-[11px] leading-snug text-muted-foreground" data-testid={`pilot-why-${p.id}`}>{why}</p>}
      {shown === p.id && (
        <div className="space-y-1.5 pb-2" data-testid={`pilot-chart-${p.id}`}>
          <Suspense fallback={<div style={{ height: 420 }} className="rounded-md border border-dashed border-border" />}>
            <TradeTerminalChart
              symbol={p.instrument}
              levels={[]}
              height={420}
              from={p.filledAt ?? p.seenAt}
              position={{ from: p.filledAt ?? p.seenAt, to: p.closedAt ?? null, entry: p.entry, stop: p.state === "done" ? p.stop0 : p.stop, target: p.target }}
              fallback={<p className="px-1 text-xs text-muted-foreground">No chart for this market.</p>}
              testId="pilot-chart"
            />
          </Suspense>
          <p className="px-1 text-right">
            <button type="button" onClick={() => (p.strategy ? go("symbols", p.instrument) : go("traders", `trade:${p.id}`))} className="text-xs text-sky-400 underline-offset-2 hover:underline" data-testid="pilot-open">
              {p.strategy ? "The level's market →" : "The coach's trade →"}
            </button>
          </p>
        </div>
      )}
      </div>
    );
  };
  const open = doc.positions.filter((p) => p.state === "open");
  const waiting = doc.positions.filter((p) => p.state === "waiting");
  const done = doc.positions.filter((p) => p.state === "done");
  const group = (name: string, list: PilotPos[]) =>
    list.length > 0 && (
      <section className="space-y-1">
        <h3 className={label}>{name} <span className="font-normal">{list.length}</span></h3>
        <div>{list.map(row)}</div>
      </section>
    );
  return (
    <div className="space-y-5" data-testid="pilot">
      <div className="space-y-2">
        <div className="flex items-baseline gap-3 tabular-nums">
          <b className="text-2xl" data-testid="pilot-equity">{fmtMoney(stats.equity)}</b>
          <span className={`text-sm ${tone(stats.equity - stats.start)}`}>{fmtMoney(stats.equity - stats.start)}</span>
          <span className="text-[11px] text-muted-foreground">paper · since {fmtCallTime(doc.from)}{d.run?.failed.length ? ` · no prices: ${d.run.failed.join(", ")}` : ""}</span>
        </div>
        <Tier name="Clear" risk={fmtMoney(PILOT_RISK)} s={stats.tiers[1]} />
        <Tier name="Inferred" risk={fmtMoney(PILOT_RISK_INFERRED)} s={stats.tiers[2]} />
        {stats.levels && <Tier name="Confirm" risk={fmtMoney(PILOT_RISK_INFERRED)} s={stats.levels.confirm} />}
        {stats.levels && <Tier name="Limit" risk={fmtMoney(PILOT_RISK_INFERRED)} s={stats.levels.limit} />}
      </div>
      {group("Open", open)}
      {group("Waiting", waiting)}
      {group("Done", done)}
      <ProprTest />
      {!doc.positions.length && <p className="text-sm text-muted-foreground">Nothing taken yet: it takes each trade a coach posts from here on.</p>}
    </div>
  );
}
