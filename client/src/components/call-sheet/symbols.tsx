import { AuditButton } from "./audit";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
const CoachChart = lazy(() => import("@/components/coach-chart"));
import { CARRY_DAYS, INST_NAME, coachName, allLevels, board, consensus, dayDiff, fmtCallPrice, isUntracked, lastPrice, levelOutcome, sortInstruments, type BoardRow, type CallCtx, type Consensus } from "@shared/call-sheet-view";
import { SYMBOL_GROUPS, consensusShort, defaultCoach, rowsFor, symbolGroup, symbolLadder } from "@shared/call-sheet-desk";
import type { CallSheet, CallVideo } from "@/lib/call-sheet";
import CallChart from "./call-chart";
import { coachColor } from "@/lib/call-sheet";
import { downColor, upColor } from "@/lib/chart-theme";
import { parseDrawings, toChartDrawings } from "@shared/call-sheet-drawings";
import { BiasBadge, CARD, CHIP, CallLink, CoachTag, CopyForTv, LABEL, TerminalLink, LevelLadder, MINI, Plan, biasTone, chartLevels, fmtDay } from "./bits";
import { OlderToggle, TradeBrief, type CallPage } from "./chrome";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a symbol, a coach, a trade. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
  /** The page's own state: the day shown, what is new. Given to the desk and the symbols. */
  page?: CallPage;
}

const CONS_TONE = (c: Consensus): string => biasTone(c.cls);

/** The last two days of a symbol's price as a line, with no figures: the shape, to see at a glance where it has been going. */
function Spark({ ctx, k }: { ctx: CallCtx; k: string }) {
  const cd = ctx.candles[k];
  const pts = useMemo(() => {
    if (!cd?.c?.length) return null;
    const end = cd.t[cd.t.length - 1];
    const from = cd.t.findIndex((t) => t >= end - 2 * 86400);
    const c = cd.c.slice(Math.max(0, from));
    if (c.length < 8) return null;
    const lo = Math.min(...c);
    const hi = Math.max(...c);
    const span = hi - lo || 1;
    return { d: c.map((v, i) => `${i ? "L" : "M"}${((i / (c.length - 1)) * 100).toFixed(2)},${(28 - ((v - lo) / span) * 26 - 1).toFixed(2)}`).join(""), up: c[c.length - 1] >= c[0] };
  }, [cd]);
  if (!pts) return <span className="h-7 w-full" aria-hidden />;
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="h-7 w-full" aria-label={`${k}, last two days ${pts.up ? "up" : "down"}`} role="img">
      <path d={pts.d} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className={pts.up ? "stroke-bull" : "stroke-bear"} />
    </svg>
  );
}

/** Every symbol with a live call, in four groups: who agrees, whether a trade is open, whether a level is being tested. No prices: each tile opens the symbol's chart. */
function Overview({ ctx, by, keys, page, older, go }: { ctx: CallCtx; by: Record<string, BoardRow[]>; keys: string[]; page?: CallPage; older: number; go: SectionProps["go"] }) {
  const tile = (k: string) => {
    const rows = by[k];
    const cons = consensus(rows);
    const testing = allLevels(rows).some((l) => levelOutcome(l, k, l.lvAt, ctx.candles)?.status === "testing");
    const open = ctx.trades.filter((t) => t.instrument === k && t.status === "open" && !ctx.hidden.has(t.source) && !isUntracked(ctx, t)).length;
    const name = INST_NAME[k] ? INST_NAME[k].replace(/^.*· /, "") : "";
    return (
      <button key={k} type="button" onClick={() => go("symbols", k)} className={`${CARD} flex flex-col items-start gap-1 text-left hover:border-primary/60`} data-testid={`tile-symbol-${k}`}>
        <span className="text-sm font-semibold">{k}</span>
        {name && name !== k && <span className="-mt-1 text-[11px] text-muted-foreground">{name}</span>}
        <Spark ctx={ctx} k={k} />
        <span className={`text-xs font-medium ${CONS_TONE(cons)}`}>{consensusShort(rows, cons)}</span>
        {(open > 0 || testing) && (
          <span className="flex flex-wrap gap-x-2 text-[11px]">
            {open > 0 && (
              <span className="inline-flex items-center gap-1 text-sky-400">
                <i className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                {open} open {open === 1 ? "trade" : "trades"}
              </span>
            )}
            {testing && (
              <span className="inline-flex items-center gap-1 text-amber-500">
                <i className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                Level being tested
              </span>
            )}
          </span>
        )}
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-5" data-testid="calls-symbols-overview">
      {SYMBOL_GROUPS.map((g, i) => {
        const ks = keys.filter((k) => symbolGroup(k) === i);
        if (!ks.length) return null;
        return (
          <div key={g} className="flex flex-col gap-2">
            <span className={LABEL}>{g}</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">{ks.map(tile)}</div>
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">Active in the last 24 hours or with a trade still open. {page && <OlderToggle page={page} older={older} />}</p>
    </div>
  );
}

/* The coach each symbol's chart was last left on ("all" for every coach), kept on this device. */
const PICK_KEY = "edgeline.calls.symbolCoach";
const readPick = (k: string): string | null => {
  try {
    return (JSON.parse(localStorage.getItem(PICK_KEY) ?? "{}") as Record<string, string>)[k] ?? null;
  } catch {
    return null;
  }
};
const keepPick = (k: string, v: string) => {
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(PICK_KEY) ?? "{}"), [k]: v }));
  } catch {
    /* not kept */
  }
};
const when = (iso?: unknown): string => {
  const ms = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ms)) return "";
  const m = Math.max(0, Math.round((Date.now() - ms) / 6e4));
  const rel = m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  return `${new Date(ms).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })} · ${rel}`;
};

/** What one coach said about the symbol, beside their levels: the read, the plan, when and where they said it. */
function CoachBrief({ ctx, row, videos, levels }: { ctx: CallSheet["ctx"]; row: BoardRow; videos: CallVideo[]; levels: number }) {
  const { call, it } = row;
  const posted = when(it.at ?? call.at);
  const video = call.format === "video" || /youtu/.test(String(call.link ?? "")) ? videos.find((v) => (call.link && v.url === call.link) || (v.source === row.src && v.date === call.date)) : undefined;
  const tldr = typeof video?.tldr === "string" ? video.tldr : null;
  const plan = Array.isArray(it.plan) ? it.plan.map(String) : [];
  return (
    <div className="flex flex-col gap-2 rounded-md border-l-2 border-[#ff9800] bg-[#1e222d] p-3" data-testid={`coach-brief-${row.src}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CoachTag ctx={ctx} id={row.src} />
        <BiasBadge bias={it.bias} />
        <span className="text-[11px] text-muted-foreground">
          {posted || fmtDay(call.date)}
          {row.stale ? ` · from ${fmtDay(call.date)}` : ""} · {levels} {levels === 1 ? "level" : "levels"}
        </span>
        <span className="ml-auto">
          <CallLink link={call.link} format={call.format} />
        </span>
      </div>
      {typeof call.headline === "string" && call.headline && <p className="text-sm font-medium leading-snug">{call.headline}</p>}
      <Plan context={it.context} plan={plan} lead={it.lead} />
      <AuditButton call id={call.id} instrument={it.instrument} />
      {tldr && (
        <p className="text-xs leading-relaxed">
          <span className={`${LABEL} mr-1`}>Video</span>
          {tldr}
        </p>
      )}
    </div>
  );
}

/** One symbol: its chart with every coach's levels, the same levels as a ladder beside it, what each coach says, and their trades on it. */
function SymbolPage({ sheet, k, rows, keys, day, showPrice, page, go }: { sheet: CallSheet; k: string; rows: BoardRow[]; keys: string[]; day: string; showPrice: boolean; page?: CallPage; go: SectionProps["go"] }) {
  const { ctx } = sheet;
  // One coach at a time by default: the one last picked on this symbol, else whoever spoke about it last. "all" shows everyone.
  const [only, setOnlyState] = useState<string | null>(() => readPick(k));
  const [allLv, setAllLv] = useState(false);
  useEffect(() => {
    setOnlyState(readPick(k));
    setAllLv(false);
  }, [k]);
  const setOnly = (v: string | null) => {
    setOnlyState(v ?? "all");
    keepPick(k, v ?? "all");
  };
  const cd = ctx.candles[k];
  const hasChart = !!cd?.t?.length;
  const last = showPrice ? lastPrice(ctx.candles, k) : null;
  const cons = consensus(rows);
  const sources = useMemo(() => symbolLadder(rows, k, null).sources, [rows, k]);
  const pick = only === "all" ? null : defaultCoach(rows, sources, only);
  const ladder = useMemo(() => symbolLadder(rows, k, pick), [rows, k, pick]);
  const drawn = useMemo(() => chartLevels(ctx, k, ladder.levels, { single: !!pick }), [ctx, k, ladder, pick]);
  // What the coaches drew on their own charts of this symbol: the picked one's, or everyone's on their latest call.
  const drawings = useMemo(() => rows.filter((r) => !pick || r.src === pick).flatMap((r) => toChartDrawings(parseDrawings(r.it.drawings), coachColor(ctx, r.src), upColor(), downColor())), [rows, pick, ctx.sources]);
  // With the Terminal, its chart: one chart everywhere, on the same cached bars.
  const terminal = useQuery<{ terminal?: boolean }>({ queryKey: ["/api/session"] }).data?.terminal === true;
  const pickRow = pick ? rows.find((r) => r.src === pick) : undefined;
  const perCoach = useMemo(() => {
    const n: Record<string, number> = {};
    rows.forEach((r) => (n[r.src] = r.levels.filter((l) => typeof l.price === "number").length));
    return n;
  }, [rows]);
  const trades = ctx.trades.filter((t) => t.instrument === k && !ctx.hidden.has(t.source) && (t.status === "open" || dayDiff(day, t.date ?? day) <= CARRY_DAYS)).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  return (
    <div className="flex flex-col gap-4" data-testid={`calls-symbol-${k}`}>
      <nav className="flex flex-wrap gap-1" aria-label="Symbols">
        <button type="button" className={CHIP} onClick={() => go("symbols")} data-testid="button-symbols-back">
          ← All
        </button>
        {keys.map((x) => (
          <button key={x} type="button" className={CHIP} aria-pressed={x === k} onClick={() => go("symbols", x)}>
            {x}
          </button>
        ))}
      </nav>
      <section className={`${CARD} flex flex-col gap-3`}>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-base font-semibold">{INST_NAME[k] ?? k}</h2>
          <span className={`text-xs font-medium ${CONS_TONE(cons)}`}>{cons.txt}</span>
          <span className="ml-auto">
            <CopyForTv ctx={ctx} symbol={k} levels={ladder.levels} trades={trades.filter((t) => !pick || t.source === pick)} title={pick ? coachName(ctx, pick) : "all coaches"} />
            <TerminalLink symbol={k} />
          </span>
        </div>
        {ladder.sources.length > 1 && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Show levels from">
            <span className={`${LABEL} mr-1`}>Levels from</span>
            <button type="button" className={CHIP} aria-pressed={!pick} onClick={() => setOnly(null)}>
              All coaches
            </button>
            {ladder.sources.map((s) => (
              <button key={s} type="button" className={CHIP} aria-pressed={pick === s} onClick={() => setOnly(s)} data-testid={`button-levels-${s}`}>
                <CoachTag ctx={ctx} id={s} />
                <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{perCoach[s] ?? 0}</span>
              </button>
            ))}
          </div>
        )}
        {pickRow && <CoachBrief ctx={ctx} row={pickRow} videos={sheet.data?.videos ?? []} levels={ladder.levels.length} />}
        {!pick && ladder.sources.length > 1 && <p className="text-[11px] text-muted-foreground">Every coach's levels, each in their own colour. Pick a coach to see their read and plan beside their levels.</p>}
        <div className="grid gap-4 2xl:grid-cols-[3fr_2fr]">
          {terminal ? (
            <Suspense fallback={<div className="h-[460px] animate-pulse rounded-md bg-secondary/30" />}>
              <CoachChart instrument={k} coach={pick} height={460} />
            </Suspense>
          ) : (
            <CallChart symbol={k} candles={cd} levels={drawn.levels} marks={drawn.marks} height={460} drawings={drawings} slot="symbol" />
          )}
          <div className="flex min-w-0 flex-col gap-2">
            {!ladder.levels.length ? (
              <p className="text-xs text-muted-foreground">No prices given for this symbol.</p>
            ) : hasChart ? (
              <>
                <LevelLadder ctx={ctx} k={k} levels={ladder.levels} last={last} all={allLv} tag={!pick} />
                {last != null && ladder.levels.length > 8 && (
                  <button type="button" className={`${MINI} self-start`} onClick={() => setAllLv(!allLv)}>
                    {allLv ? "Show only the nearest levels" : `Show all ${ladder.levels.length} levels`}
                  </button>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {ladder.levels.length} {ladder.levels.length === 1 ? "level was" : "levels were"} called on {k}. They are shown once there is a price chart to put them on.
              </p>
            )}
            {hasChart && ladder.agree.length > 0 && <p className="text-xs font-medium text-amber-500">Coaches line up near {ladder.agree.map(([a, b]) => `${fmtCallPrice(a, k)}–${fmtCallPrice(b, k)}`).join(", ")}</p>}
            {ladder.noPrice.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Without a price:{" "}
                {ladder.noPrice.map((l, i) => (
                  <span key={i}>
                    {i ? "; " : ""}
                    {sheet.ctx.sources[l.src]?.name ?? l.src}: {l.label}
                  </span>
                ))}
              </p>
            )}
          </div>
        </div>
      </section>
      {rows.length ? (
        <section className={`${CARD} flex flex-col gap-3`}>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="text-base font-semibold">What each coach says</h2>
            <p className="text-xs text-muted-foreground">
              {rows.length} {rows.length === 1 ? "coach" : "coaches"}
              {rows.some((r) => !r.fresh) ? " · includes older calls" : ""}
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {rows.map((r) => {
              const long = Array.isArray(r.it.plan) ? r.it.plan.length > 0 : false;
              const ctxText = String(r.it.context ?? "");
              return (
                <div key={r.src} className="flex flex-col gap-1.5 rounded-md border border-border/70 p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <CoachTag ctx={ctx} id={r.src} />
                    <BiasBadge bias={r.it.bias} />
                    {r.stale && <span className="text-[11px] text-muted-foreground">{fmtDay(r.call.date)}</span>}
                  </div>
                  {(long || ctxText) && <Plan context={r.it.context} plan={r.it.plan} lead={r.it.lead} />}
                  <AuditButton call id={r.call.id} instrument={r.it.instrument} />
                  <CallLink link={r.call.link} format={r.call.format} />
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <p className="text-xs text-muted-foreground">No coach has a stored call on {k}. Only the price chart is shown.</p>
      )}
      {trades.length > 0 && (
        <section className={`${CARD} flex flex-col gap-2`}>
          <h2 className="text-base font-semibold">Coach trades on {k}</h2>
          {trades.map((t) => (
            <div key={t.id} className="flex flex-col gap-1 border-b border-border/60 pb-2 last:border-0 last:pb-0">
              <CoachTag ctx={ctx} id={t.source} />
              <TradeBrief ctx={ctx} t={t} go={go} isNew={!!page?.newTrades.has(t.id)} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/** The Symbols tab: every symbol with a live call, or one symbol in full. */
export default function SymbolsSection({ sheet, arg, go, page }: SectionProps) {
  const { ctx } = sheet;
  const day = page?.day ?? "";
  const showOld = page?.showOld ?? false;
  const b = useMemo(() => board(ctx, day, showOld), [ctx, day, showOld]);
  const keys = useMemo(() => sortInstruments(Object.keys(b.by)), [b]);
  const k = arg ? arg.toUpperCase() : null;
  const own = useMemo(() => (k && !b.by[k] ? rowsFor(ctx, day, k) : null), [k, b, ctx, day]);
  if (!day) return <p className="py-10 text-center text-sm text-muted-foreground">No calls yet. They appear here once the morning run has read the coaches.</p>;
  if (k) {
    const rows = b.by[k] ?? own ?? [];
    if (rows.length || ctx.candles[k]) return <SymbolPage sheet={sheet} k={k} rows={rows} keys={keys.includes(k) ? keys : [...keys, k]} day={day} showPrice={!!page?.isLatest || !!ctx.candles[k]} page={page} go={go} />;
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-amber-500">
          Nothing stored for “{k}” yet: no coach call and no price data.{" "}
          <button type="button" className={MINI} onClick={() => go("symbols")}>
            Clear
          </button>
        </p>
        {keys.length > 0 && <Overview ctx={ctx} by={b.by} keys={keys} page={page} older={b.older} go={go} />}
      </div>
    );
  }
  if (!keys.length)
    return (
      <div className="space-y-2 py-10 text-center">
        <h2 className="text-base font-medium">Nothing active</h2>
        <p className="text-sm text-muted-foreground">No calls in the last 24 hours and no open trades. {page && <OlderToggle page={page} older={b.older} />}</p>
      </div>
    );
  return <Overview ctx={ctx} by={b.by} keys={keys} page={page} older={b.older} go={go} />;
}
