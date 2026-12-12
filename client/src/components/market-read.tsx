/**
 * Market Read on the terminal's chart: the owner's TradingView table, in the
 * chart's corner, laid out as it is there. A tile per timeframe (arrow and
 * score; orange up, blue down, fuller the stronger, dark and ↔ while that
 * timeframe is in a range) with trend / range / weak and its marks under it,
 * then Scalp, Intraday and Swing, what they add up to, and how much of a
 * normal day's range is used.
 *
 * It is worked with, not only read: a click on a tile puts the chart on that
 * timeframe, and resting the mouse on a tile draws what that reading rests
 * on (its three averages, its last swing high and low) as lines on the chart.
 */
import { useMemo } from "react";
import { useTerminalCandles, type Feed } from "@/lib/terminal";
import { dailyAtrLevels } from "@shared/indicators";
import { horizons, readArrow, readTimeframe, weeklyBars, type TfRead } from "@shared/market-read";
import type { ContextLevel } from "@shared/terminal-levels";

const UP = "#FF9800";
const DOWN = "#4C8DFF";
const QUIET = "#787B86";
const PANEL = [0x1e, 0x22, 0x2d];
const NEUTRAL = [0x3a, 0x3f, 0x4b];
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** A colour blended into the panel: solid, so nothing behind the table shows through. */
const mix = (c: number[], k: number) => `rgb(${c.map((v, i) => Math.round(v * k + PANEL[i] * (1 - k))).join(", ")})`;
/** A tile's fill: the stronger the score, the fuller the colour. */
const fill = (s: number) => {
  const a = Math.min(Math.abs(s), 100) / 100;
  return a < 0.1 ? mix(NEUTRAL, 0.9) : mix(rgb(s > 0 ? UP : DOWN), 0.18 + 0.52 * a);
};
/** The faint tint of the line under a tile. */
const under = (s: number) => (Math.abs(s) < 10 ? mix(PANEL, 1) : mix(rgb(s > 0 ? UP : DOWN), 0.04 + 0.1 * (Math.min(Math.abs(s), 100) / 100)));
const signed = (s: number) => `${s > 0 ? "+" : s < 0 ? "−" : ""}${Math.abs(Math.round(s))}`;
const side = (s: number) => (s >= 15 ? "▲" : s <= -15 ? "▼" : "→");
const kind = (r: TfRead) => (r.reg === 1 ? "trend" : r.reg === -1 ? "range" : "weak");

/** The tiles, lowest first, with the chart interval each one opens; the week has no chart of its own. */
const TILES = [
  ["5m", "5m"],
  ["15m", "15m"],
  ["1h", "1h"],
  ["4h", "4h"],
  ["1D", "1d"],
  ["1W", null],
] as const;
export type ReadInterval = NonNullable<(typeof TILES)[number][1]>;

/** What one timeframe's reading rests on, as lines for the chart. */
export function trackLines(tf: string, r: TfRead): ContextLevel[] {
  const stack = r.track.e13 > r.track.e25 && r.track.e25 > r.track.e32 ? UP : r.track.e13 < r.track.e25 && r.track.e25 < r.track.e32 ? DOWN : QUIET;
  const line = (price: number, title: string, color: string, dotted: boolean): ContextLevel => ({ price, priceHigh: null, title: `${tf} ${title}`, color, fade: 1, dashed: false, dotted, zone: false, box: false, src: "read" });
  return [
    line(r.track.e13, "13", stack, false),
    line(r.track.e25, "25", stack, true),
    line(r.track.e32, "32", stack, true),
    ...(r.track.swingHigh != null ? [line(r.track.swingHigh, "swing high", QUIET, false)] : []),
    ...(r.track.swingLow != null ? [line(r.track.swingLow, "swing low", QUIET, false)] : []),
  ];
}

export function MarketRead({
  symbol,
  feed,
  interval,
  onInterval,
  onTrack,
}: {
  symbol: string | null;
  feed: Feed;
  /** The chart's timeframe: its tile is outlined. */
  interval: string;
  onInterval: (tf: ReadInterval) => void;
  /** The lines to draw while the mouse rests on a tile; empty when it leaves. */
  onTrack: (lines: ContextLevel[]) => void;
}) {
  const m5 = useTerminalCandles(symbol, "5m", feed).data?.candles;
  const m15 = useTerminalCandles(symbol, "15m", feed).data?.candles;
  const h1 = useTerminalCandles(symbol, "1h", feed).data?.candles;
  const h4 = useTerminalCandles(symbol, "4h", feed).data?.candles;
  const d1 = useTerminalCandles(symbol, "1d", feed).data?.candles;
  const r5 = useMemo(() => (m5 ? readTimeframe(m5) : null), [m5]);
  const r15 = useMemo(() => (m15 ? readTimeframe(m15) : null), [m15]);
  const r1 = useMemo(() => (h1 ? readTimeframe(h1) : null), [h1]);
  const r4 = useMemo(() => (h4 ? readTimeframe(h4) : null), [h4]);
  const rD = useMemo(() => (d1 ? readTimeframe(d1) : null), [d1]);
  const rW = useMemo(() => (d1 ? readTimeframe(weeklyBars(d1)) : null), [d1]);
  // How much of a normal day's range today has used.
  const used = useMemo(() => {
    const a = d1?.length ? dailyAtrLevels(d1) : null;
    const today = d1?.[d1.length - 1];
    return a && today ? ((today.h - today.l) / a.atr) * 100 : null;
  }, [d1]);
  const reads = [r5, r15, r1, r4, rD, rW];
  const hz = horizons(r15, r1, r4, rD);
  if (!symbol) return null;
  const cell = "px-2 text-center whitespace-nowrap";
  return (
    <div
      className="pointer-events-auto overflow-hidden rounded border border-[#363A45] font-mono text-[11px] leading-[18px] text-[#F2F3F5] shadow-sm"
      style={{ background: mix(PANEL, 1) }}
      onMouseLeave={() => onTrack([])}
      data-testid="market-read"
    >
      <div className="grid grid-cols-6 gap-px bg-[#0E1118]">
        {TILES.map(([tf, iv], i) => {
          const read = reads[i];
          // In a range the direction score has not worked: the tile goes dark so it cannot pull one way.
          const ranging = read?.reg === -1;
          const on = iv != null && interval === iv;
          return (
            <div
              key={tf}
              role={iv ? "button" : undefined}
              tabIndex={iv ? 0 : undefined}
              aria-pressed={iv ? on : undefined}
              onClick={() => iv && onInterval(iv)}
              onKeyDown={(e) => iv && e.key === "Enter" && onInterval(iv)}
              onMouseEnter={() => onTrack(read ? trackLines(tf, read) : [])}
              title={read ? `ADX ${Math.round(read.adx)} · RSI ${Math.round(read.rsi)} · band ${read.width.toFixed(1)} ATR${ranging ? ` · ${Math.round(read.rpos * 100)}% of the range` : ""}` : "Not enough candles yet"}
              className={`${iv ? "cursor-pointer" : ""} outline-offset-[-1px] hover:brightness-125 ${on ? "outline outline-1 outline-[#F2F3F5]/70" : ""}`}
              data-testid={`market-read-${tf}`}
            >
              <div className={`${cell} pt-0.5 font-semibold`} style={{ background: !read || ranging ? mix(NEUTRAL, 0.9) : fill(read.score) }}>
                <div>{tf}</div>
                <div className="pb-0.5 text-[12px]">{read ? `${ranging ? "↔" : readArrow(read.score)} ${signed(read.score)}` : "·"}</div>
              </div>
              <div className={`${cell} mt-px text-[#C5C8D0]`} style={{ background: read && !ranging ? under(read.score) : mix(PANEL, 1) }}>
                {read ? `${kind(read)}${read.marks ? ` ${read.marks}` : ""}` : " "}
              </div>
            </div>
          );
        })}
      </div>
      {hz && (
        <div title={`Each is two timeframes, the higher one 60%.`} data-testid="market-read-horizons">
          <div className="mt-px grid grid-cols-3 gap-px bg-[#0E1118] font-semibold">
            {(
              [
                ["Scalp", hz.scalp],
                ["Intraday", hz.intraday],
                ["Swing", hz.swing],
              ] as const
            ).map(([name, s]) => (
              <div key={name} className={cell} style={{ background: fill(s) }} title={signed(s)}>
                {name} {side(s)}
              </div>
            ))}
          </div>
          <div
            className={`${cell} mt-px font-semibold`}
            style={{
              background:
                hz.turn === "turning up" || hz.turn === "all up"
                  ? mix(rgb(UP), 0.4)
                  : hz.turn === "turning down" || hz.turn === "all down"
                    ? mix(rgb(DOWN), 0.4)
                    : hz.turn === "dip in an uptrend"
                      ? mix(rgb(UP), 0.16)
                      : hz.turn === "bounce against the trend"
                        ? mix(rgb(DOWN), 0.16)
                        : undefined,
            }}
          >
            {hz.turn}
          </div>
        </div>
      )}
      {used != null && (
        <div className={`${cell} border-t border-[#0E1118] ${used >= 100 ? "text-[#E8EAED]" : "text-[#8A8F9C]"}`} title="How much of a normal day's range today has used" data-testid="market-read-atr">
          ATR {"▰".repeat(Math.round(Math.min(used, 100) / 10))}
          {"▱".repeat(10 - Math.round(Math.min(used, 100) / 10))} {Math.round(used)}%
        </div>
      )}
    </div>
  );
}
