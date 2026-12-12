/**
 * The coaches' words beside a chart, and a chart of one market with one coach's levels on it: the Terminal's
 * chart without the order form, for reading a Call Sheet post where it was clicked.
 */
import { Suspense, lazy, useEffect, useState } from "react";
import { useLocation } from "wouter";
import { biasText, fmtCallPrice } from "@shared/call-sheet-view";
import { HL_TRADFI } from "@shared/call-sheet";
import type { ContextLevel } from "@shared/terminal-levels";
import { Plan } from "@/components/call-sheet/bits";
import { useCoachLevels, type CoachLevels } from "@/lib/coach-levels";
import { fetchTerminalPage, useHlSymbols, useLiveKlines, useTerminalCandles, type Feed } from "@/lib/terminal";

const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));
/** The index futures the coaches quote: charted from the Call Sheet's delayed source. */
export const SHEET_FUTURES = ["ES", "NQ", "YM"];
const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;

const when = (at: string | null, date: string) =>
  at && Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const BIAS_TONE: Record<string, string> = { bullish: "text-bull", bearish: "text-bear", "two-sided": "text-two", mixed: "text-two" };

/**
 * Under the chart: what each coach said on this market, one line each, and the level that was clicked on the
 * chart with the coach's words on it. A line unfolds the coach's plan and context; the Call Sheet is one click on.
 */
export function CoachPanel({ coach, picked, onClose, solo, onSolo }: { coach: CoachLevels; picked: ContextLevel | null; onClose: () => void; solo?: string | null; onSolo?: (src: string | null) => void }) {
  const [, navigate] = useLocation();
  const [open, setOpen] = useState<string | null>(null);
  // A clicked level opens its coach.
  useEffect(() => {
    if (picked) setOpen(picked.src);
  }, [picked]);
  useEffect(() => {
    if (solo) setOpen(solo);
  }, [solo]);
  if (!coach.said.length) return null;
  const about = picked?.about;
  const who = picked ? coach.said.find((c) => c.src === picked.src) : null;
  return (
    <div className="border-t border-border/60 p-2 text-xs" data-testid="terminal-coach-panel">
      {picked && about && (
        <div className="mb-2 rounded-md border border-primary/40 bg-secondary/30 p-2" data-testid="terminal-level-picked">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: who?.color ?? picked.color }} />
            <b>{who?.name ?? picked.src}</b>
            <b className="text-sm">{about.label || "Level"}</b>
            <span className="font-mono tabular-nums">
              {fmtCallPrice(picked.price, about.instrument)}
              {picked.priceHigh != null ? ` – ${fmtCallPrice(picked.priceHigh, about.instrument)}` : ""}
            </span>
            <span className="text-muted-foreground">posted {when(about.at, about.date)}</span>
            <button type="button" onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground" aria-label="Close">
              ×
            </button>
          </div>
          {about.idea && <p className="mt-1 font-medium leading-snug">{about.idea}</p>}
          {about.note && <p className="mt-1 leading-relaxed text-muted-foreground">{about.note}</p>}
          {!about.idea && !about.note && <p className="mt-1 text-muted-foreground">No comment on this level itself: the coach's plan is below.</p>}
        </div>
      )}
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
                <Plan context={c.context} plan={c.plan} lead={c.lead} />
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
}

/**
 * One market on the Terminal's chart with one coach's levels: each from where it was posted, dated, his boxes
 * shaded, his trade drawn. A level is clicked for his words on it.
 */
export default function CoachChart({ instrument, coach, height = 420 }: { instrument: string; /** One coach alone, or null for every coach switched on. */ coach: string | null; height?: number }) {
  const sym = instrument.toUpperCase();
  const names = useHlSymbols(true);
  const hl = HL_TRADFI[sym] ?? (names.data ?? []).find((n) => n.toUpperCase() === sym) ?? null;
  const feed: Feed = SHEET_FUTURES.includes(sym) ? "sheet" : hl ? "hyperliquid" : "binance";
  // Until Hyperliquid's list is in, a coin is not asked of Binance by mistake.
  const charted = feed === "sheet" ? sym : hl ?? (names.isLoading ? null : `${sym}USDT`);
  const [tf, setTf] = useState<(typeof TFS)[number]>("15m");
  const q = useTerminalCandles(charted, tf, feed);
  const { candles } = useLiveKlines(charted, tf, q.data?.candles ?? [], feed);
  const last = candles.length ? candles[candles.length - 1].c : null;
  const levels = useCoachLevels(charted, last, feed, coach);
  const [picked, setPicked] = useState<ContextLevel | null>(null);
  return (
    <div className="min-w-0 rounded-md border border-border" data-testid={`coach-chart-${sym}`}>
      <div className="flex items-center justify-end gap-0.5 px-1.5 pt-1">
        {TFS.map((x) => (
          <button key={x} type="button" onClick={() => setTf(x)} aria-pressed={tf === x} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tf === x ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            {x === "1d" ? "1D" : x}
          </button>
        ))}
      </div>
      <div className="p-1.5">
        {candles.length === 0 ? (
          <p className="text-center text-[12px] text-muted-foreground" style={{ lineHeight: `${height}px` }}>
            {q.isLoading || !charted ? "Loading the chart…" : `No price feed for ${sym}.`}
          </p>
        ) : (
          <Suspense fallback={<div style={{ height }} className="animate-pulse rounded-md bg-secondary/30" />}>
            <Candles seriesKey={charted ?? sym} interval={tf} candles={candles} levels={[]} loadPage={(before) => fetchTerminalPage(charted ?? sym, tf, before, feed)} height={height} context={levels.levels} contextMarks={levels.marks} onContextPick={setPicked} band={false} coachDrawings={levels.drawings} />
          </Suspense>
        )}
      </div>
      {picked && <CoachPanel coach={{ ...levels, said: levels.said.filter((c) => c.src === (coach ?? picked.src)) }} picked={picked} onClose={() => setPicked(null)} />}
    </div>
  );
}
