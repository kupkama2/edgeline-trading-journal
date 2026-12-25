import { useEffect, useMemo, useRef, useState } from "react";
import { CANDLE_DOWN, CANDLE_UP, downColor, upColor } from "@/lib/chart-theme";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { X } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTrades } from "@/lib/data";
import { useTheme } from "@/components/shell";
import {
  MAX_PLAN_LABEL,
  MAX_PLAN_LEVELS,
  PLAN_KINDS,
  PLAN_KIND_WORDS,
  cleanPlanLevels,
  currentPlan,
  defaultPlanSymbol,
  guessPlanKind,
  nearestPlanLevel,
  planCoin,
  planLevelTitle,
  roundPlanPrice,
  type DayPlan,
  type PlanKind,
  type PlanLevel,
} from "@shared/plan-levels";

/**
 * The day's plan drawn where it means something: on the price.
 *
 * A click on the chart puts a level there; a level is dragged by its line
 * and named from the list under the chart, where each entry is tied to its
 * line by colour. No level is ever typed as a number, and none is shown
 * anywhere but on this chart: a price without its chart is a figure to
 * misread.
 */
interface Bars {
  symbol: string;
  venue: "hyperliquid" | "binance" | null;
  interval: string;
  candles: { t: number; o: number; h: number; l: number; c: number }[];
}
interface DayPlans {
  day: string;
  plans: DayPlan[];
}

const kindColor = (k: PlanKind): string =>
  ({ "long-above": upColor(), "short-below": downColor(), target: "#ff9800", invalid: "#e0e3eb", watch: "#a1a1aa" })[k];
const price = (n: number) => (n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
const newId = () => Math.random().toString(36).slice(2, 10);

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45), up: CANDLE_UP, down: CANDLE_DOWN };
}

/** A symbol opened from the plan's reading, with the prices the plan gives for it (drawn dotted, not saved). */
export interface PlanFocus {
  symbol: string;
  levels: { price: number; title: string }[];
  /** Bumped on every click, so the same symbol can be opened again. */
  n: number;
}

export default function PlanChart({ day, focus }: { day: string; focus?: PlanFocus | null }) {
  const { theme } = useTheme();
  const { data: trades } = useTrades();
  const plansKey = useMemo(() => ["/api/plan-levels", day], [day]);
  const plans = useQuery<DayPlans>({
    queryKey: plansKey,
    queryFn: async () => (await apiRequest("GET", `/api/plan-levels/${day}`)).json(),
    staleTime: 5 * 60_000,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  // The day's own choice first, then the plan touched last, then what the journal suggests.
  const symbol = chosen ?? currentPlan(plans.data?.plans ?? [])?.symbol ?? (trades ? defaultPlanSymbol(trades) : null);
  const saved = useMemo(() => plans.data?.plans.find((p) => p.symbol === symbol)?.levels ?? [], [plans.data, symbol]);

  /* While a level is being dragged the line follows the pointer from here; the stored levels change once, on release. */
  const [draft, setDraft] = useState<PlanLevel[] | null>(null);
  useEffect(() => setDraft(null), [symbol, day]);
  const levels = draft ?? saved;
  const [picked, setPicked] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (v: { symbol: string; levels: PlanLevel[] }) => (await apiRequest("PUT", `/api/plan-levels/${day}`, v)).json() as Promise<DayPlan>,
    onSuccess: (plan) => {
      queryClient.setQueryData<DayPlans>(plansKey, (old) => ({ day, plans: [plan, ...(old?.plans ?? []).filter((p) => p.symbol !== plan.symbol)] }));
      setDraft(null);
    },
  });
  const write = (next: PlanLevel[]) => {
    // A write replaces the symbol's whole list, so nothing is written over levels that have not been read yet.
    if (!symbol || !plans.data) return;
    const clean = cleanPlanLevels(next);
    setDraft(clean);
    save.mutate({ symbol, levels: clean });
  };

  const bars = useQuery<Bars>({
    queryKey: ["/api/plan-levels/candles", symbol],
    queryFn: async () => (await apiRequest("GET", `/api/plan-levels/candles/${encodeURIComponent(symbol as string)}`)).json(),
    enabled: !!symbol,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const candles = bars.data?.candles ?? [];
  const last = candles.length ? candles[candles.length - 1].c : null;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const linesRef = useRef<Map<string, IPriceLine>>(new Map());
  // What the chart's own handlers read: they are bound once a chart, and must see today's levels.
  const live = useRef({ levels, last, write, picked });
  live.current = { levels, last, write, picked };
  /** A press that landed on a line: the click that follows selects it rather than placing another. */
  const hit = useRef<{ id: string; moved: boolean; price: number } | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || candles.length < 2) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontSize: 11 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const digits = Math.min(10, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, candles[candles.length - 1].c)))));
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceLineVisible: false,
      priceFormat: { type: "price", precision: digits, minMove: 1 / 10 ** digits },
    });
    series.setData(candles.map((k) => ({ time: (k.t / 1000) as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c })));
    chart.timeScale().fitContent();
    chartRef.current = chart;
    seriesRef.current = series;

    const yOf = (e: PointerEvent) => e.clientY - host.getBoundingClientRect().top;
    const at = (y: number) => nearestPlanLevel(live.current.levels, y, (l) => series.priceToCoordinate(l.price), 7);

    // A click on bare chart places a level at that price; a click on a line selects it.
    chart.subscribeClick((param) => {
      const pressed = hit.current;
      hit.current = null;
      if (pressed) return void setPicked(pressed.id);
      if (!param.point) return;
      const raw = series.coordinateToPrice(param.point.y);
      if (raw == null || !(raw > 0) || live.current.levels.length >= MAX_PLAN_LEVELS) return;
      const p = roundPlanPrice(raw as number);
      const made: PlanLevel = { id: newId(), price: p, kind: guessPlanKind(p, live.current.last) };
      setPicked(made.id);
      live.current.write([...live.current.levels, made]);
    });

    // A line is dragged by itself: the chart is held still while it moves, and the level is written once, on release.
    const down = (e: PointerEvent) => {
      const l = at(yOf(e));
      if (!l) return;
      hit.current = { id: l.id, moved: false, price: l.price };
      chart.applyOptions({ handleScroll: false, handleScale: false });
      host.style.cursor = "ns-resize";
    };
    const move = (e: PointerEvent) => {
      const h = hit.current;
      if (!h) return void (host.style.cursor = at(yOf(e)) ? "ns-resize" : "");
      const raw = series.coordinateToPrice(yOf(e));
      if (raw == null || !(raw > 0)) return;
      const p = roundPlanPrice(raw as number);
      if (p === h.price) return;
      h.moved = true;
      h.price = p;
      linesRef.current.get(h.id)?.applyOptions({ price: p });
    };
    const up = () => {
      const h = hit.current;
      chart.applyOptions({ handleScroll: true, handleScale: true });
      host.style.cursor = "";
      if (h && h.moved) live.current.write(live.current.levels.map((l) => (l.id === h.id ? { ...l, price: h.price } : l)));
      // The click that follows a press on a line reads the press; one released off the chart has no click, and must not be left for the next.
      if (h) setTimeout(() => hit.current === h && (hit.current = null), 80);
    };
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    return () => {
      host.removeEventListener("pointerdown", down, true);
      host.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      linesRef.current = new Map();
      chartRef.current = null;
      seriesRef.current = null;
      chart.remove();
    };
    // The theme is a dependency so the canvas is redrawn in the new colours.
  }, [candles, theme]);

  // The levels as lines: redrawn whenever they change, each named on its own line.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    linesRef.current.forEach((line) => series.removePriceLine(line));
    const next = new Map<string, IPriceLine>();
    levels.forEach((l) => {
      next.set(
        l.id,
        series.createPriceLine({
          price: l.price,
          color: kindColor(l.kind),
          lineWidth: l.id === picked ? 2 : 1,
          lineStyle: l.id === picked ? LineStyle.Solid : LineStyle.Dashed,
          axisLabelVisible: true,
          title: planLevelTitle(l),
        }),
      );
    });
    linesRef.current = next;
  }, [levels, picked, candles, theme]);

  // The prices the plan's words give for this symbol: dotted lines named from the plan, never saved as levels.
  const noteRef = useRef<IPriceLine[]>([]);
  const noteLevels = focus && focus.symbol === symbol ? focus.levels : [];
  const noteKey = JSON.stringify(noteLevels);
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    noteRef.current.forEach((l) => series.removePriceLine(l));
    noteRef.current = noteLevels.map((l) => series.createPriceLine({ price: l.price, color: "#b2b5be", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: l.title }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteKey, candles, theme]);

  const others = (plans.data?.plans ?? []).filter((p) => p.symbol !== symbol);
  // A symbol clicked in the plan's reading opens here.
  useEffect(() => {
    if (focus?.symbol) {
      setChosen(focus.symbol);
      setPicked(null);
    }
  }, [focus?.n]);
  const go = (raw: string) => {
    const s = planCoin(raw);
    if (!s || !/^[A-Z0-9._/-]{1,20}$/.test(s)) return;
    setChosen(s);
    setTyped("");
    setPicked(null);
    // Remembered for the day, levels or none: the page opens here again.
    if (s !== symbol && plans.data) save.mutate({ symbol: s, levels: plans.data.plans.find((p) => p.symbol === s)?.levels ?? [] });
  };

  return (
    <div className="space-y-2" data-testid="plan-chart">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold" data-testid="plan-symbol">
          {symbol ?? "…"}
        </span>
        <span className="text-[11px] text-muted-foreground">{bars.data?.venue ? `1h · ${bars.data.venue === "hyperliquid" ? "Hyperliquid" : "Binance"} perp` : ""}</span>
        {others.map((p) => (
          <button key={p.symbol} type="button" onClick={() => go(p.symbol)} className="rounded border border-border/70 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground" data-testid={`plan-other-${p.symbol}`}>
            {p.symbol}
            {p.levels.length > 0 && <span className="ml-1 font-mono">{p.levels.length}</span>}
          </button>
        ))}
        <form
          className="ml-auto"
          onSubmit={(e) => {
            e.preventDefault();
            go(typed);
          }}
        >
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Another symbol"
            aria-label="Plan another symbol"
            className="h-7 w-32 rounded border border-border/70 bg-transparent px-2 text-[12px] outline-none focus:border-sky-500/60"
            data-testid="plan-symbol-input"
          />
        </form>
      </div>

      {bars.isLoading && <p className="py-8 text-center text-[12px] text-muted-foreground">Loading the chart…</p>}
      {!bars.isLoading && candles.length < 2 && <p className="py-6 text-center text-[12px] text-muted-foreground">No chart could be read for {symbol ?? "this symbol"}. Levels are placed on a chart, so there is nothing to place here; try another symbol.</p>}
      {candles.length >= 2 && (
        <>
          <div ref={hostRef} className="h-64 w-full touch-none" data-testid="plan-chart-host" />
          <p className="text-[11px] text-muted-foreground">
            {plans.isError ? (
              <span className="text-amber-500">Your levels did not load, so none can be added. <button type="button" className="underline" onClick={() => void plans.refetch()}>Try again</button></span>
            ) : !plans.data ? "Loading your levels…" : levels.length === 0 ? "Click the chart to mark a level." : levels.length >= MAX_PLAN_LEVELS ? `${MAX_PLAN_LEVELS} levels is the most a plan holds.` : "Click to add a level, drag a line to move it."}
            {save.isError && <span className="text-amber-500"> Not saved: {String((save.error as Error)?.message ?? "the server refused it").slice(0, 80)}</span>}
          </p>
          {levels.length > 0 && (
            <ul className="space-y-1" data-testid="plan-levels">
              {levels.map((l) => (
                <li key={l.id} className={`flex items-center gap-2 rounded border px-2 py-1 ${l.id === picked ? "border-sky-500/60 bg-sky-500/10" : "border-border/60"}`} data-testid={`plan-level-${l.id}`} onClick={() => setPicked(l.id)}>
                  <span className="h-0.5 w-5 shrink-0 rounded" style={{ background: kindColor(l.kind) }} aria-hidden />
                  <select
                    value={l.kind}
                    onChange={(e) => write(levels.map((x) => (x.id === l.id ? { ...x, kind: e.target.value as PlanKind } : x)))}
                    aria-label="What this level is"
                    className="h-7 rounded border border-border/70 bg-background px-1 text-[12px]"
                    data-testid={`plan-level-kind-${l.id}`}
                  >
                    {PLAN_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {PLAN_KIND_WORDS[k]}
                      </option>
                    ))}
                  </select>
                  <input
                    defaultValue={l.label ?? ""}
                    key={`${l.id}-${l.label ?? ""}`}
                    maxLength={MAX_PLAN_LABEL}
                    placeholder="or your own words"
                    aria-label="Your own words for this level"
                    onBlur={(e) => {
                      const label = e.target.value.trim();
                      if (label !== (l.label ?? "")) write(levels.map((x) => (x.id === l.id ? { ...x, label: label || undefined } : x)));
                    }}
                    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    className="h-7 min-w-0 flex-1 rounded border border-border/70 bg-transparent px-2 text-[12px] outline-none focus:border-sky-500/60"
                    data-testid={`plan-level-label-${l.id}`}
                  />
                  {/* The figure sits beside its line's colour and under the chart that draws it: a legend, not a list of numbers. */}
                  <span className="shrink-0 font-mono text-[12px] text-muted-foreground">{price(l.price)}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      write(levels.filter((x) => x.id !== l.id));
                    }}
                    aria-label={`Remove the level: ${planLevelTitle(l)}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                    data-testid={`plan-level-remove-${l.id}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
