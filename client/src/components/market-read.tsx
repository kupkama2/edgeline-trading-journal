/**
 * Market Read beside the terminal's chart: the owner's TradingView table as
 * one quiet line. A tile per timeframe (arrow and score, in the band's
 * colours, grey while that timeframe is in a range), then Scalp, Intraday
 * and Swing. The numbers behind a tile are in its hover text.
 */
import { useMemo } from "react";
import { useTerminalCandles, type Feed } from "@/lib/terminal";
import { horizons, readArrow, readTimeframe, type TfRead } from "@shared/market-read";

const UP = "#FF9800";
const DOWN = "#4C8DFF";
const signed = (s: number) => `${s > 0 ? "+" : s < 0 ? "−" : ""}${Math.abs(Math.round(s))}`;
/** Stronger reading, stronger colour; nothing under 15 either way. */
const tint = (s: number) => (Math.abs(s) < 15 ? undefined : { color: s > 0 ? UP : DOWN, opacity: 0.55 + 0.45 * Math.min(1, Math.abs(s) / 60) });
const kind = (r: TfRead) => (r.reg === 1 ? "Trend" : r.reg === -1 ? "Range" : "Weak");

function Tile({ tf, read }: { tf: string; read: TfRead | null }) {
  if (!read) {
    return (
      <span className="text-muted-foreground/50" data-testid={`market-read-${tf}`}>
        {tf} ·
      </span>
    );
  }
  // In a range the direction score has not worked: the tile goes grey so it cannot pull one way.
  const ranging = read.reg === -1;
  return (
    <span
      title={`${tf}: ${kind(read)} · ADX ${Math.round(read.adx)} · RSI ${Math.round(read.rsi)} · band ${read.width.toFixed(1)} ATR${ranging ? ` · ${Math.round(read.rpos * 100)}% of the range` : ""}`}
      className="whitespace-nowrap"
      data-testid={`market-read-${tf}`}
    >
      <span className="text-muted-foreground">{tf}</span>{" "}
      <span className={ranging ? "text-muted-foreground" : "text-foreground"} style={ranging ? undefined : tint(read.score)}>
        {ranging ? "↔" : readArrow(read.score)} {signed(read.score)}
      </span>
      {read.marks && <span className="ml-0.5 text-muted-foreground">{read.marks}</span>}
    </span>
  );
}

export function MarketRead({ symbol, feed }: { symbol: string | null; feed: Feed }) {
  const m15 = useTerminalCandles(symbol, "15m", feed).data?.candles;
  const h1 = useTerminalCandles(symbol, "1h", feed).data?.candles;
  const h4 = useTerminalCandles(symbol, "4h", feed).data?.candles;
  const d1 = useTerminalCandles(symbol, "1d", feed).data?.candles;
  const r15 = useMemo(() => (m15 ? readTimeframe(m15) : null), [m15]);
  const r1 = useMemo(() => (h1 ? readTimeframe(h1) : null), [h1]);
  const r4 = useMemo(() => (h4 ? readTimeframe(h4) : null), [h4]);
  const rD = useMemo(() => (d1 ? readTimeframe(d1) : null), [d1]);
  const hz = horizons(r15, r1, r4, rD);
  if (!symbol) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 px-2 pb-1 font-mono text-[12px] leading-5" data-testid="market-read">
      <Tile tf="15m" read={r15} />
      <Tile tf="1h" read={r1} />
      <Tile tf="4h" read={r4} />
      <Tile tf="1D" read={rD} />
      {hz && (
        <span className="flex items-center gap-x-3 border-l border-border pl-4" title={`Each is two timeframes, the higher one 60%. Now: ${hz.turn}.`} data-testid="market-read-horizons">
          {(
            [
              ["Scalp", hz.scalp],
              ["Intraday", hz.intraday],
              ["Swing", hz.swing],
            ] as const
          ).map(([name, s]) => (
            <span key={name} className="whitespace-nowrap">
              <span className="text-muted-foreground">{name}</span> <span style={tint(s)}>{signed(s)}</span>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
