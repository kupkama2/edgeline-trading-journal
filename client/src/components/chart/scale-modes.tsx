/**
 * The price scale's corner, as on TradingView: "%" and "log" switch the scale between percent from the first bar
 * in view, logarithmic and normal; the clock switches the trading sessions on intraday charts. Kept per account.
 */
import { useEffect, type MutableRefObject } from "react";
import { PriceScaleMode, type ISeriesApi } from "lightweight-charts";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { useChartPref } from "@/components/chart/chart-prefs";
import { useSessionsOn } from "@/components/chart/sessions";
import { barMsOf } from "@/components/chart/shades";

type ScaleMode = "normal" | "log" | "pct";
const MODE: Record<ScaleMode, PriceScaleMode> = { normal: PriceScaleMode.Normal, log: PriceScaleMode.Logarithmic, pct: PriceScaleMode.Percentage };

const pill = (on: boolean) =>
  cn(
    "rounded border px-1.5 py-0.5 font-mono text-[11px] shadow-sm",
    on ? "border-primary/50 bg-primary/15 text-primary" : "border-border bg-background/90 text-muted-foreground hover:text-foreground",
  );

export function ScaleModes({ api, interval, epoch }: { api: MutableRefObject<{ series: ISeriesApi<"Candlestick"> } | null>; interval: string; epoch: number }) {
  const [mode, setMode] = useChartPref<ScaleMode>("scaleMode", "normal", ["normal", "log", "pct"]);
  const [sessions, setSessions] = useSessionsOn();
  useEffect(() => {
    const scale = api.current?.series.priceScale();
    if (!scale) return;
    // The engine keeps a fixed range as it is when the mode changes, though prices, percents and logarithms are not
    // the same numbers: the candles would be far off the screen. The scale fits them again.
    scale.applyOptions({ mode: MODE[mode], ...(scale.options().mode !== MODE[mode] ? { autoScale: true } : {}) });
  }, [api, mode, epoch]);
  const flip = (m: ScaleMode) => setMode(mode === m ? "normal" : m);
  return (
    <>
      {barMsOf(interval) < 86_400_000 && (
        <button type="button" onClick={() => setSessions(sessions === "on" ? "off" : "on")} className={cn(pill(sessions === "on"), "px-1")} title="Sessions" aria-pressed={sessions === "on"} data-testid="button-chart-sessions">
          <Clock className="h-3 w-3" />
        </button>
      )}
      <button type="button" onClick={() => flip("pct")} className={pill(mode === "pct")} title="Percent" aria-pressed={mode === "pct"} data-testid="button-chart-scale-pct">
        %
      </button>
      <button type="button" onClick={() => flip("log")} className={pill(mode === "log")} title="Logarithmic" aria-pressed={mode === "log"} data-testid="button-chart-scale-log">
        log
      </button>
    </>
  );
}
