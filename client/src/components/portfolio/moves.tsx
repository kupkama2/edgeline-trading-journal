import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { fmtAmount } from "@shared/metrics";
import { howText, positionMoves, type MoveStep, type MoveUpdate, type PositionMoves } from "@shared/position-moves";

/**
 * What a followed portfolio is doing with its positions, as two columns:
 * the ones it is building and the ones it is leaving. Each card draws the
 * amount held after every step of the run as a bar, so the shape says how:
 * a staircase up is scaling in, one down to an empty slot is a staged
 * exit, a single bar to nothing is a position dumped in one go.
 */
const RANGES = [
  { id: "7", label: "7d", days: 7 },
  { id: "30", label: "30d", days: 30 },
  { id: "90", label: "90d", days: 90 },
  { id: "all", label: "All", days: null },
] as const;

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString([], { day: "numeric", month: "short" });
const amount = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : Math.abs(n) >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toLocaleString("en-US", { maximumSignificantDigits: 3 }));
const pct = (n: number | null) => (n == null ? "" : `${n >= 0 ? "+" : "−"}${Math.abs(n) >= 100 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)}%`);
/** A market price, as the holdings tables print one: two decimals from a dollar up, four significant figures below. */
const price = (n: number) => (n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
const tone = (n: number) => (n >= 0 ? "text-emerald-400" : "text-red-400");

export interface PositionNow {
  /** What it trades at now, when the portfolio still holds it. */
  price: number | null;
  /** The portfolio's own average cost, where it publishes one: better than one worked out from the days changes were seen. */
  avgEntry?: number | null;
}

/**
 * The position's price over time with every step marked on it: a green
 * triangle where it was opened or added to, a red one where it was cut or
 * closed, and the average entry as a line across.
 */
function PositionChart({ portfolio, p, avgEntry }: { portfolio: "sigil" | "astekz"; p: PositionMoves; avgEntry: number | null }) {
  const q = useQuery<{ points: { t: number; price: number }[]; source: "market" | "records"; price: number | null }>({
    queryKey: ["/api/followed/series", portfolio, p.key],
    queryFn: async () => {
      const r = await fetch(`/api/followed/series?portfolio=${portfolio}&key=${encodeURIComponent(p.key)}`, { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    staleTime: 30 * 60_000,
    retry: false,
  });
  const [at, setAt] = useState<number | null>(null);
  if (q.isLoading) return <p className="py-6 text-center text-[11px] text-muted-foreground">Loading the price history…</p>;
  // The steps' own prices fill in where the history has nothing for the day.
  const marks = p.steps.map((s) => ({ s, t: new Date(`${s.date.slice(0, 10)}T12:00:00Z`).getTime() }));
  // From a month before the first step: the run-up to it, without months of history squeezing the steps together.
  const from = Math.min(...marks.map((m) => m.t)) - 30 * 86400_000;
  const base = (q.data?.points ?? []).filter((pt) => pt.t >= from);
  const pts = (base.length >= 2 ? base : [...base, ...marks.filter((m) => m.s.price != null).map((m) => ({ t: m.t, price: m.s.price! }))]).sort((a, b) => a.t - b.t);
  if (pts.length < 2) return <p className="py-4 text-center text-[11px] text-muted-foreground">Not enough price history on record to draw this one yet.</p>;
  const W = 600;
  const H = 170;
  const PAD = 10;
  const t0 = Math.min(pts[0].t, ...marks.map((m) => m.t));
  const t1 = Math.max(pts[pts.length - 1].t, ...marks.map((m) => m.t));
  const values = [...pts.map((x) => x.price), ...(avgEntry != null ? [avgEntry] : []), ...marks.map((m) => m.s.price).filter((v): v is number => v != null)];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || hi || 1;
  const x = (t: number) => PAD + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * PAD);
  const y = (v: number) => H - PAD - ((v - lo) / span) * (H - 2 * PAD - 8);
  const priceAt = (t: number) => pts.reduce((best, pt) => (Math.abs(pt.t - t) < Math.abs(best.t - t) ? pt : best), pts[0]).price;
  const line = pts.map((pt, i) => `${i ? "L" : "M"}${x(pt.t).toFixed(1)},${y(pt.price).toFixed(1)}`).join(" ");
  const shown = at != null ? pts[at] : pts[pts.length - 1];
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((((e.clientX - r.left) / r.width) * W - PAD) / (W - 2 * PAD)) * (t1 - t0);
    let best = 0;
    pts.forEach((pt, i) => {
      if (Math.abs(pt.t - t) < Math.abs(pts[best].t - t)) best = i;
    });
    setAt(best);
  };
  return (
    <div className="mt-2" data-testid={`moves-chart-${p.symbol}`}>
      <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 font-mono text-[11px] text-muted-foreground">
        <span>
          {new Date(shown.t).toLocaleDateString([], { day: "numeric", month: "short" })} · <span className="text-foreground">{price(shown.price)}</span>
          {avgEntry != null && <span className={tone(shown.price / avgEntry - 1)}> {pct((shown.price / avgEntry - 1) * 100)} vs avg entry</span>}
        </span>
        <span>{q.data?.source === "market" ? "daily market price" : "prices from the portfolio's own records"}</span>
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full touch-none" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} role="img" aria-label={`${p.symbol} price with the portfolio's buys and sells marked`}>
        <path d={line} fill="none" stroke="#94a3b8" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        {avgEntry != null && (
          <g>
            <line x1={PAD} x2={W - PAD} y1={y(avgEntry)} y2={y(avgEntry)} stroke="#38bdf8" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            <text x={W - PAD} y={y(avgEntry) - 4} textAnchor="end" fontSize="10" fill="#38bdf8">
              avg entry {price(avgEntry)}
            </text>
          </g>
        )}
        {marks.map((m, i) => {
          const buy = m.s.kind === "open" || m.s.kind === "add";
          const cx = x(m.t);
          const cy = y(m.s.price ?? priceAt(m.t));
          // Buys point up from under the line, sells down from over it.
          const d = buy ? `M${cx},${cy + 4} l6,10 l-12,0 z` : `M${cx},${cy - 4} l6,-10 l-12,0 z`;
          return (
            <path key={i} d={d} fill={buy ? "#34d399" : "#f87171"} stroke="#0b0f17" strokeWidth="1" vectorEffect="non-scaling-stroke">
              <title>{`${day(m.s.date)}: ${STEP_WORD[m.s.kind]}${m.s.kind === "add" || m.s.kind === "trim" ? ` ${pct(m.s.pct)}` : ""}${m.s.price != null ? ` at about ${price(m.s.price)}` : ""}`}</title>
            </path>
          );
        })}
        {at != null && <line x1={x(shown.t)} x2={x(shown.t)} y1={PAD} y2={H - PAD} stroke="#64748b" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
      </svg>
      <p className="flex flex-wrap gap-x-3 text-[10px] text-muted-foreground">
        <span>
          <span className="text-emerald-400">▲</span> opened or added
        </span>
        <span>
          <span className="text-red-400">▼</span> cut or closed
        </span>
        <span>Marked on the day the change was seen, at that day's price.</span>
      </p>
    </div>
  );
}

const STEP_WORD: Record<MoveStep["kind"], string> = { open: "Opened", add: "Added", trim: "Cut", close: "Closed" };

/** The amount held after each step of the run, as bars against the most it held in it. */
function StepBars({ p }: { p: PositionMoves }) {
  const up = p.state === "building";
  const levels = [...(p.runFrom > 0 ? [{ v: p.runFrom, start: true }] : []), ...p.run.map((s) => ({ v: s.to, start: false }))];
  const max = Math.max(...levels.map((l) => l.v), 1e-12);
  return (
    <span className="flex h-9 shrink-0 items-end gap-[3px]" aria-hidden>
      {levels.map((l, i) =>
        l.v <= 0 ? (
          <span key={i} className="h-full w-2 rounded-sm border border-dashed border-red-400/60" />
        ) : (
          <span key={i} className={`w-2 rounded-sm ${l.start ? "bg-muted-foreground/40" : up ? "bg-emerald-400" : "bg-red-400"}`} style={{ height: `${Math.max(8, (l.v / max) * 100)}%` }} />
        ),
      )}
    </span>
  );
}

function MoveCard({ p, note, testId, portfolio, now }: { p: PositionMoves; note?: string; testId: string; portfolio: "sigil" | "astekz"; now?: PositionNow }) {
  const [opened, setOpened] = useState(false);
  const up = p.state === "building";
  const avgEntry = now?.avgEntry ?? p.avgEntry;
  const whole = now?.avgEntry != null || p.entryWhole;
  const priceNow = p.state === "closed" ? null : (now?.price ?? null);
  const since = avgEntry != null && priceNow != null && avgEntry > 0 ? (priceNow / avgEntry - 1) * 100 : null;
  const exitVs = avgEntry != null && p.avgExit != null && avgEntry > 0 ? (p.avgExit / avgEntry - 1) * 100 : null;
  const badge = p.state === "closed" ? "closed" : up ? (p.fresh ? "new" : "adding") : "trimming";
  const headline =
    p.state === "closed" ? "Out" : p.runPct == null ? (p.valueUsd != null ? fmtAmount(p.valueUsd, 0) : "New") : up ? pct(p.runPct) : `${Math.round(p.runPct)}% sold`;
  return (
    <li className="rounded-md border border-border/60 bg-secondary/20 px-2.5 py-2" data-testid={`${testId}-${p.symbol}`}>
      <details onToggle={(e) => setOpened((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="flex cursor-pointer select-none items-center gap-2.5 [&::-webkit-details-marker]:hidden">
          <StepBars p={p} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-1.5">
              <span className="truncate text-sm font-semibold">{p.symbol}</span>
              <span className={`shrink-0 rounded px-1 text-[10px] font-semibold uppercase ${up ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"}`}>{badge}</span>
              <span className={`ml-auto shrink-0 font-mono text-xs font-semibold ${up ? "text-emerald-400" : "text-red-400"}`}>{headline}</span>
            </span>
            <span className="block truncate text-[11px] text-muted-foreground">
              {p.name}
              {note ? ` · ${note}` : ""}
            </span>
            <span className="block text-[11px] leading-snug text-foreground/90">{howText(p)}</span>
            {(avgEntry != null || p.avgExit != null) && (
              <span className="block font-mono text-[11px]" data-testid={`${testId}-${p.symbol}-entry`}>
                {avgEntry != null && (
                  <span className="text-muted-foreground">
                    {whole ? "avg entry" : "avg of adds"} <span className="text-foreground">{price(avgEntry)}</span>
                  </span>
                )}
                {priceNow != null && (
                  <span className="text-muted-foreground">
                    {" "}
                    · now <span className="text-foreground">{price(priceNow)}</span>
                    {since != null && <span className={`font-semibold ${tone(since)}`}> {pct(since)}</span>}
                  </span>
                )}
                {!up && p.avgExit != null && (
                  <span className="text-muted-foreground">
                    {avgEntry != null || priceNow != null ? " · " : ""}sold at <span className="text-foreground">{price(p.avgExit)}</span>
                    {exitVs != null && <span className={`font-semibold ${tone(exitVs)}`}> {pct(exitVs)}</span>}
                  </span>
                )}
              </span>
            )}
            <span className="block font-mono text-[10px] text-muted-foreground">
              {p.firstDate === p.lastDate ? day(p.lastDate) : `${day(p.firstDate)} → ${day(p.lastDate)}`}
              {p.valueUsd != null && p.runPct != null ? ` · ${p.state === "closed" ? "was " : ""}${fmtAmount(p.valueUsd, 0)}` : ""}
            </span>
          </span>
        </summary>
        {opened && <PositionChart portfolio={portfolio} p={p} avgEntry={avgEntry} />}
        <ol className="mt-2 space-y-0.5 border-t border-border/50 pt-1.5 font-mono text-[11px]">
          {p.steps.map((s, i) => (
            <li key={i} className="flex items-baseline gap-2">
              <span className="w-12 shrink-0 text-muted-foreground">{day(s.date)}</span>
              <span className={`w-14 shrink-0 ${s.kind === "open" || s.kind === "add" ? "text-emerald-400" : "text-red-400"}`}>{STEP_WORD[s.kind]}</span>
              <span className="min-w-0 flex-1 truncate">
                {s.kind === "open" ? amount(s.to) : s.kind === "close" ? `${amount(s.from)} → 0` : `${amount(s.from)} → ${amount(s.to)}`}
                {s.kind === "add" || s.kind === "trim" ? <span className="text-muted-foreground"> ({pct(s.pct)})</span> : null}
              </span>
              {s.price != null && <span className="hidden shrink-0 text-muted-foreground sm:inline">@ {price(s.price)}</span>}
              {s.valueUsd != null && <span className="shrink-0 text-muted-foreground">{fmtAmount(s.valueUsd, 0)}</span>}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}

/** A position under this share of the whole portfolio is small: shown only when asked for. */
const SMALL_SHARE = 0.0025;
/** How many cards a column shows before the rest are asked for. */
const FIRST = 8;

export function MovesBoard({
  updates,
  noteFor,
  testId,
  empty,
  totalUsd = null,
  portfolio,
  nowFor,
}: {
  /** Which portfolio the positions are in: what a card's chart is asked for under. */
  portfolio: "sigil" | "astekz";
  /** A position's price now, and the portfolio's own average cost where it has one. */
  nowFor?: (p: PositionMoves) => PositionNow | undefined;
  updates: MoveUpdate[];
  noteFor?: (p: PositionMoves) => string | undefined;
  testId: string;
  empty: string;
  /** What the whole portfolio is worth, so the positions too small to matter can be set aside. */
  totalUsd?: number | null;
}) {
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30");
  const [small, setSmall] = useState(false);
  const [more, setMore] = useState<{ up: boolean; down: boolean }>({ up: false, down: false });
  const all = useMemo(() => positionMoves(updates), [updates]);
  // Measured back from the latest update, not from today: a portfolio read a week ago still shows its last month.
  const latest = useMemo(() => updates.reduce((m, u) => (u.date > m ? u.date : m), ""), [updates]);
  const shown = useMemo(() => {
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
  const smallCount = shown.filter(isSmall).length;
  const visible = small ? shown : shown.filter((p) => !isSmall(p));
  const building = visible.filter((p) => p.state === "building");
  const exiting = visible.filter((p) => p.state !== "building");
  const closed = exiting.filter((p) => p.state === "closed").length;
  const fresh = building.filter((p) => p.fresh).length;

  const column = (title: string, list: PositionMoves[], up: boolean, none: string, sub: string) => (
    <div className="min-w-0" data-testid={`${testId}-${up ? "building" : "exiting"}`}>
      <p className={`mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${up ? "text-emerald-400" : "text-red-400"}`}>
        {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
        {title} <span className="font-mono">{list.length}</span>
        {list.length > 0 && <span className="font-normal normal-case tracking-normal text-muted-foreground">· {sub}</span>}
      </p>
      {list.length ? (
        <>
          <ul className="space-y-1.5">
            {(more[up ? "up" : "down"] ? list : list.slice(0, FIRST)).map((p) => (
              <MoveCard key={p.key} p={p} note={noteFor?.(p)} testId={`${testId}-card`} portfolio={portfolio} now={nowFor?.(p)} />
            ))}
          </ul>
          {list.length > FIRST && (
            <button
              type="button"
              className="mt-1.5 w-full rounded-md border border-border/60 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setMore((m) => ({ ...m, [up ? "up" : "down"]: !m[up ? "up" : "down"] }))}
              data-testid={`${testId}-${up ? "building" : "exiting"}-more`}
            >
              {more[up ? "up" : "down"] ? "Show fewer" : `Show all ${list.length}`}
            </button>
          )}
        </>
      ) : (
        <p className="rounded-md border border-dashed border-border/60 px-2.5 py-3 text-xs text-muted-foreground">{none}</p>
      )}
    </div>
  );

  return (
    <Card className="border-card-border bg-card p-3 sm:p-4" data-testid={testId}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Positions in motion</p>
        <span className="text-[11px] text-muted-foreground">by amount held, not price{latest ? ` · up to ${day(latest)}` : ""}</span>
        <span className="ml-auto flex gap-1" role="group" aria-label="Period">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              aria-pressed={range === r.id}
              className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${range === r.id ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
              data-testid={`${testId}-range-${r.id}`}
            >
              {r.label}
            </button>
          ))}
        </span>
      </div>
      {all.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {column("Building", building, true, "Nothing opened or added to in this period.", `${fresh} new`)}
          {column("Exiting", exiting, false, "Nothing cut or closed in this period.", `${closed} closed`)}
        </div>
      )}
      <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
        <span>Each bar is the amount held after a step. Click a card for its chart, with every buy and sell marked.</span>
        {smallCount > 0 && (
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setSmall((v) => !v)} data-testid={`${testId}-small`}>
            {small ? `Hide the ${smallCount} small ones` : `${smallCount} under ${(SMALL_SHARE * 100).toFixed(2)}% of the portfolio hidden. Show them`}
          </button>
        )}
      </p>
    </Card>
  );
}
