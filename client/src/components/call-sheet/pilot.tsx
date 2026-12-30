import { TradeExpansion } from "@/components/trade-expansion";
import { TradeLine, tradeButton } from "@/components/trade-line";
import { useLayout } from "@/lib/layout";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { PROPR_LIVE } from "@/components/propr-act";
import type { LiveData } from "./propr";
import { COACH_MAX, COACH_MIN, PROPR_LIMITS, coachShare } from "@shared/propr";
import { fmtAmount, fmtFees, fmtMoney } from "@shared/metrics";
import { EquityCurve } from "@/components/equity-curve";
import { coachIds, coachName, lastPrice } from "@shared/call-sheet-view";
import { amountsHidden } from "@shared/redact";
import { parseTypedNumber } from "@shared/loose-number";
import { COACH_RISK_MAX, COACH_RISK_MIN, LEVEL_CONFIDENCE, callConfidence, coachRisk, inView, netOf, openNet, pilotReasons, tally, wasFilled, wayOf, type PilotBook, type PilotDoc, type PilotPos, type PilotTally, type PilotView, type PilotWay } from "@shared/pilot";
import { usePublicMode } from "@/lib/public-mode";
import { coachColor, saveCallDoc } from "@/lib/call-sheet";
import { ConfMark, SideWord, fmtCallTime, rText, tone } from "./record-bits";
import { upColor, downColor } from "@/lib/chart-theme";
import { paperBox } from "@shared/call-audit";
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

/** What one coach's trades risk from here on, on paper or on Propr. Those that are on keep the size they were filled at. */
export function CoachSize({ id, name, title, now, min, max, save, cls }: { id: string; name: string; /** For the name, where sizes stand under each other. */ cls?: string; title: string; now: number; min: number; max: number; save: (usd: number) => Promise<unknown> }) {
  // What he typed; null while the box is untouched, which then shows the size in force.
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (text == null) return;
    const n = parseTypedNumber(text);
    if (n == null || n < min || n > max) return setErr(`Between ${fmtAmount(min, 0)} and ${fmtAmount(max, 0)}.`);
    setBusy(true);
    setErr(null);
    try {
      await save(n);
      setText(null);
    } catch {
      setErr("Couldn't save that. Try again.");
    }
    setBusy(false);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid={id}>
      <label className="flex items-center gap-1.5" title={title}>
        <span className={cls}>{name}</span> $
        <input value={text ?? String(now)} onChange={(e) => (setText(e.target.value), setErr(null))} inputMode="decimal" className="w-20 rounded border border-border bg-background px-2 py-1 text-right text-xs tabular-nums text-foreground" data-testid={`${id}-input`} />
      </label>
      {/* Only once a size was typed: with several coaches, a row of dead buttons said nothing. */}
      <button type="submit" disabled={busy || text == null} className={`rounded border border-primary bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50 ${text == null ? "invisible" : ""}`} data-testid={`${id}-save`}>Set</button>
      {err && <span className="text-loss">{err}</span>}
    </form>
  );
}
/** One coach's two sizes, each on its own: paper, and the live one on Propr where an account is connected. */
function CoachSizes({ id, paper }: { id: string; paper: number }) {
  const qc = useQueryClient();
  const live = useQuery<LiveData>({ queryKey: PROPR_LIVE }).data;
  const usual = live?.enabled ? live.size * PROPR_LIMITS.risk : 0;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <CoachSize id="pilot-size" name="Paper risk" title="Per trade. Half when part of the setup was worked out. Trades already on keep their size. One position is at most 20× the $10,000 account, so a very close stop risks less." now={paper} min={COACH_RISK_MIN} max={COACH_RISK_MAX} save={(n) => saveCallDoc("meta", "pilotRisk", { [id]: n }, true)} />
      {live?.enabled && usual > 0 && (
        <CoachSize
          id="propr-size"
          name="Propr risk"
          title="Real orders, per trade. Half when part of the setup was worked out, an eighth on small trades beside crypto. Counts from the next call: orders already out keep their size. No room for a larger size that day: the usual one."
          now={Math.round(usual * coachShare(live.coach, id, live.size) * 100) / 100}
          min={usual * COACH_MIN}
          max={usual * COACH_MAX}
          save={async (n) => {
            await apiRequest("POST", "/api/call-sheet/propr/live", { do: "coach", id, risk: n });
            await qc.invalidateQueries({ queryKey: PROPR_LIVE });
          }}
        />
      )}
    </div>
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
          <dt className="text-muted-foreground">Risk</dt>
          <dd className="tabular-nums">{fmtFees(p.risk)}</dd>
        </div>
      )}
      {wasFilled(p) && (
        <div className="contents">
          <dt className="text-muted-foreground">Costs</dt>
          <dd className="tabular-nums" title={`Fees ${fmtFees(p.fees ?? 0)}, slippage ${fmtFees(p.slip ?? 0)}, funding ${fmtMoney(-(p.funding ?? 0))}`}>{fmtMoney(-paid)}{p.state === "done" && <> of {fmtMoney(p.realised)} → <b className={tone(netOf(p))}>{fmtMoney(netOf(p))}</b></>}</dd>
        </div>
      )}
    </dl>
  );
}

/** The paper account that takes every coach trade: what it made by market and coach, what it holds, waits for and did. One line each; a click says why. A coach clicked is looked at alone, with the size his trades are given. */
export default function PilotSection({ sheet, arg: asked, go }: Omit<SectionProps, "go"> & { go: (tab: Parameters<SectionProps["go"]>[0] | "pilot", arg?: string | null) => void }) {
  const q = useQuery<PilotData>({ queryKey: ["/api/call-sheet/pilot"], refetchInterval: 60_000 });
  const d = q.data;
  usePublicMode(); // drawn again when the amounts are hidden or shown
  // The row opened: its trade on the chart, as the Terminal draws one.
  const focus = useLayout().version === "v5";
  // "trade:<id>": one trade alone, opened, as a call links to it. Any other word is a coach.
  const only = asked?.startsWith("trade:") ? asked.slice(6) : null;
  const arg = only ? null : asked;
  const [shown, setShown] = useState<string | null>(only);
  useEffect(() => setShown(only), [only]);
  const [saveErr, setSaveErr] = useState(false);
  const view = ((sheet.data?.meta as { pilotView?: PilotView } | undefined)?.pilotView ?? {}) as PilotView;
  const sizes = (sheet.data?.meta as { pilotRisk?: Record<string, unknown> } | undefined)?.pilotRisk;
  const doc = d?.doc;
  const marks = d?.marks;
  const figures = useMemo(() => {
    if (!doc) return null;
    // One coach alone: his own record, whether or not he is counted in the total.
    const mine = (p: PilotPos) => !arg || p.source === arg;
    const off = arg ? [] : view.off ?? [];
    const seen = doc.positions.filter((p) => mine(p) && inView(p, { book: view.book, off }));
    const inBook = doc.positions.filter((p) => inView(p, { book: view.book }));
    return {
      seen,
      total: tally(seen, marks),
      books: BOOKS.map(([id, name]) => ({ id, name, s: tally(doc.positions.filter((p) => mine(p) && inView(p, { book: id, off })), marks) })),
      ways: WAYS.map(([id, name, title]) => ({ name, title, s: tally(seen.filter((p) => wayOf(p) === id), marks) })),
      coaches: Array.from(new Set(inBook.map((p) => p.source)))
        .map((id) => ({ id, s: tally(inBook.filter((p) => p.source === id), marks) }))
        .sort((a, b) => b.s.r - a.s.r || a.id.localeCompare(b.id)),
    };
  }, [doc, marks, view.book, view.off, arg]);
  if (!d) return <p className="text-sm text-muted-foreground">{q.isError ? "The pilot could not be read." : "Loading…"}</p>;
  if (!doc || !figures) return <p className="text-sm text-muted-foreground">{d.enabled ? "The pilot has not run yet." : "The pilot is switched off."}</p>;
  const ctx = sheet.ctx;
  const { seen, total } = figures;
  const off = view.off ?? [];
  const look = (next: PilotView) => {
    setSaveErr(false);
    saveCallDoc("meta", "pilotView", { book: next.book ?? null, off: next.off ?? [] }).catch(() => setSaveErr(true));
  };
  // Those the market chosen has nothing of stay in reach: the way to a coach's size is his row.
  const idle = Array.from(new Set([...coachIds(ctx), ...doc.positions.map((p) => p.source)])).filter((id) => !figures.coaches.some((c) => c.id === id));
  const coachRow = ({ id, s }: { id: string; s: PilotTally | null }) => (
    <button key={id} type="button" onClick={() => go("pilot", id)} title={off.includes(id) ? "Not counted in the total" : undefined} className={`flex w-full items-center gap-3 border-b border-border/50 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50 ${off.includes(id) ? "opacity-40" : ""}`} data-testid={`pilot-coach-${id}`}>
      <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(ctx, id) }} />
      <span className="min-w-0 flex-1 truncate">{coachName(ctx, id)}</span>
      <span className="w-16 text-right text-muted-foreground" title="Risk per trade">{fmtAmount(coachRisk(sizes, id), 0)}</span>
      <span className="w-12 text-right text-muted-foreground max-sm:hidden" title="Won, of those finished">{s?.n ? `${s.wins}/${s.n}` : "–"}</span>
      <b className={`w-20 text-right ${tone(s?.n ? s.pnl : null)}`}>{s?.n ? fmtMoney(s.pnl) : "–"}</b>
      <b className={`w-16 text-right ${tone(s?.n ? s.r : null)}`}>{s?.n ? rText(s.r) : "–"}</b>
    </button>
  );
  const row = (p: PilotPos) => {
    const net = p.state === "open" ? openNet(p, d.marks[p.instrument]) : p.state === "done" && wasFilled(p) ? netOf(p) : null;
    const waiting = focus && p.state === "waiting";
    const mark = waiting ? lastPrice(ctx.candles, p.instrument) ?? d.marks[p.instrument] : d.marks[p.instrument];
    const r = p.state === "done" ? (wasFilled(p) ? p.r ?? null : null) : p.state === "open" ? liveR(p, d.marks[p.instrument]) : null;
    const way = WAYS.find(([id]) => id === wayOf(p))!;
    const call = ctx.trades.find((x) => x.id === p.id);
    const box = paperBox(p);
    return (
      <div key={p.id} className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => (x === p.id ? null : p.id))} aria-expanded={shown === p.id} className={focus ? tradeButton : `flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50`} data-testid={`pilot-row-${p.id}`}>
        {focus ? <TradeLine symbol={p.instrument} side={p.side}
          source={<>{coachName(ctx, p.source)}<span title={way[2]}>{way[1]}</span></>}
          range={p.state === "done" ? HOW[p.how ?? ""] : <TradeRange entry={p.state === "open" ? p.entry : null} order={p.state === "open" ? null : p.want ?? p.entry} stop={p.stop} target={p.target} mark={mark} short={p.side === "short"} />}
          amount={waiting ? <EntryGap entry={p.want ?? p.entry} mark={mark} /> : net == null ? "—" : <b className={tone(net)}>{fmtMoney(net)}</b>}
          result={waiting ? "Waiting" : <b className={tone(r)}>{r != null ? rText(r) : "—"}</b>}
        /> : <>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(ctx, p.source) }} />
        <span className="w-28 truncate text-muted-foreground">{coachName(ctx, p.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={p.instrument} size={14} />{p.instrument}</b>
        <span className="w-12"><SideWord side={p.side} /></span>
        <span className="w-16 text-[11px] text-muted-foreground max-sm:hidden" title={way[2]}>{way[1]}</span>
        <ConfMark c={p.strategy ? LEVEL_CONFIDENCE : (call && callConfidence(call))} className="w-14 max-sm:hidden" />

        <b className={`w-16 text-right ${tone(r)}`}>{waiting ? <EntryGap entry={p.want ?? p.entry} mark={mark} /> : r != null ? rText(r) : "–"}</b>
        <span className="w-20 text-right text-[11px] text-muted-foreground max-sm:hidden">{p.state === "done" ? HOW[p.how ?? ""] ?? "" : ""}</span>
        <span className="ml-auto text-[11px] text-muted-foreground max-sm:hidden">{fmtCallTime(p.closedAt ?? p.filledAt ?? p.seenAt)}</span>
        </>}
      </button>
      {shown === p.id && (
        <TradeExpansion symbol={p.instrument} onClose={() => setShown(null)}>
        <div className="space-y-2 pb-3" data-testid={`pilot-chart-${p.id}`}>
          {call && !p.strategy ? (
            <TradeUnfold ctx={ctx} t={call} go={go} ours={focus ? { paper:true, box } : undefined} belowChart={focus ? <Reasons p={p} sheet={sheet} /> : null} />
          ) : (
            <Suspense fallback={<div style={{ height: 420 }} className="rounded-md border border-dashed border-border" />}>
              <TradeTerminalChart
                symbol={p.instrument}
                focus={focus} personal={!focus}
                levels={focus && box ? [
                  {price:box.entry,title:box.ahead ? "Order" : "Entry",color:"#94a3b8",keep:true},
                  ...(box.stop == null ? [] : [{price:box.stop,title:"SL",color:downColor(),keep:true}]),
                  ...(box.target == null ? [] : [{price:box.target,title:"TP",color:upColor(),keep:true}]),
                ] : []}
                height={420}
                from={p.filledAt ?? p.seenAt}
                position={box ? { from: box.from / 1000, to: p.closedAt ?? null, ahead:box.ahead, entry:box.entry, stop:box.stop, target:box.target, riskUnit:box.riskUnit } : null}
                fallback={<p className="px-1 text-xs text-muted-foreground">No chart for this market.</p>}
                testId="pilot-chart"
              />
            </Suspense>
          )}
          {(!focus || !call || p.strategy) && <Reasons p={p} sheet={sheet} />}
          {(p.strategy || !call) && (
            <p className="px-1 text-right">
              <button type="button" onClick={() => (p.strategy ? go("symbols", p.instrument) : go("traders", `trade:${p.id}`))} className="text-xs text-sky-400 underline-offset-2 hover:underline" data-testid="pilot-open">
                {p.strategy ? "The level's market →" : "The coach's trade →"}
              </button>
            </p>
          )}
        </div>
        </TradeExpansion>
      )}
      </div>
    );
  };
  const one = only ? doc.positions.find((p) => p.id === only) : undefined;
  if (one) return (
    <div className="space-y-3" data-testid="pilot-one">
      <a href="#/calls/pilot" className="text-xs text-sky-400 underline-offset-2 hover:underline">← All trades</a>
      <div>{row(one)}</div>
    </div>
  );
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
      {only && <p className="text-xs text-muted-foreground">That trade is not in Pilot.</p>}
      <div className="space-y-4 rounded-xl border border-card-border bg-card p-3 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">
            {arg ? (
              <span className="inline-flex items-center gap-2">
                <button type="button" onClick={() => go("pilot")} className="text-xs font-normal text-sky-400 underline-offset-2 hover:underline" data-testid="pilot-all">← All coaches</button>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: coachColor(ctx, arg) }} aria-hidden />
                {coachName(ctx, arg)}
              </span>
            ) : "Paper performance"}
          </h3>
          <p className="text-xs text-muted-foreground">Since {fmtCallTime(doc.from)}{d.run?.failed.length ? ` · no prices: ${d.run.failed.join(", ")}` : ""}</p>
        </div>
        {arg && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {!amountsHidden() && <CoachSizes key={arg} id={arg} paper={coachRisk(sizes, arg)} />}
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={!off.includes(arg)} onChange={(e) => look({ ...view, off: e.target.checked ? off.filter((x) => x !== arg) : [...off, arg] })} data-testid="pilot-counted" />
              Counted in the total
            </label>
          </div>
        )}
        <div className="grid grid-cols-3 gap-1.5 sm:gap-2" role="group" aria-label="Market">
          {figures.books.map(({ id, name, s }) => (
            <button key={name} type="button" aria-pressed={(view.book ?? null) === id} onClick={() => look({ ...view, book: id })} className={`flex min-w-0 flex-col rounded-lg border px-2 py-2 sm:px-3 text-left tabular-nums ${(view.book ?? null) === id ? "border-primary bg-secondary/60" : "border-border hover:bg-secondary/40"}`} data-testid={`pilot-book-${id ?? "all"}`}>
              <span className={label}>{name}</span>
              {(!focus || s.n || s.open || s.waiting) ? <>
              <b className={`break-words text-sm sm:text-xl ${tone(s.pnl)}`}>{fmtMoney(s.pnl)}</b>
              <span className="text-[11px] text-muted-foreground"><span className={tone(s.r)}>{rText(s.r)}</span> · {s.wins}/{s.n}</span>
              </> : null}
            </button>
          ))}
        </div>
        {saveErr && <p className="text-xs text-loss">Couldn't save that. Try again.</p>}
        {(!focus || seen.length > 0) && <div className="flex flex-wrap justify-between gap-x-6 gap-y-3 border-t border-border pt-3">
          <Figure what="Open" title={`${total.open} open trades at the latest price, after costs`} cls={tone(total.openPnl)}>{fmtMoney(total.openPnl)}</Figure>
          <Figure what="At risk" title="Lost if every open stop is hit">{fmtFees(total.atRisk)}</Figure>
          <Figure what="Per trade" title="Average result of a finished trade" cls={tone(total.n ? total.r / total.n : 0)}>{total.n ? rText(total.r / total.n) : "–"}</Figure>
          <Figure what="Drawdown" title="Most the finished trades gave back from their best">{fmtFees(total.drawdown)}</Figure>
          <Figure what="Costs" title="Venue fees, estimated slippage and funding: already taken off every figure here">{fmtFees(total.costs)}</Figure>
        </div>}
        {total.curve.length > 1 && <EquityCurve points={total.curve} />}
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Entry methods</summary>
          <div className="mt-2 space-y-1">{figures.ways.map((w) => <Way key={w.name} {...w} />)}</div>
        </details>
      </div>
      {!arg && (
        <section className="space-y-1" data-testid="pilot-coaches">
          <h3 className={label}>Coaches</h3>
          <div>{figures.coaches.map(coachRow)}</div>
          {idle.length > 0 && (
            <details>
              <summary className={`${label} cursor-pointer`}>No trades <span className="font-normal">{idle.length}</span></summary>
              <div>{idle.map((id) => coachRow({ id, s: null }))}</div>
            </details>
          )}
        </section>
      )}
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
