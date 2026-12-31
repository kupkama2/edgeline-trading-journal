import { coachInterval } from "@shared/coach-interval";
import { tfMs } from "@/lib/timeframes";
import { useChartManager } from "./propr-chart-manager";
import type { ManagedPosition } from "@/lib/propr-position";
import { openingFrame, openingInterval, type PositionFrame } from "@/lib/position-frame";
import { positionFeed } from "@/lib/position-bars";
import { ownLines, type ChartAt } from "@/lib/terminal-trade";
/**
 * The coaches' words beside a chart, and a chart of one market with one coach's levels on it: the Terminal's
 * chart without the order form, for reading a Call Sheet post where it was clicked.
 */
import { memo, Suspense, lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocation } from "wouter";
import { Activity, History, Maximize2 } from "lucide-react";
import { type CallCtx, biasText, fmtCallPrice } from "@shared/call-sheet-view";
import type { ContextLevel } from "@shared/terminal-levels";
import type { ChartDrawing } from "@shared/call-sheet-drawings";
import type { ChartEdit, ChartLevel, ChartMark, ChartPosition } from "@/components/call-sheet/call-chart";
import type { Level, LevelField } from "@/components/chart-levels";
import { Plan } from "@/components/call-sheet/bits";
import { useCoachLevels, type CoachLevels } from "@/lib/coach-levels";
import { drawnByBox } from "@shared/coach-trade-boxes";
import { linkNames, maNow, maRefs, readLine, type MaRef } from "@shared/plan-links";
import { useQueries } from "@tanstack/react-query";
import { candlesQuery } from "@/lib/terminal";
import { readChartLook, readIndicators } from "@/lib/chart-setup";
import { useLiveLiquidations, useTerminalFlow } from "@/lib/terminal-flow";
import { h4Structure } from "@shared/indicators";
import { SHEET_FUTURES, fetchTerminalPage, useHlSymbols, useLiveKlines, useTerminalCandles, type Feed } from "@/lib/terminal";

const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));
export { SHEET_FUTURES };
const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;
const TRADES_ONLY_KEY = "edgeline.coachChart.tradesOnly";
const MINE_KEY = "edgeline.coachChart.mine";
const EARLIER_KEY = "edgeline.coachChart.earlier";
type Tf = (typeof TFS)[number];

/**
 * One market's bars for a Call Sheet chart, from the Terminal's own feeds and cache: the index futures from the
 * sheet's delayed source, what Hyperliquid lists from there, the rest from Binance, and what Binance does not
 * have (a stock, a currency pair) from the sheet's source again. Every chart of a market reads the same bars.
 */
function useSheetBars(sym: string, tf: Tf, binancePair = false) {
  const names = useHlSymbols(true);
  const at = positionFeed(sym, binancePair, names.data, !names.isFetched);
  const first: Feed = at?.feed ?? "binance";
  const asked = at?.symbol ?? null;
  const q1 = useTerminalCandles(asked, tf, first, 60_000, "market", 60_000);
  // Not there at the first answer is enough to look at the other source: no waiting for the tries after it.
  const none = !binancePair && first === "binance" && (q1.isError || (q1.failureCount > 0 && !q1.data) || (q1.isSuccess && !q1.data?.candles?.length));
  const q2 = useTerminalCandles(none ? sym : null, tf, "sheet", 60_000, "market", 60_000);
  const feed: Feed = none ? "sheet" : first;
  const charted = none ? sym : asked;
  const q = none ? q2 : q1;
  const { candles } = useLiveKlines(charted, tf, q.data?.candles ?? [], feed, q.isPlaceholderData);
  return { charted, feed, candles, held: q.isPlaceholderData, loading: q.isLoading || !charted };
}

/**
 * The owner's indicators as set in the Terminal, for a chart of this market: the band, volume, structure MAs,
 * volume profile, VWAP and the flow panes. `tall` is the height the flow panes add.
 */
function useChartSetup(charted: string | null, tf: Tf, feed: Feed, on = true) {
  // Off: the bare chart, none of the owner's indicators and nothing fetched for them.
  const ind = useMemo(() => (on ? readIndicators() : ({} as ReturnType<typeof readIndicators>)), [on]);
  const look = useMemo(readChartLook, []);
  const h4On = ind.ma && ["5m", "15m", "1h"].includes(tf);
  const h4Q = useTerminalCandles(h4On ? charted : null, "4h", feed, 60_000);
  const structure = useMemo(() => (ind.ma ? { h4: h4On && h4Q.data?.candles?.length ? h4Structure(h4Q.data.candles) : null } : null), [ind.ma, h4On, h4Q.data]);
  // The panes under the chart (OI, CVD, positioning) are the Terminal's alone: here only the heat on the chart.
  const flowOn = (ind.liqmap || ind.liqest) && feed !== "sheet";
  const flowQ = useTerminalFlow(flowOn ? charted : null, tf, feed);
  const liqs = useLiveLiquidations(charted, false);
  const flow = useMemo(() => (flowOn ? { data: flowQ.data ?? null, liqs, oi: false, cvd: false, map: ind.liqmap, est: ind.liqest } : null), [flowOn, flowQ.data, liqs, ind, feed]);
  const positioning = null;
  return {
    tall: 0,
    props: { band: ind.band, bandMarkSize: look.markSize, labelAll: look.labelAll, squeeze: ind.squeeze, volume: ind.vol, structure, profile: ind.vp, vwap: ind.vwap, vwapFrom: look.vwapFrom, flow, positioning },
  };
}

const TfBar = ({ tf, setTf, children, original }: { original?: Tf; tf: Tf; setTf: (x: Tf) => void; children?: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-0.5 px-1.5 pt-1 max-sm:[&_button]:min-h-8 max-sm:[&_button]:min-w-8">
    {children}
    <span role="group" aria-label="Chart timeframe" className="ml-auto flex max-w-full flex-wrap items-center gap-0.5">
      {TFS.map((x) => (
        <button key={x} title={original===x ? "Coach’s chart interval" : undefined} type="button" onClick={() => setTf(x)} aria-pressed={tf === x} className={`min-h-7 border-b-2 px-1 py-0.5 font-mono text-xs focus-visible:outline-ring sm:px-1.5 ${tf === x ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          {x === "1d" ? "1D" : x}{x===original && <span className="text-amber-500" aria-label="Coach’s interval"> ·</span>}
        </button>
      ))}
    </span>
  </div>
);

const when = (at: string | null, date: string) =>
  at && Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const BIAS_TONE: Record<string, string> = { bullish: "text-bull", bearish: "text-bear", "two-sided": "text-two", mixed: "text-two" };

/**
 * Under the chart: what each coach said on this market, one line each, and the level that was clicked on the
 * chart with the coach's words on it. A line unfolds the coach's plan and context; the Call Sheet is one click on.
 */
/**
 * What a coach said about the level or trade mark that was clicked on the chart: his words, the price, when, and
 * whether it was written, read off his chart or worked out.
 */
export function LevelCard({ coach, picked, onClose, className = "", style }: { coach: CoachLevels; picked: ContextLevel; onClose: () => void; className?: string; style?: CSSProperties }) {
  const about = picked.about;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // Over a small chart the card lies on its tools: Escape closes it, as it does any menu.
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && close.current();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!about) return null;
  const who = coach.said.find((c) => c.src === picked.src) ?? coach.all.find((c) => c.id === picked.src);
  const how = about.inferred ? "inferred" : about.fromChart ? "from his chart" : null;
  return (
    <div className={`rounded-md border border-primary/40 bg-card/95 p-2 text-xs shadow-lg backdrop-blur ${className}`} style={style} data-testid="terminal-level-picked">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="inline-block h-2 w-2 rounded-full" style={{ background: who?.color ?? picked.color }} />
        <b>{who?.name ?? picked.src}</b>
        <b className="text-sm">{about.label || "Level"}</b>
        <span className="font-mono tabular-nums">
          {fmtCallPrice(picked.price, about.instrument)}
          {picked.priceHigh != null ? ` – ${fmtCallPrice(picked.priceHigh, about.instrument)}` : ""}
        </span>
        {how && <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{how}</span>}
        <span className="text-muted-foreground">{when(about.at, about.date)}</span>
        <button type="button" onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground" aria-label="Close" data-testid="button-level-close">
          ×
        </button>
      </div>
      {about.idea && <p className="mt-1 font-medium leading-snug">{about.idea}</p>}
      {about.note && <p className="mt-1 leading-relaxed text-muted-foreground">{about.note}</p>}
      {!about.idea && !about.note && <p className="mt-1 text-muted-foreground">{about.fromChart ? "Drawn on his chart, no words on it." : "No comment on this level itself."}</p>}
      {about.lead && <p className="mt-1 border-t border-border/40 pt-1 leading-snug text-muted-foreground">{about.lead}</p>}
      {about.link && (
        <a href={about.link} target="_blank" rel="noreferrer" className="mt-1 inline-block font-medium text-primary hover:underline">
          Open the post →
        </a>
      )}
    </div>
  );
}

export const CoachPanel = memo(function CoachPanel({ coach, picked, onClose, solo, onSolo, floating = false, onHoverText }: { coach: CoachLevels; picked: ContextLevel | null; onClose: () => void; solo?: string | null; onSolo?: (src: string | null) => void; /** The card is drawn over the chart, not here. */ floating?: boolean; /** A line of his notes under the pointer, for the chart to show what it names. */ onHoverText?: (text: string | null) => void }) {
  const [, navigate] = useLocation();
  const [open, setOpen] = useState<string | null>(null);
  // A clicked level opens its coach, unless its card is shown over the chart instead.
  useEffect(() => {
    if (picked && !floating) setOpen(picked.src);
  }, [picked, floating]);
  useEffect(() => {
    if (solo) setOpen(solo);
  }, [solo]);
  if (!coach.said.length) return null;
  return (
    <div className="border-t border-border/60 p-2 text-xs" data-testid="terminal-coach-panel">
      {picked && !floating && <LevelCard coach={coach} picked={picked} onClose={onClose} />}
      {coach.said.map((c) => {
        const on = open === c.src;
        return (
          <div key={`${c.src}-${c.instrument}`} className="border-b border-border/40 last:border-b-0">
            <button
              type="button"
              onClick={() => {
                // A coach's line shows him alone on the chart, his levels dated and his trade drawn; again, and everyone is back.
                setOpen(on ? null : c.src);
                onSolo?.(on ? null : c.src);
              }}
              aria-expanded={on}
              aria-pressed={solo === c.src}
              title={solo === c.src ? "Showing this coach alone: click to show everyone" : "Show this coach alone on the chart"}
              className={`flex w-full min-w-0 items-center gap-3 px-1 py-1.5 text-left hover:bg-secondary/50 ${on ? "bg-secondary/50" : ""}`}
              data-testid={`terminal-coach-said-${c.src}`}
            >
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: c.color }} />
              <b className="w-24 shrink-0 truncate">{c.name}</b>
              <span className={`w-16 shrink-0 font-semibold ${BIAS_TONE[c.bias] ?? "text-muted-foreground"}`}>{biasText(c.bias)}</span>
              <span className="min-w-0 flex-1 truncate">{c.lead || c.headline}</span>
              <span className="shrink-0 text-muted-foreground">{when(c.at, c.date)}</span>
            </button>
            {on && (
              <div className="flex flex-col gap-1.5 px-1 pb-2 pt-1">
                <Plan context={c.context} plan={c.plan} lead={c.lead} onHoverText={onHoverText} />
                <span className="flex flex-wrap gap-3">
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => navigate(`/calls/coaches/${encodeURIComponent(c.src)}`)}>
                    Open {c.name} in the Call Sheet →
                  </button>
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => navigate(`/calls/symbols/${encodeURIComponent(c.instrument)}`)}>
                    All coaches on {c.instrument} →
                  </button>
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

/**
 * One market on the Terminal's chart with one coach's levels: each from where it was posted, dated, his boxes
 * shaded, his trade drawn. A level is clicked for his words on it.
 */
/** Where the moving averages his lines name stand now, each read from its own timeframe's bars. */
export function useMaValues(symbol: string | null, feed: Feed, lines: string[]) {
  const refs = useMemo(() => lines.flatMap(maRefs), [lines]);
  const tfs = useMemo(() => Array.from(new Set(refs.map((r) => r.tf))), [refs]);
  const bars = useQueries({ queries: tfs.map((tf) => ({ ...candlesQuery(symbol, tf, feed), enabled: !!symbol, staleTime: 60_000 })) });
  const closes = new Map(tfs.map((tf, i) => [tf, ((bars[i]?.data as { candles?: { c: number }[] } | undefined)?.candles ?? []).map((k) => k.c)]));
  return (r: MaRef) => maNow(closes.get(r.tf) ?? [], r.len, r.kind);
}

export default function CoachChart({
  instrument,
  coach,
  post,
  height = 420,
  lines,
  focus = null,
  pinned = false,
  onHoverLine,
}: {
  instrument: string;
  /** One coach alone, or null for every coach switched on. */
  coach: string | null;
  post?: CallCtx;
  height?: number;
  /** His notes' lines: one that names prices or moving averages is tied to the chart. */
  lines?: string[];
  /** The line under the pointer or clicked: its levels stand out, and its "this, then that" is drawn. */
  focus?: number | null;
  /** The line was clicked: only what it names is on the chart. */
  pinned?: boolean;
  /** The line that names the level under the pointer on the chart. */
  onHoverLine?: (line: number | null) => void;
}) {
  const sym = instrument.toUpperCase();
  const original = coachInterval(post?.calls[0]?.items?.find(i=>i.instrument===instrument)?.chartTimeframe);
  const [tf, setTf] = useState<Tf>(()=>original ?? "15m");
  const { charted, feed, candles, held, loading } = useSheetBars(sym, tf);
  const last = candles.length ? candles[candles.length - 1].c : null;
  const levels = useCoachLevels(charted, last, feed, coach, post);
  const [picked, setPicked] = useState<ContextLevel | null>(null);
  // The coaches' levels and trades alone by default; the owner's own indicators are one click, the Terminal another.
  const [mine, setMine] = useState(() => {
    try {
      return localStorage.getItem(MINE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [, navigate] = useLocation();
  const setup = useChartSetup(charted, tf, feed, !post && mine);
  // Only the levels he trades from (his longs and shorts, his boxes), or every level he marked.
  const [tradesOnly, setTradesOnly] = useState(() => {
    try {
      return localStorage.getItem(TRADES_ONLY_KEY) !== "0";
    } catch {
      return true;
    }
  });
  // A handful of levels: each at full strength, each named.
  // His trades as his position tool draws them: waiting ones side by side past the last candle, the rest from their fill.
  const boxes = levels.trades;
  const waiting = useMemo(() => boxes.waiting.map(({ side, entry, range, stop, target, from }) => ({ side, entry, range, stop, target, from })), [boxes]);
  const past = useMemo(() => boxes.past.map(({ from, to, entry, range, stop, target, stops, tags }) => ({ from, to, entry, range, stop, target, stops, tags })), [boxes]);
  // A trade's entry, stop and target are its box: not drawn again as lines.
  const unboxed = useMemo(() => levels.levels.filter((l) => !(l.trade && drawnByBox(l, [...boxes.waiting, ...boxes.past]))), [levels.levels, boxes]);
  const trading = useMemo(() => unboxed.filter((l) => l.trade).map((l) => ({ ...l, fade: Math.max(l.fade, 0.8) })), [unboxed]);
  const anyBox = boxes.waiting.length + boxes.past.length > 0;
  const shown = !post && tradesOnly && (trading.length || anyBox) ? trading : unboxed;
  // His lines read as prices: the averages at their value now, each "this, then that" as an arrow.
  const noLines = useMemo<string[]>(() => [], []);
  const noLevels = useMemo<ContextLevel[]>(() => [], []);
  const maValue = useMaValues(lines?.length ? charted : null, feed, lines ?? noLines);
  const reads = (lines ?? noLines).map((t) => readLine(t, maValue));
  const read = focus != null ? (reads[focus] ?? null) : null;
  const inFocus = (l: ContextLevel) => !!read && read.prices.some((p) => linkNames({ text: "", ifPrice: p, cond: "above", word: "", targets: [] }, l.price, l.priceHigh));
  // What he said before on this market, behind what he says now: on unless switched off.
  const [earlierOn, setEarlierOn] = useState(() => {
    try {
      return localStorage.getItem(EARLIER_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const earlier = !post && earlierOn ? levels.earlier : noLevels;
  const plain = useMemo(() => (earlier.length ? [...shown, ...earlier] : shown), [shown, earlier]);
  const onChart = !read ? plain : pinned ? [...levels.levels, ...earlier].filter(inFocus).map((l) => ({ ...l, fade: 1 })) : [...unboxed, ...earlier].map((l) => (inFocus(l) ? { ...l, fade: 1 } : { ...l, fade: Math.min(l.fade, 0.15) }));
  const ifThen = reads.flatMap((r, i) => (r.link && (!post || i === focus) && (focus == null || i === focus || !pinned) ? [{ ...r.link, dim: focus != null && i !== focus, focus: i === focus }] : []));
  const flip = () => {
    const next = !tradesOnly;
    setTradesOnly(next);
    try {
      localStorage.setItem(TRADES_ONLY_KEY, next ? "1" : "0");
    } catch {
      /* not kept */
    }
  };
  return (
    <div className="min-w-0 rounded-md border border-border" data-testid={`coach-chart-${sym}`}>
      <TfBar tf={tf} setTf={setTf} original={original}>
        {!post && (trading.length > 0 || anyBox) && trading.length < unboxed.length && (
          <button
            type="button"
            onClick={flip}
            aria-pressed={tradesOnly}
            title={tradesOnly ? `Showing the ${trading.length} levels he trades from: click for all ${unboxed.length}` : "Show only the levels he trades from"}
            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tradesOnly ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}
            data-testid="button-trades-only"
          >
            {tradesOnly ? `Trades only · ${trading.length}` : `All levels · ${unboxed.length}`}
          </button>
        )}
        {!post && levels.earlier.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setEarlierOn(!earlierOn);
              try {
                localStorage.setItem(EARLIER_KEY, earlierOn ? "0" : "1");
              } catch {
                /* not kept */
              }
            }}
            aria-pressed={earlierOn}
            title={earlierOn ? "His earlier levels are on, each from the day he gave it: click to hide them" : "Show his levels from the last 7 days"}
            className={`rounded p-1 ${earlierOn ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}
            data-testid="button-coach-chart-earlier"
          >
            <History className="h-3.5 w-3.5" />
          </button>
        )}
        {!post && <button
          type="button"
          onClick={() => {
            setMine(!mine);
            try {
              localStorage.setItem(MINE_KEY, mine ? "0" : "1");
            } catch {
              /* not kept */
            }
          }}
          aria-pressed={mine}
          title={mine ? "My indicators are on: click for the coaches' levels alone" : "Add my indicators from the Terminal"}
          className={`rounded p-1 ${mine ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}
          data-testid="button-coach-chart-mine"
        >
          <Activity className="h-3.5 w-3.5" />
        </button>}
        <button type="button" onClick={() => navigate(`/terminal/${encodeURIComponent(sym)}`)} title="Full screen: open on the Terminal" className="rounded p-1 text-muted-foreground hover:text-foreground" data-testid="button-coach-chart-full">
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </TfBar>
      <div className="p-1.5">
        {candles.length === 0 ? (
          <p className="text-center text-[12px] text-muted-foreground" style={{ lineHeight: `${height}px` }}>
            {loading ? "Loading the chart…" : `No price feed for ${sym}.`}
          </p>
        ) : (
          <Suspense fallback={<div style={{ height }} className="animate-pulse rounded-md bg-secondary/30" />}>
            <Candles keys={{ timeframes: TFS, onTimeframe: (f) => setTf(f as Tf) }} seriesKey={post ? JSON.stringify(["post", post.calls[0]?.id, sym]) : charted ?? sym} fitContext={!!post} interval={tf} held={held} candles={candles} levels={[]} loadPage={(before) => fetchTerminalPage(charted ?? sym, tf, before, feed)} height={height + setup.tall} drawingsKey={post ? undefined : sym} context={onChart} ifThen={ifThen} ifThenMarks={read?.marks} onContextHover={onHoverLine ? (l) => { const i = l ? reads.findIndex((r) => r.prices.some((p) => linkNames({ text: "", ifPrice: p, cond: "above", word: "", targets: [] }, l.price, l.priceHigh))) : -1; onHoverLine(i < 0 ? null : i); } : undefined} contextMarks={levels.marks} days={post ? undefined : levels.days} onContextPick={setPicked} {...setup.props} coachDrawings={post && pinned ? undefined : levels.drawings} keptBoxes={waiting} keptFull positions={past} sourceName={(src) => levels.all.find((c) => c.id === src)?.name ?? src} />
          </Suspense>
        )}
      </div>
      {picked && <CoachPanel coach={{ ...levels, said: levels.said.filter((c) => c.src === (coach ?? picked.src)) }} picked={picked} onClose={() => setPicked(null)} />}
    </div>
  );
}

const FIELD: Record<string, LevelField> = { stop: "initialStop", target: "initialTarget" };
const ID: Partial<Record<LevelField, string>> = { initialStop: "stop", initialTarget: "target" };

/**
 * A coach's trade on the Terminal's chart: its box from where it opened to where it ended, the stop and target
 * dragged on the chart, his management tagged and his drawings drawn. Takes what the sheet's own chart takes;
 * `fallback` is shown when no feed has the market.
 */
export function TradeTerminalChart({
  symbol,
  management,
  personal = true,
  chartTimeframe,
  focus = false,
  binancePair = false,
  levels,
  marks,
  height = 560,
  from,
  edit,
  pick,
  position,
  drawings,
  extra,
  terminal,
  fallback,
  testId,
}: {
  symbol: string;
  management?: ManagedPosition;
  personal?: boolean;
  chartTimeframe?: Tf;
  /** Offer candle, risk and complete bracket framing for running and waiting trades. */
  focus?: boolean;
  binancePair?: boolean;
  levels: ChartLevel[];
  marks?: ChartMark[];
  height?: number;
  /** Seconds: where the trade began. */
  from?: number | null;
  edit?: ChartEdit;
  pick?: { active: boolean; onPick: (time: number, price: number) => void };
  position?: ChartPosition | null;
  drawings?: ChartDrawing[];
  extra?: ReactNode;
  /** Open this chart on the Terminal, by a double click or its button. `binance`: whether it charts there. */
  terminal?: { binance: (symbol: string) => boolean; open: (at: ChartAt) => void };
  fallback?: ReactNode;
  testId?: string;
}) {
  const sym = symbol.toUpperCase();
  const fromMs = from != null ? from * 1000 : null;
  const active = focus && position && position.to == null ? position : null;
  const [choice, setChoice] = useState<PositionFrame>();
  const original = chartTimeframe;
  const [tf, setTf] = useState<Tf>(() => {
    // His interval, unless the trade began before its bars do (600 come back).
    if (original && (fromMs == null || Date.now() - fromMs < 550 * tfMs(original)!)) return original;
    if (active) return openingInterval(active.ahead ? null : fromMs, active);
    const days = fromMs == null ? 0 : (Date.now() - fromMs) / 86_400_000;
    return days < 5 ? "15m" : days < 20 ? "1h" : days < 80 ? "4h" : "1d";
  });
  const { charted, feed, candles, held, loading } = useSheetBars(sym, tf, binancePair);
  const setup = useChartSetup(charted, tf, feed, personal);
  const manager = useChartManager(held ? undefined : management, candles);
  const ghost = manager?.ghost;
  // A line being dragged: the box follows it before it is saved.
  const [drag, setDrag] = useState<{ id: string; price: number } | null>(null);
  const at = (id: string, saved: number | null | undefined) => (drag?.id === id ? drag.price : saved);
  // The trade's own lines: the ones always kept in view, and the reader's stop and target with a handle.
  const lines = useMemo<Level[]>(
    () => [
      ...ownLines(levels, focus && !edit ? position ?? null : null).map(l => {
        const id = l.label === "SL" || l.label === "Entry · BE" ? "stop" : l.label === "TP" ? "target" : null;
        return { ...l, field:manager?.drag && id ? FIELD[id] : undefined };
      }),
      // During a drag the chart moves the grabbed line. Leave its confirmed level behind.
      ...(ghost && management ? [{price:ghost.moving ? management[ghost.kind]! + management.gap : ghost.price,
        label:ghost.moving ? "Exchange" : ghost.label, color:"#94a3b8", dashed:!ghost.moving}] : []),
      ...(edit?.lines ?? []).flatMap((l) => {
        const price = at(l.id, l.price);
        return typeof price === "number" ? [{ price, label: l.title, color: l.color, dashed: !!l.dashed, field: FIELD[l.id] }] : [];
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [levels, focus, position?.entry, position?.stop, !edit, edit?.lines, drag, !!manager?.drag, ghost?.price, ghost?.moving, ghost?.label, manager?.released, management],
  );
  // The rest (his ladder, later targets) behind the candles, from where the trade began.
  const behind = useMemo<ContextLevel[]>(
    () =>
      levels
        .filter((l) => !l.keep)
        .map((l) => ({
          price: l.price,
          priceHigh: typeof l.priceHigh === "number" ? l.priceHigh : null,
          title: l.title,
          color: l.color,
          fade: l.fade ?? 1,
          dashed: !!l.dashed,
          dotted: !!l.dotted,
          zone: l.fill === "zone",
          box: false,
          src: "trade",
          about: { label: l.title, note: "", idea: "", date: "", at: fromMs != null ? new Date(fromMs).toISOString() : null, instrument: sym },
        })),
    [levels, fromMs, sym],
  );
  // A mark sits on its bar: under the low pointing up, or over the high.
  const arrows = useMemo(
    () =>
      (marks ?? []).flatMap((m) => {
        const ms = m.time * 1000;
        let bar = null as (typeof candles)[number] | null;
        for (const k of candles) {
          if (k.t > ms) break;
          bar = k;
        }
        return bar ? [{ at: ms, price: m.from === "below" ? bar.l : bar.h, long: m.from === "below", text: m.text ?? "", color: m.color }] : [];
      }),
    [marks, candles],
  );
  // Latch the opening view. New ticks should never change the user's zoom.
  const ready = !!active && !held && !!candles.length;
  const initial = useMemo(() => ready && active ? openingFrame(candles,active) : "risk", [ready,tf,sym]);
  const frame = active ? choice ?? initial : undefined;
  const box = position ? { ...position, frame, riskUnit:management ? management.initial / management.qty : position.riskUnit,
    stop: at("stop", position.stop), target: at("target", position.target), stops: drag?.id === "stop" ? undefined : position.stops } : null;
  const entry = position?.entry ?? null;
  const line = (id: string) => edit?.lines.find((l) => l.id === id);
  // A stop or target not there yet is put a little off the entry, on its own side, and dragged from there.
  const place = (id: "stop" | "target") => {
    if (entry == null || !edit) return;
    const other = line(id === "stop" ? "target" : "stop")?.price;
    const gap = typeof other === "number" ? Math.abs(other - entry) : Math.abs(entry) * 0.01;
    const last = candles.length ? candles[candles.length - 1].c : entry;
    const long = typeof other === "number" ? (id === "stop" ? other > entry : other < entry) : last >= entry;
    const price = id === "stop" ? (long ? entry - gap : entry + gap) : long ? entry + gap : entry - gap;
    edit.onSet(id, Number(price.toPrecision(6)));
  };
  // The Terminal charts the index futures from the sheet's source, and nothing else of it.
  const charts = charted && (feed === "hyperliquid" || (feed === "sheet" ? SHEET_FUTURES.includes(charted) : terminal?.binance(charted)));
  // A change being prepared here would be left behind.
  const toTerminal = terminal && charts && !manager?.drafting ? () => terminal.open({ symbol: charted, feed, tf, frame }) : undefined;
  if (!loading && candles.length === 0 && fallback) return <>{fallback}</>;
  return (
    <div className="min-w-0 rounded-md border border-border" data-testid={testId}>
      <TfBar tf={tf} setTf={setTf} original={original}>
        {extra}
        {active && <div role="group" aria-label="Chart framing" className="flex rounded-md bg-secondary/40 p-0.5">
          {(["price","risk","full"] as const).map(mode => <button key={mode} type="button" aria-pressed={frame===mode}
            className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
            onClick={()=>setChoice(mode)}>{mode==="full" ? "Full trade" : mode==="risk" ? "Risk" : "Price"}</button>)}
        </div>}
        {(edit?.lines ?? [])
          .filter((l) => l.removable && typeof l.price === "number")
          .map((l) => (
            <button key={l.id} type="button" onClick={() => edit?.onSet(l.id, null)} className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground" title={`Back to the coach's ${l.id}`} data-testid={`button-own-${l.id}-off`}>
              my {l.id} ×
            </button>
          ))}
        {pick?.active && <span className="px-1.5 text-[11px] text-primary">Click the chart where it was taken</span>}
        {toTerminal && (
          <button type="button" onClick={toTerminal} title="Open on the Terminal · double-click the chart" aria-label="Open on the Terminal" className="rounded p-1 text-muted-foreground hover:text-foreground" data-testid="button-trade-chart-terminal">
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        )}
      </TfBar>
      <div className="p-1.5" onContextMenuCapture={manager?.drag ? e=>{
        if (!(e.target instanceof HTMLCanvasElement)) return;
        e.preventDefault();
        e.stopPropagation();
        manager.open();
      } : undefined}>
        {candles.length === 0 ? (
          <p className="text-center text-[12px] text-muted-foreground" style={{ lineHeight: `${height}px` }}>
            {loading ? "Loading the chart…" : `No price feed for ${sym}.`}
          </p>
        ) : (
          <Suspense fallback={<div style={{ height }} className="animate-pulse rounded-md bg-secondary/30" />}>
            <Candles
              keys={{ timeframes: TFS, onTimeframe: (f) => setTf(f as Tf) }}
              seriesKey={`trade:${charted ?? sym}`}
              interval={tf}
              held={held}
              candles={candles}
              levels={lines}
              onFitPosition={active ? ()=>setChoice("full") : undefined}
              onMaximize={toTerminal}
              onLevelClick={manager?.drag ? field=>manager.drag?.(field) : undefined}
              onLevel={manager?.drag ?? (
                edit
                  ? (field, price, done) => {
                      const id = ID[field];
                      if (!id) return;
                      if (done) {
                        setDrag(null);
                        edit.onSet(id, price);
                      } else setDrag({ id, price });
                    }
                  : undefined)
              }
              entryActions={edit && entry != null ? { price: entry, hasTp: typeof line("target")?.price === "number" || !line("target"), hasSl: typeof line("stop")?.price === "number" || !line("stop"), onTp: () => place("target"), onSl: () => place("stop") } : null}
              loadPage={(before) => fetchTerminalPage(charted ?? sym, tf, before, feed)}
              height={height + setup.tall}
              drawingsKey={personal ? sym : undefined}
              context={behind}
              contextMarks={arrows}
              {...setup.props}
              coachDrawings={drawings}
              position={box}
              onPick={pick?.active ? pick.onPick : null}
              startAt={fromMs}
              endAt={box?.whole ? box.to ?? null : undefined}
            />
          </Suspense>
        )}
      </div>
      {manager?.panel}
    </div>
  );
}
