import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTrades } from "@/lib/data";
import type { MoveOutcome, RecordLine } from "@shared/followed-series";
import { tickerOf } from "@shared/position-moves";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { fmtAmount } from "@shared/metrics";
import { howText, positionMoves, type MoveStep, type MoveUpdate, type PositionMoves } from "@shared/position-moves";
import { useLayout } from "@/lib/layout";
import { MovesTable } from "./moves-table";

/**
 * What a followed portfolio is doing with its positions, as two columns:
 * the ones it is building and the ones it is leaving. Each card draws the
 * amount held after every step of the run as a bar, so the shape says how:
 * a staircase up is scaling in, one down to an empty slot is a staged
 * exit, a single bar to nothing is a position dumped in one go.
 */
// The candles need the charting library, which only an opened card asks for.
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
/** A market price, as the holdings tables print one: two decimals from a dollar up, four significant figures below. */
const price = (n: number) => (n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
/*
 * Two pairs of colours, kept apart: green and red say whether price went up or down;
 * blue and orange say what the portfolio did (built or left). A position they are
 * building that is under water is blue with a red figure, and reads as both.
 */
const tone = (n: number) => (n >= 0 ? "text-gain" : "text-loss");

export interface PositionNow {
  /** What it trades at now, when the portfolio still holds it. */
  price: number | null;
  /** The portfolio's own average cost, where it publishes one: better than one worked out from the days changes were seen. */
  avgEntry?: number | null;
  /** Its share of the whole portfolio in the latest update, in percent. */
  weight?: number | null;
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
          <span key={i} className="h-full w-2 rounded-sm border border-dashed border-orange-400/60" />
        ) : (
          <span key={i} className={`w-2 rounded-sm ${l.start ? "bg-muted-foreground/40" : up ? "bg-sky-400" : "bg-orange-400"}`} style={{ height: `${Math.max(8, (l.v / max) * 100)}%` }} />
        ),
      )}
    </span>
  );
}

const share = (w: number) => (w === 0 ? "0%" : w < 0.1 ? "<0.1%" : w < 10 ? `${w.toFixed(1)}%` : `${Math.round(w)}%`);
/** "0.1% → 0.3%": the share before the run and now; the latest holding's share where known, else the last move's. */
function weightLine(p: PositionMoves, now?: PositionNow): string | null {
  const to = p.state === "closed" ? 0 : (now?.weight ?? p.weightTo);
  if (to == null) return null;
  return p.weightFrom == null || (p.fresh && p.state !== "closed") ? (p.fresh ? `new · ${share(to)}` : share(to)) : `${share(p.weightFrom)} → ${share(to)}`;
}

function MoveCard({ p, note, testId, portfolio, now, mine }: { p: PositionMoves; note?: string; testId: string; portfolio: "sigil" | "astekz"; now?: PositionNow; mine?: string }) {
  const [opened, setOpened] = useState(false);
  const up = p.state === "building";
  const avgEntry = now?.avgEntry ?? p.avgEntry;
  const whole = now?.avgEntry != null || p.entryWhole;
  const priceNow = p.state === "closed" ? null : (now?.price ?? null);
  const since = avgEntry != null && priceNow != null && avgEntry > 0 ? (priceNow / avgEntry - 1) * 100 : null;
  const exitVs = avgEntry != null && p.avgExit != null && avgEntry > 0 ? (p.avgExit / avgEntry - 1) * 100 : null;
  // Against their latest buy as well: an add near the top shows here first.
  const lastBuy = [...p.steps].reverse().find((s) => (s.kind === "open" || s.kind === "add") && s.price != null && s.price > 0);
  const sinceLast = lastBuy && priceNow != null && p.steps.filter((s) => s.kind === "open" || s.kind === "add").length > 1 ? (priceNow / (lastBuy.price as number) - 1) * 100 : null;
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
              <span className="truncate text-sm font-semibold"><SymbolIcon symbol={p.symbol} size={14} />{p.symbol}</span>
              <span className={`shrink-0 rounded px-1 text-[11px] font-semibold uppercase ${up ? "bg-sky-500/15 text-sky-400" : "bg-orange-500/15 text-orange-400"}`}>{badge}</span>
              {mine && (
                <span className="shrink-0 rounded bg-sky-500/15 px-1 text-[11px] font-semibold uppercase text-sky-400" title={`You have an open ${mine} in a market with this ticker in your journal.`} data-testid={`${testId}-${p.symbol}-mine`}>
                  you: {mine}
                </span>
              )}
              <span className={`ml-auto shrink-0 font-mono text-xs font-semibold ${up ? "text-sky-400" : "text-orange-400"}`}>{headline}</span>
            </span>
            <span className="block truncate text-[12px] text-muted-foreground">
              {p.name}
              {note ? ` · ${note}` : ""}
            </span>
            <span className="block text-[12px] leading-snug text-foreground/90">{howText(p)}</span>
            {/* How big it is in the whole portfolio, before the run and now: a tripled position can still be a sliver. */}
            {weightLine(p, now) && (
              <span className="block font-mono text-[12px]" data-testid={`${testId}-${p.symbol}-weight`} title="Share of the whole portfolio, before these moves and now">
                {weightLine(p, now)}
                <span className="text-muted-foreground"> of the portfolio</span>
              </span>
            )}
            {/* No price on the card: a level without its chart is a number to misread. The card says how far price is from their average, and the chart it opens has the prices. */}
            {(since != null || sinceLast != null || exitVs != null) && (
              <span className="block font-mono text-[12px] text-muted-foreground" data-testid={`${testId}-${p.symbol}-entry`}>
                {since != null && (
                  <span title={`Since their ${whole ? "average entry" : "average add"}, at the price in the portfolio's latest update (it may be days old; the chart has today's)`}>
                    <span className={`font-semibold ${tone(since)}`}>{pct(since)}</span>
                  </span>
                )}
                {sinceLast != null && (
                  <span title={`Since their latest buy, ${day(lastBuy!.date)}`}>
                    {" · "}last buy <span className={`font-semibold ${tone(sinceLast)}`}>{pct(sinceLast)}</span>
                  </span>
                )}
                {!up && exitVs != null && (
                  <span title="Their average sale against their average entry">
                    {since != null || sinceLast != null ? " · " : ""}sold <span className={`font-semibold ${tone(exitVs)}`}>{pct(exitVs)}</span>
                  </span>
                )}
              </span>
            )}
            <span className="block font-mono text-[11px] text-muted-foreground">
              {p.firstDate === p.lastDate ? day(p.lastDate) : `${day(p.firstDate)} → ${day(p.lastDate)}`}
              {p.valueUsd != null && p.runPct != null ? ` · ${p.state === "closed" ? "was " : ""}${fmtAmount(p.valueUsd, 0)}` : ""}
            </span>
          </span>
        </summary>
        {opened && (
          <Suspense fallback={<p className="py-6 text-center text-[12px] text-muted-foreground">Loading the chart…</p>}>
            <PositionChart portfolio={portfolio} p={p} avgEntry={avgEntry} />
          </Suspense>
        )}
        <ol className="mt-2 space-y-0.5 border-t border-border/50 pt-1.5 font-mono text-[12px]">
          {p.steps.map((s, i) => (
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
      </details>
    </li>
  );
}

/** A position under this share of the whole portfolio is small: shown only when asked for. */
const SMALL_SHARE = 0.0025;
/** How many cards a column shows before the rest are asked for. */
const FIRST = 8;

/** The board in the layout being worn: a table with the selected row's chart under V3, the two columns of cards under V2. */
export function MovesBoard(props: Parameters<typeof MovesCards>[0]) {
  const { version } = useLayout();
  return version !== "v2" ? <MovesTable {...props} /> : <MovesCards {...props} />;
}

function MovesCards({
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
  // The owner's own open trades, by ticker: where a position here is also one of theirs, the card says so.
  const { data: trades } = useTrades();
  const mineBy = useMemo(() => {
    const by = new Map<string, string>();
    for (const t of trades ?? []) if (t.status === "open") by.set(tickerOf(t.symbol), t.direction === "short" ? "short" : "long");
    return by;
  }, [trades]);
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
      <p className={`mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider ${up ? "text-sky-400" : "text-orange-400"}`}>
        {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
        {title} <span className="font-mono">{list.length}</span>
        {list.length > 0 && <span className="font-normal normal-case tracking-normal text-muted-foreground">· {sub}</span>}
      </p>
      {list.length ? (
        <>
          <ul className="space-y-1.5">
            {(more[up ? "up" : "down"] ? list : list.slice(0, FIRST)).map((p) => (
              <MoveCard key={p.key} p={p} note={noteFor?.(p)} testId={`${testId}-card`} portfolio={portfolio} now={nowFor?.(p)} mine={mineBy.get(p.symbol.toUpperCase())} />
            ))}
          </ul>
          {list.length > FIRST && (
            <button
              type="button"
              className="mt-1.5 w-full rounded-md border border-border/60 py-1.5 text-[12px] text-muted-foreground hover:text-foreground"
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
        <p className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Positions in motion</p>
        <span className="text-[12px] text-muted-foreground">by amount held, not price{latest ? ` · up to ${day(latest)}` : ""}</span>
        <span className="ml-auto flex gap-1" role="group" aria-label="Period">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              aria-pressed={range === r.id}
              className={`rounded-md border px-2 py-0.5 text-[12px] transition-colors ${range === r.id ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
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
      <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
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

/* ------------------------------ did their moves pay ------------------------------ */

interface FollowedRecordBody {
  positions: number;
  buys: { d7: RecordLine; d30: RecordLine; now: RecordLine };
  sells: { d7: RecordLine; d30: RecordLine; now: RecordLine };
  outcomes: MoveOutcome[];
}

/**
 * Whether following a portfolio's moves would have paid: how often the
 * price was higher after it bought and lower after it sold, a week on, a
 * month on and to today. Measured from the price on the day each move was
 * seen, which is the price someone following it would have had.
 */
export function FollowedRecord({ portfolio }: { portfolio: "sigil" | "astekz" }) {
  const q = useQuery<FollowedRecordBody>({
    queryKey: ["/api/followed/record", portfolio],
    queryFn: async () => {
      const r = await fetch(`/api/followed/record?portfolio=${portfolio}`, { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    staleTime: 30 * 60_000,
    retry: false,
  });
  const [all, setAll] = useState(false);
  const d = q.data;
  const cell = (line: RecordLine, side: "buy" | "sell") => {
    if (line.n === 0) return <span className="text-muted-foreground">too soon</span>;
    const share = (line.right / line.n) * 100;
    // For a sale the good outcome is a lower price, so the median is turned round for the colour.
    const good = side === "buy" ? (line.median ?? 0) >= 0 : (line.median ?? 0) <= 0;
    return (
      <span>
        <span className={`font-mono font-semibold ${share >= 50 ? "text-gain" : "text-loss"}`}>{Math.round(share)}%</span>
        <span className="text-muted-foreground">
          {" "}
          ({line.right} of {line.n}) · median <span className={good ? "text-gain" : "text-loss"}>{pct(line.median)}</span>
        </span>
      </span>
    );
  };
  const row = (label: string, asks: string, r: FollowedRecordBody["buys"], side: "buy" | "sell") => (
    <tr className="border-t border-border/50">
      <td className="py-1.5 pr-2 align-top">
        <span className={`font-semibold ${side === "buy" ? "text-sky-400" : "text-orange-400"}`}>{label}</span>
        <span className="block text-[11px] text-muted-foreground">{asks}</span>
      </td>
      <td className="px-1 py-1.5 align-top">{cell(r.d7, side)}</td>
      <td className="px-1 py-1.5 align-top">{cell(r.d30, side)}</td>
      <td className="px-1 py-1.5 align-top">{cell(r.now, side)}</td>
    </tr>
  );
  return (
    <Card className="border-card-border bg-card p-3 sm:p-4" data-testid={`${portfolio}-record`}>
      <p className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Did their moves pay?</p>
      <p className="mb-2 text-[12px] text-muted-foreground">What the price did after each buy and sale, from the price on the day it was seen: the record of following a day late.</p>
      {q.isLoading ? (
        <p className="py-3 text-xs text-muted-foreground">Reading prices for each position…</p>
      ) : !d || d.outcomes.length === 0 ? (
        <p className="py-1 text-xs text-muted-foreground">Nothing to measure yet: it needs moves with a price, and days gone by since.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-xs">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="pb-1 font-medium">Move</th>
                  <th className="px-1 pb-1 font-medium">7 days on</th>
                  <th className="px-1 pb-1 font-medium">30 days on</th>
                  <th className="px-1 pb-1 font-medium">To today</th>
                </tr>
              </thead>
              <tbody>
                {row("Buys", "share higher afterwards", d.buys, "buy")}
                {row("Sales", "share lower afterwards", d.sells, "sell")}
              </tbody>
            </table>
          </div>
          <details className="mt-2" onToggle={(e) => setAll((e.currentTarget as HTMLDetailsElement).open)}>
            <summary className="cursor-pointer select-none text-[12px] text-muted-foreground hover:text-foreground">
              Every move measured ({d.outcomes.length}, over {d.positions} positions)
            </summary>
            {all && (
              <ul className="mt-1.5 max-h-72 divide-y divide-border/40 overflow-y-auto pr-1 font-mono text-[12px]">
                {d.outcomes.map((o, i) => {
                  const v = o.pct30 ?? o.pct7 ?? o.pctNow;
                  const right = v == null ? null : o.side === "buy" ? v > 0 : v < 0;
                  return (
                    <li key={i} className="flex items-baseline gap-2 py-1">
                      <span className="w-12 shrink-0 text-muted-foreground">{day(o.date)}</span>
                      <span className={`w-9 shrink-0 ${o.side === "buy" ? "text-sky-400" : "text-orange-400"}`}>{o.side === "buy" ? "buy" : "sale"}</span>
                      <span className="min-w-0 flex-1 truncate font-sans font-semibold"><SymbolIcon symbol={o.symbol} size={14} />{o.symbol}</span>
                      <span className="hidden shrink-0 text-muted-foreground sm:inline">7d {o.pct7 == null ? "—" : pct(o.pct7)}</span>
                      <span className="hidden shrink-0 text-muted-foreground sm:inline">30d {o.pct30 == null ? "—" : pct(o.pct30)}</span>
                      <span className={`w-16 shrink-0 text-right ${right == null ? "text-muted-foreground" : right ? "text-gain" : "text-loss"}`}>{o.pctNow == null ? "—" : pct(o.pctNow)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
          <p className="mt-2 text-[11px] text-muted-foreground">Positions that were at least 0.25% of the portfolio, the largest 40, over the last 120 days. Stablecoins and cash are left out. A small sample is not a track record.</p>
        </>
      )}
    </Card>
  );
}
