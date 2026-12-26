import { useLayout } from "@/lib/layout";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fmtFees, fmtMoney } from "@shared/metrics";
import { EquityCurve } from "@/components/equity-curve";
import { coachName, lastPrice } from "@shared/call-sheet-view";
import { LEVEL_CONFIDENCE, callConfidence, inView, netOf, openNet, pilotReasons, tally, wasFilled, wayOf, type PilotBook, type PilotDoc, type PilotPos, type PilotTally, type PilotView, type PilotWay } from "@shared/pilot";
import { coachColor, saveCallDoc } from "@/lib/call-sheet";
import { ConfMark, SideWord, fmtCallTime, rText, tone } from "./record-bits";
import { TradeUnfold, type SectionProps } from "./traders";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));

interface PilotData {
  enabled: boolean;
  run: { at: string; moved: number; failed: string[] } | null;
  doc: PilotDoc | null;
  marks: Record<string, number>;
}
const label = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const HOW: Record<string, string> = { target: "target", stop: "stop", coach: "closed", cancelled: "cancelled", expired: "expired", missed: "missed", time: "time" };

const WAYS: [PilotWay, string, string][] = [
  ["clear", "Clear", "The coach gave the entry, the stop and the target"],
  ["inferred", "Inferred", "Part of the setup was worked out: half risk"],
  ["confirm", "Confirm", "Built from a level: entered after the confirmation candle, half risk"],
  ["limit", "Limit", "Built from a level: a resting order at the box, half risk"],
];
const BOOKS: [PilotBook | null, string][] = [
  [null, "All"],
  ["crypto", "Crypto"],
  ["tradfi", "Tradfi"],
];

const liveR = (p: PilotPos, mark: number | undefined): number | null => {
  const net = openNet(p, mark);
  return net == null || !(p.risk > 0) ? null : net / p.risk;
};

function Way({ name, title, s }: { name: string; title: string; s: PilotTally }) {
  return (
    <div className="flex items-baseline gap-4 text-sm tabular-nums" data-testid={`pilot-way-${name}`}>
      <span className={`${label} w-20`} title={title}>{name}</span>
      <b className={`w-20 text-right ${tone(s.pnl)}`}>{fmtMoney(s.pnl)}</b>
      <span className={`w-16 text-right ${tone(s.r)}`}>{rText(s.r)}</span>
      <span className="w-12 text-right text-muted-foreground">{s.n ? `${s.wins}/${s.n}` : "–"}</span>
    </div>
  );
}
function Figure({ what, title, children, cls = "" }: { what: string; title: string; children: React.ReactNode; cls?: string }) {
  return (
    <span className="flex flex-col" title={title}>
      <span className="text-[11px] text-muted-foreground">{what}</span>
      <b className={`text-sm tabular-nums ${cls}`}>{children}</b>
    </span>
  );
}

/** Why a trade is on: a line for each thing known, the coach's page a click away. */
function Reasons({ p, sheet }: { p: PilotPos; sheet: SectionProps["sheet"] }) {
  const ctx = sheet.ctx;
  const lines = pilotReasons(p, ctx.trades.find((x) => x.id === p.id), ctx.calls);
  const paid = (p.fees ?? 0) + (p.slip ?? 0) + (p.funding ?? 0);
  return (
    <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 px-1 text-xs leading-relaxed max-sm:grid-cols-[5.5rem_1fr]" data-testid={`pilot-why-${p.id}`}>
      {lines.map((l, i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{l.what}</dt>
          <dd>
            {l.text}
            {l.link && <a href={l.link} target="_blank" rel="noopener noreferrer" className="ml-1.5 whitespace-nowrap text-sky-400 underline-offset-2 hover:underline">Open ↗</a>}
          </dd>
        </div>
      ))}
      {wasFilled(p) && (
        <div className="contents">
          <dt className="text-muted-foreground">Costs</dt>
          <dd className="tabular-nums" title={`Fees ${fmtFees(p.fees ?? 0)}, slippage ${fmtFees(p.slip ?? 0)}, funding ${fmtMoney(-(p.funding ?? 0))}`}>{fmtMoney(-paid)}{p.state === "done" && <> of {fmtMoney(p.realised)} → <b className={tone(netOf(p))}>{fmtMoney(netOf(p))}</b></>}</dd>
        </div>
      )}
    </dl>
  );
}

/** The paper account that takes every coach trade: what it made by market and coach, what it holds, waits for and did. One line each; a click says why. */
export default function PilotSection({ sheet, go }: SectionProps) {
  const q = useQuery<PilotData>({ queryKey: ["/api/call-sheet/pilot"], refetchInterval: 60_000 });
  const d = q.data;
  // The row opened: its trade on the chart, as the Terminal draws one.
  const focus = useLayout().version === "v5";
  const [shown, setShown] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState(false);
  const view = ((sheet.data?.meta as { pilotView?: PilotView } | undefined)?.pilotView ?? {}) as PilotView;
  const doc = d?.doc;
  const marks = d?.marks;
  const figures = useMemo(() => {
    if (!doc) return null;
    const seen = doc.positions.filter((p) => inView(p, view));
    const off = view.off ?? [];
    const inBook = doc.positions.filter((p) => inView(p, { book: view.book }));
    return {
      seen,
      total: tally(seen, marks),
      books: BOOKS.map(([id, name]) => ({ id, name, s: tally(doc.positions.filter((p) => inView(p, { book: id, off })), marks) })),
      ways: WAYS.map(([id, name, title]) => ({ name, title, s: tally(seen.filter((p) => wayOf(p) === id), marks) })),
      coaches: Array.from(new Set(inBook.map((p) => p.source)))
        .map((id) => ({ id, s: tally(inBook.filter((p) => p.source === id), marks) }))
        .sort((a, b) => b.s.r - a.s.r || a.id.localeCompare(b.id)),
    };
  }, [doc, marks, view.book, view.off]);
  if (!d) return <p className="text-sm text-muted-foreground">{q.isError ? "The pilot could not be read." : "Loading…"}</p>;
  if (!doc || !figures) return <p className="text-sm text-muted-foreground">{d.enabled ? "The pilot has not run yet." : "The pilot is switched off."}</p>;
  const ctx = sheet.ctx;
  const { seen, total } = figures;
  const off = view.off ?? [];
  const look = (next: PilotView) => {
    setSaveErr(false);
    saveCallDoc("meta", "pilotView", { book: next.book ?? null, off: next.off ?? [] }).catch(() => setSaveErr(true));
  };
  const row = (p: PilotPos) => {
    const waiting = focus && p.state === "waiting";
    const mark = waiting ? lastPrice(ctx.candles, p.instrument) ?? d.marks[p.instrument] : d.marks[p.instrument];
    const r = p.state === "done" ? (wasFilled(p) ? p.r ?? null : null) : p.state === "open" ? liveR(p, d.marks[p.instrument]) : null;
    const way = WAYS.find(([id]) => id === wayOf(p))!;
    const call = ctx.trades.find((x) => x.id === p.id);
    return (
      <div key={p.id} className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => (x === p.id ? null : p.id))} aria-expanded={shown === p.id} className={`flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50 ${focus && p.state !== "done" ? "max-sm:flex-wrap" : ""}`} data-testid={`pilot-row-${p.id}`}>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(ctx, p.source) }} />
        <span className="w-28 truncate text-muted-foreground">{coachName(ctx, p.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={p.instrument} size={14} />{p.instrument}</b>
        <span className="w-12"><SideWord side={p.side} /></span>
        <span className="w-16 text-[11px] text-muted-foreground max-sm:hidden" title={way[2]}>{way[1]}</span>
        <ConfMark c={p.strategy ? LEVEL_CONFIDENCE : (call && callConfidence(call))} className="w-14 max-sm:hidden" />
        {focus && p.state !== "done" && <span className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full">
          <TradeRange entry={p.state === "open" ? p.entry : null} order={p.state === "open" ? null : p.want ?? p.entry} stop={p.stop} target={p.target} mark={mark} short={p.side === "short"} />
        </span>}
        <b className={`w-16 text-right ${tone(r)}`}>{waiting ? <EntryGap entry={p.want ?? p.entry} mark={mark} /> : r != null ? rText(r) : "–"}</b>
        <span className="w-20 text-right text-[11px] text-muted-foreground max-sm:hidden">{p.state === "done" ? HOW[p.how ?? ""] ?? "" : ""}</span>
        <span className="ml-auto text-[11px] text-muted-foreground max-sm:hidden">{fmtCallTime(p.closedAt ?? p.filledAt ?? p.seenAt)}</span>
      </button>
      {shown === p.id && (
        <div className="space-y-2 pb-3" data-testid={`pilot-chart-${p.id}`}>
          {call && !p.strategy ? (
            <TradeUnfold ctx={ctx} t={call} go={go} />
          ) : (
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
          )}
          <Reasons p={p} sheet={sheet} />
          {(p.strategy || !call) && (
            <p className="px-1 text-right">
              <button type="button" onClick={() => (p.strategy ? go("symbols", p.instrument) : go("traders", `trade:${p.id}`))} className="text-xs text-sky-400 underline-offset-2 hover:underline" data-testid="pilot-open">
                {p.strategy ? "The level's market →" : "The coach's trade →"}
              </button>
            </p>
          )}
        </div>
      )}
      </div>
    );
  };
  const open = seen.filter((p) => p.state === "open");
  const waiting = seen.filter((p) => p.state === "waiting");
  const done = seen.filter((p) => p.state === "done" && wasFilled(p));
  const never = seen.filter((p) => p.state === "done" && !wasFilled(p));
  const group = (name: string, list: PilotPos[]) =>
    list.length > 0 && (
      <section className="space-y-1">
        <h3 className={label}>{name} <span className="font-normal">{list.length}</span></h3>
        <div>{list.map(row)}</div>
      </section>
    );
  return (
    <div className="space-y-5" data-testid="pilot">
      <div className="space-y-4 rounded-xl border border-card-border bg-card p-3 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Paper performance</h3>
          <p className="text-xs text-muted-foreground">Since {fmtCallTime(doc.from)}{d.run?.failed.length ? ` · no prices: ${d.run.failed.join(", ")}` : ""}</p>
        </div>
        <div className="grid grid-cols-3 gap-1.5 sm:gap-2" role="group" aria-label="Market">
          {figures.books.map(({ id, name, s }) => (
            <button key={name} type="button" aria-pressed={(view.book ?? null) === id} onClick={() => look({ ...view, book: id })} className={`flex min-w-0 flex-col rounded-lg border px-2 py-2 sm:px-3 text-left tabular-nums ${(view.book ?? null) === id ? "border-primary bg-secondary/60" : "border-border hover:bg-secondary/40"}`} data-testid={`pilot-book-${id ?? "all"}`}>
              <span className={label}>{name}</span>
              <b className={`break-words text-sm sm:text-xl ${tone(s.pnl)}`}>{fmtMoney(s.pnl)}</b>
              <span className="text-[11px] text-muted-foreground"><span className={tone(s.r)}>{rText(s.r)}</span> · {s.wins}/{s.n}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5 empty:hidden" role="group" aria-label="Coaches counted">
          {figures.coaches.map(({ id, s }) => {
            const on = !off.includes(id);
            return (
              <button key={id} type="button" aria-pressed={on} onClick={() => look({ ...view, off: on ? [...off, id] : off.filter((x) => x !== id) })} title={on ? "Leave out of the figures" : "Count again"} className={`inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs tabular-nums hover:bg-secondary ${on ? "" : "opacity-40"}`} data-testid={`pilot-coach-${id}`}>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: coachColor(ctx, id) }} aria-hidden />
                <span className={on ? "" : "line-through"}>{coachName(ctx, id)}</span>
                {s.n > 0 && <b className={tone(s.r)}>{rText(s.r)}</b>}
              </button>
            );
          })}
        </div>
        {saveErr && <p className="text-xs text-loss">Couldn't save that. Try again.</p>}
        <div className="flex flex-wrap justify-between gap-x-6 gap-y-3 border-t border-border pt-3">
          <Figure what="Open" title={`${total.open} open trades at the latest price, after costs`} cls={tone(total.openPnl)}>{fmtMoney(total.openPnl)}</Figure>
          <Figure what="At risk" title="Lost if every open stop is hit">{fmtFees(total.atRisk)}</Figure>
          <Figure what="Per trade" title="Average result of a finished trade" cls={tone(total.n ? total.r / total.n : 0)}>{total.n ? rText(total.r / total.n) : "–"}</Figure>
          <Figure what="Drawdown" title="Most the finished trades gave back from their best">{fmtFees(total.drawdown)}</Figure>
          <Figure what="Costs" title="Venue fees, estimated slippage and funding: already taken off every figure here">{fmtFees(total.costs)}</Figure>
        </div>
        {total.curve.length > 1 && <EquityCurve points={total.curve} />}
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Entry methods</summary>
          <div className="mt-2 space-y-1">{figures.ways.map((w) => <Way key={w.name} {...w} />)}</div>
        </details>
      </div>
      {group("Open", open)}
      {group("Waiting", waiting)}
      {group("Done", done)}
      {never.length > 0 && (
        <details>
          <summary className={`${label} cursor-pointer`}>Never filled <span className="font-normal">{never.length}</span></summary>
          <div className="mt-1">{never.map(row)}</div>
        </details>
      )}
      {!seen.length && <p className="text-sm text-muted-foreground">{doc.positions.length ? "No trades in this choice." : "Nothing taken yet: it takes each trade a coach posts from here on."}</p>}
    </div>
  );
}
