import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useTrades } from "@/lib/data";
import { Card } from "@/components/ui/card";
import { fmtAmount } from "@shared/metrics";
import { howText, positionMoves, tickerOf, type MoveStep, type MoveUpdate, type PositionMoves } from "@shared/position-moves";
import type { PositionNow } from "./moves";

/**
 * What a followed portfolio is doing with its positions, under the V3
 * layout: a list above, and the selected row's chart below. Every position
 * in motion is one row (what they did, the amount held step by step, how
 * far price is from their average), one row is always selected, and the
 * pane under the table is that position's chart with each of their buys
 * and sells marked on it.
 *
 * No price is written in a row: a level without its chart is a number to
 * misread. The prices are in the pane, beside the chart they belong to.
 *
 * Two pairs of colours, kept apart: blue and orange say what the portfolio
 * did (built or left); green and red say whether price went up or down.
 */
// The candles need the charting library, fetched once the table is up.
const PositionChart = lazy(() => import("./position-chart"));

const RANGES = [
  { id: "7", label: "7d", days: 7 },
  { id: "30", label: "30d", days: 30 },
  { id: "90", label: "90d", days: 90 },
  { id: "all", label: "All", days: null },
] as const;

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString([], { day: "numeric", month: "short" });
const amount = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : Math.abs(n) >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toLocaleString("en-US", { maximumSignificantDigits: 3 }));
const pct = (n: number | null) => (n == null ? "" : `${n >= 0 ? "+" : "−"}${Math.abs(n) >= 100 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)}%`);
const price = (n: number) => (n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
const tone = (n: number) => (n >= 0 ? "text-gain" : "text-loss");

const STEP_WORD: Record<MoveStep["kind"], string> = { open: "Opened", add: "Added", trim: "Cut", close: "Closed" };
/** A position under this share of the whole portfolio is small: shown only when asked for. */
const SMALL_SHARE = 0.0025;
/** How many rows the table shows before the rest are asked for. */
const FIRST = 12;

/** What the latest run did, as the row's first word, with its shape and colour. */
function moveOf(p: PositionMoves): { word: string; cls: string; fill: string; shape: string } {
  if (p.state === "closed") return { word: "Closed", cls: "text-muted-foreground", fill: "fill-muted-foreground", shape: "M2,2 L10,2 L10,10 L2,10 Z" };
  if (p.state === "building") return { word: p.fresh ? "Opened" : "Added", cls: "text-sky-400", fill: "fill-sky-400", shape: "M6,1 L11,10 L1,10 Z" };
  return { word: "Cut", cls: "text-orange-400", fill: "fill-orange-400", shape: "M6,11 L11,2 L1,2 Z" };
}

/** The amount held after each step of the run, as bars against the most it held in it. */
function StepBars({ p }: { p: PositionMoves }) {
  const up = p.state === "building";
  const levels = [...(p.runFrom > 0 ? [{ v: p.runFrom, start: true }] : []), ...p.run.map((s) => ({ v: s.to, start: false }))].slice(-9);
  const max = Math.max(...levels.map((l) => l.v), 1e-12);
  return (
    <span className="flex h-7 items-end gap-[3px]" aria-hidden>
      {levels.map((l, i) =>
        l.v <= 0 ? (
          <span key={i} className="h-full w-2 rounded-sm border border-dashed border-orange-400/60" />
        ) : (
          <span key={i} className={`w-2 rounded-sm ${l.start ? "bg-muted-foreground/40" : up ? "bg-sky-400" : "bg-orange-400"}`} style={{ height: `${Math.max(10, (l.v / max) * 100)}%` }} />
        ),
      )}
    </span>
  );
}

/* Two boards share the Following page. J and K belong to one of them at a time: the one last touched, or the first on the page. */
let activeBoard: string | null = null;

/** Where the keyboard is being typed into something: no shortcut may fire. */
function typing(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || Boolean(el.closest?.('[role="dialog"],[role="menu"],[role="listbox"],[cmdk-root]'));
}

export function MovesTable({
  updates,
  noteFor,
  testId,
  empty,
  totalUsd = null,
  portfolio,
  nowFor,
}: {
  portfolio: "sigil" | "astekz";
  nowFor?: (p: PositionMoves) => PositionNow | undefined;
  updates: MoveUpdate[];
  noteFor?: (p: PositionMoves) => string | undefined;
  testId: string;
  empty: string;
  totalUsd?: number | null;
}) {
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30");
  const [show, setShow] = useState<{ building: boolean; exiting: boolean }>({ building: true, exiting: true });
  const [small, setSmall] = useState(false);
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  // The owner's own open trades, by ticker: where a position here is also one of theirs, the row says so.
  const { data: trades } = useTrades();
  const mineBy = useMemo(() => {
    const by = new Map<string, string>();
    (trades ?? []).forEach((t) => {
      if (t.status === "open") by.set(tickerOf(t.symbol), t.direction === "short" ? "short" : "long");
    });
    return by;
  }, [trades]);
  const all = useMemo(() => positionMoves(updates), [updates]);
  // Measured back from the latest update, not from today: a portfolio read a week ago still shows its last month.
  const latest = useMemo(() => updates.reduce((m, u) => (u.date > m ? u.date : m), ""), [updates]);
  const inRange = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    if (days == null || !latest) return all;
    const since = new Date(new Date(`${latest}T12:00:00Z`).getTime() - days * 86400_000).toISOString().slice(0, 10);
    return all.filter((p) => p.lastDate >= since);
  }, [all, range, latest]);
  // Small by the most it was worth at any step: a position sold down to dust was not small.
  const floor = totalUsd != null && totalUsd > 0 ? totalUsd * SMALL_SHARE : null;
  const isSmall = (p: PositionMoves) => {
    if (floor == null) return false;
    const worth = p.steps.reduce((m, s) => Math.max(m, s.valueUsd ?? 0), 0);
    return worth > 0 && worth < floor;
  };
  const smallCount = inRange.filter(isSmall).length;
  const sized = small ? inRange : inRange.filter((p) => !isSmall(p));
  const building = sized.filter((p) => p.state === "building").length;
  const exiting = sized.length - building;
  // The most recent move first: what changed last is what is being looked for.
  const rows = useMemo(
    () => sized.filter((p) => (p.state === "building" ? show.building : show.exiting)).sort((a, b) => (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : 0)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inRange, small, floor, show.building, show.exiting],
  );
  const listed = more ? rows : rows.slice(0, FIRST);
  // One row is always selected: the one picked while it is still listed, else the first.
  const selected = listed.find((p) => p.key === picked) ?? listed[0] ?? null;

  const boardRef = useRef<HTMLDivElement | null>(null);
  useEffect(
    () => () => {
      if (activeBoard === testId) activeBoard = null;
    },
    [testId],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Until one has been touched, the keys belong to the board highest on the page, whichever loaded first.
      const mine = activeBoard != null ? activeBoard === testId : document.querySelector("[data-moves-board]") === boardRef.current;
      if (!mine || e.ctrlKey || e.metaKey || e.altKey || typing(e) || !listed.length) return;
      const k = e.key.toLowerCase();
      if (k !== "j" && k !== "k") return;
      const at = selected ? listed.findIndex((p) => p.key === selected.key) : -1;
      const next = listed[k === "j" ? Math.min(listed.length - 1, at + 1) : Math.max(0, at - 1)];
      if (!next) return;
      e.preventDefault();
      setPicked(next.key);
      boardRef.current?.querySelector(`[data-row="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listed, selected, testId]);

  const chip = (on: boolean) => `rounded-md border px-2 py-1 text-[12px] transition-colors ${on ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`;
  const cols = "grid grid-cols-[4.75rem_minmax(0,1fr)_4.5rem] items-center gap-x-3 md:grid-cols-[5rem_minmax(0,9rem)_minmax(0,1fr)_6rem_5.5rem_5rem_4.5rem]";

  const sinceOf = (p: PositionMoves) => {
    const now = nowFor?.(p);
    const avg = now?.avgEntry ?? p.avgEntry;
    const priceNow = p.state === "closed" ? null : (now?.price ?? null);
    const exit = p.state === "closed" ? p.avgExit : null;
    const against = priceNow ?? exit;
    return { avg, whole: now?.avgEntry != null || p.entryWhole, since: avg != null && against != null && avg > 0 ? (against / avg - 1) * 100 : null, sold: priceNow == null && exit != null };
  };
  // The position's share of the whole portfolio: now, or for a closed one, what it was before the close.
  const weightNow = (p: PositionMoves): number | null => (p.state === "closed" ? p.weightFrom : p.weightTo);
  const share = (w: number) => `${w >= 10 ? Math.round(w) : w.toFixed(1)}%`;
  const headlineOf = (p: PositionMoves) =>
    p.state === "closed" ? "out" : p.runPct == null ? (p.valueUsd != null ? fmtAmount(p.valueUsd, 0) : "new") : p.state === "building" ? pct(p.runPct) : `${Math.round(p.runPct)}% sold`;

  const sel = selected ? sinceOf(selected) : null;
  const selMove = selected ? moveOf(selected) : null;

  return (
    <Card className="border-card-border bg-card p-3 sm:p-4" data-testid={testId} data-moves-board ref={boardRef} onPointerDown={() => (activeBoard = testId)}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Positions in motion</p>
        <span className="text-[12px] text-muted-foreground">by amount held, not price{latest ? ` · up to ${day(latest)}` : ""}</span>
        <span className="ml-auto flex flex-wrap gap-1">
          <span className="flex gap-1" role="group" aria-label="Which moves">
            <button type="button" onClick={() => setShow((s) => ({ ...s, building: !s.building }))} aria-pressed={show.building} className={chip(show.building)} data-testid={`${testId}-show-building`}>
              Building <span className="font-mono">{building}</span>
            </button>
            <button type="button" onClick={() => setShow((s) => ({ ...s, exiting: !s.exiting }))} aria-pressed={show.exiting} className={chip(show.exiting)} data-testid={`${testId}-show-exiting`}>
              Exiting <span className="font-mono">{exiting}</span>
            </button>
          </span>
          <span className="flex gap-1" role="group" aria-label="Period">
            {RANGES.map((r) => (
              <button key={r.id} type="button" onClick={() => setRange(r.id)} aria-pressed={range === r.id} className={chip(range === r.id)} data-testid={`${testId}-range-${r.id}`}>
                {r.label}
              </button>
            ))}
          </span>
        </span>
      </div>

      {all.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">{empty}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-border/60 px-2.5 py-3 text-xs text-muted-foreground">Nothing opened, added to, cut or closed in this period with these filters.</p>
      ) : (
        <>
          <div className={`${cols} px-2 pb-1 text-[11px] uppercase tracking-wide text-muted-foreground`} aria-hidden>
            <span>Move</span>
            <span>Position</span>
            <span className="hidden md:block">What they did</span>
            <span className="hidden md:block">Held, step by step</span>
            <span className="hidden text-right md:block">Change</span>
            <span className="hidden text-right md:block" title="The position's share of the whole portfolio now (for a closed one, before it was closed), and before this run">Of portfolio</span>
            <span className="text-right">Since</span>
          </div>
          <ul data-testid={`${testId}-rows`}>
            {listed.map((p) => {
              const m = moveOf(p);
              const s = sinceOf(p);
              const on = selected?.key === p.key;
              const mine = mineBy.get(p.symbol.toUpperCase());
              const note = noteFor?.(p);
              return (
                <li key={p.key} className="border-t border-border/50">
                  <button
                    type="button"
                    onClick={() => setPicked(p.key)}
                    aria-pressed={on}
                    data-row={p.key}
                    className={`${cols} min-h-[3rem] w-full rounded-sm px-2 py-1.5 text-left transition-colors ${on ? "bg-sky-500/10" : "hover:bg-secondary/40"}`}
                    data-testid={`${testId}-row-${p.symbol}`}
                  >
                    <span className={`flex items-center gap-1.5 text-[12px] font-semibold ${m.cls}`}>
                      <svg aria-hidden width="11" height="11" viewBox="0 0 12 12" className={`shrink-0 ${m.fill}`}>
                        <path d={m.shape} />
                      </svg>
                      {m.word}
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-baseline gap-1.5">
                        <span className="truncate text-sm font-semibold"><SymbolIcon symbol={p.symbol} size={14} />{p.symbol}</span>
                        {mine && (
                          <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[11px] font-semibold uppercase text-amber-500" title={`You have an open ${mine} in a market with this ticker in your journal.`} data-testid={`${testId}-row-${p.symbol}-mine`}>
                            you: {mine}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">{note ?? p.name}</span>
                      <span className="block truncate text-[11px] text-foreground/80 md:hidden">{howText(p)}</span>
                    </span>
                    <span className="hidden min-w-0 text-[12px] leading-snug text-foreground/90 md:block">{howText(p)}</span>
                    <span className="hidden md:block">
                      <StepBars p={p} />
                    </span>
                    <span className={`hidden text-right font-mono text-[12px] md:block ${p.state === "closed" ? "text-muted-foreground" : m.cls}`}>{headlineOf(p)}</span>
                    <span className="hidden text-right font-mono text-[12px] md:block" data-testid={`${testId}-row-${p.symbol}-weight`}>
                      {weightNow(p) == null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <>
                          <span className={p.state === "closed" ? "text-muted-foreground line-through" : "font-semibold"}>{share(weightNow(p) as number)}</span>
                          {p.weightFrom != null && p.state !== "closed" && <span className="block text-[11px] text-muted-foreground">from {share(p.weightFrom)}</span>}
                        </>
                      )}
                    </span>
                    <span className="text-right font-mono text-[12px] font-semibold" title={s.since == null ? undefined : s.sold ? "Where they sold, against their average buy." : "The price in the portfolio's latest update, against their average buy."}>
                      {s.since == null ? <span className="font-normal text-muted-foreground">—</span> : <span className={tone(s.since)}>{pct(s.since)}</span>}
                      <span className="block text-[11px] font-normal text-muted-foreground md:hidden">{headlineOf(p)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="flex flex-wrap items-center gap-x-2 border-t border-border/50 px-2 pt-2 text-[12px] text-muted-foreground">
            <span>
              {listed.length} of {rows.length} shown · most recent move first
            </span>
            {rows.length > FIRST && (
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setMore((v) => !v)} data-testid={`${testId}-more`}>
                {more ? "Show fewer" : `Show all ${rows.length}`}
              </button>
            )}
            {smallCount > 0 && (
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setSmall((v) => !v)} data-testid={`${testId}-small`}>
                {small ? `Hide the ${smallCount} small ones` : `${smallCount} under ${(SMALL_SHARE * 100).toFixed(2)}% of the portfolio hidden. Show them`}
              </button>
            )}
          </p>
        </>
      )}

      {/* ------------------------- the selected row's chart ------------------------ */}
      {selected && sel && selMove && (
        <div className="mt-3 rounded-md border border-border/60 bg-secondary/20 p-3" data-testid={`${testId}-pane`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <h3 className="text-base font-bold">
              {selected.symbol} <span className="text-[12px] font-normal text-muted-foreground">{selected.name}</span>
            </h3>
            <span className="text-[11px] text-muted-foreground">the selected row · J and K move</span>
          </div>
          <p className="text-[12px]">
            <span className={`font-semibold ${selMove.cls}`}>{selMove.word}.</span> {howText(selected)}
            {sel.since != null && (
              <span className="text-muted-foreground">
                {" "}
                · {sel.sold ? "sold" : "price is"} <span className={`font-mono font-semibold ${tone(sel.since)}`}>{pct(sel.since)}</span> {sel.sold ? "from" : "since"} their {sel.whole ? "average entry" : "average add"}
              </span>
            )}
          </p>
          <Suspense fallback={<p className="py-10 text-center text-[12px] text-muted-foreground">Loading the chart…</p>}>
            <PositionChart key={`${portfolio}:${selected.key}`} portfolio={portfolio} p={selected} avgEntry={sel.avg} />
          </Suspense>
          <ol className="mt-2 space-y-0.5 border-t border-border/50 pt-1.5 font-mono text-[12px]" data-testid={`${testId}-pane-steps`}>
            {selected.steps.map((s, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="w-12 shrink-0 text-muted-foreground">{day(s.date)}</span>
                <span className={`w-14 shrink-0 ${s.kind === "open" || s.kind === "add" ? "text-sky-400" : "text-orange-400"}`}>{STEP_WORD[s.kind]}</span>
                <span className="min-w-0 flex-1 truncate">
                  {s.kind === "open" ? amount(s.to) : s.kind === "close" ? `${amount(s.from)} → 0` : `${amount(s.from)} → ${amount(s.to)}`}
                  {s.kind === "add" || s.kind === "trim" ? <span className="text-muted-foreground"> ({pct(s.pct)})</span> : null}
                </span>
                {s.price != null && <span className="hidden shrink-0 text-muted-foreground sm:inline">@ {price(s.price)}</span>}
                {s.valueUsd != null && <span className="shrink-0 text-muted-foreground">{fmtAmount(s.valueUsd, 0)}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}
