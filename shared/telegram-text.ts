/** What a Telegram message says about a trade or a price alert. Pure, so the wording is tested. */

export interface ToldTrade {
  symbol: string;
  direction: string;
  account?: string | null;
  entryPrice: number;
  initialStop?: number | null;
  initialTarget?: number | null;
  exitPrice?: number | null;
  exitReason?: string | null;
}

const px = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(Number(v.toPrecision(6))));
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** R of the exit against the first stop, or null without one. */
function rOf(t: ToldTrade): number | null {
  if (!num(t.exitPrice) || !num(t.initialStop) || t.initialStop === t.entryPrice) return null;
  return ((t.exitPrice - t.entryPrice) * (t.direction === "long" ? 1 : -1)) / Math.abs(t.entryPrice - t.initialStop);
}

/** How a trade ended: the journal's own word when it has one, else read off where the exit was. */
export function endOf(t: ToldTrade): "stop" | "target" | "closed" {
  if (t.exitReason === "stop" || t.exitReason === "trailed") return "stop";
  if (t.exitReason === "target") return "target";
  if (!num(t.exitPrice)) return "closed";
  const near = (level: number | null | undefined) => num(level) && Math.abs(t.exitPrice! - level) <= Math.abs(level) * 0.001;
  if (near(t.initialTarget)) return "target";
  if (near(t.initialStop)) return "stop";
  return "closed";
}

export function openedText(t: ToldTrade): string {
  const parts = [`${t.symbol} ${t.direction} opened at ${px(t.entryPrice)}`];
  if (num(t.initialStop)) parts.push(`stop ${px(t.initialStop)}`);
  if (num(t.initialTarget)) parts.push(`target ${px(t.initialTarget)}`);
  return parts.join(" · ") + (t.account ? `\n${t.account}` : "");
}

export function closedText(t: ToldTrade): string {
  const end = endOf(t);
  const r = rOf(t);
  const head = `${t.symbol} ${t.direction}: ${end === "stop" ? "stop hit" : end === "target" ? "target hit" : "closed"}${num(t.exitPrice) ? ` at ${px(t.exitPrice)}` : ""}`;
  return head + (r != null ? ` · ${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}R` : "") + (t.account ? `\n${t.account}` : "");
}

/** Whose price an alert watches: the source the chart it was set on is drawn from. 'sheet' is the index futures, a quarter hour late. */
export type AlertFeed = "hyperliquid" | "binance" | "sheet";

export interface PriceAlert {
  id: number;
  coin: string;
  price: number;
  /** Fires when the price is at or above (`above`) or at or below the level: set from where the price was when it was made. */
  side: "above" | "below";
  text: string;
  /** Waits for a candle of this timeframe to close past the price. */
  closeTf?: string | null;
  feed?: string | null;
}

/** The timeframes a close can be waited for on, as Hyperliquid names them. */
export const ALERT_CLOSE_TFS = ["5m", "15m", "1h", "4h", "1d"] as const;
export type AlertCloseTf = (typeof ALERT_CLOSE_TFS)[number];
export const TF_MS: Record<AlertCloseTf, number> = { "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

export const alertSide = (price: number, last: number): "above" | "below" => (price >= last ? "above" : "below");
export const alertHit = (a: Pick<PriceAlert, "price" | "side">, mid: number): boolean => (a.side === "above" ? mid >= a.price : mid <= a.price);
/**
 * The latest candle of the alert's timeframe that has closed, made after the alert: did it close past the price?
 * Candles from before the alert do not count, so an alert set under a candle that already closed past does not fire at once.
 */
export function closeHit(a: Pick<PriceAlert, "price" | "side">, tf: AlertCloseTf, candles: { t: number; c: number }[], createdAt: number, now: number): number | null {
  const done = candles.filter((k) => k.t + TF_MS[tf] <= now && k.t + TF_MS[tf] > createdAt);
  const k = done[done.length - 1];
  return k && alertHit(a, k.c) ? k.c : null;
}
/**
 * A delayed market, read every so often: did any candle later than the last one `seen` trade at the price? The
 * wick counts, or a touch between two reads would be missed. Earlier candles do not count: the alert may be set
 * back to where the price just was. The one still forming then counts once it goes further than it had (`seen.ex`). Returns the last price.
 */
export function wickHit(a: Pick<PriceAlert, "price" | "side">, bars: { t: number; h: number; l: number; c: number }[], seen: { t: number; ex?: number | null }): number | null {
  const up = a.side === "above";
  const further = (k: { h: number; l: number }) => seen.ex != null && (up ? k.h > seen.ex : k.l < seen.ex);
  const later = bars.filter((k) => k.t > seen.t || (k.t === seen.t && further(k)));
  return later.some((k) => alertHit(a, up ? k.h : k.l)) ? later[later.length - 1].c : null;
}
export const alertText = (a: PriceAlert, mid: number): string => `${a.coin} ${a.closeTf ? `${a.closeTf} close ${a.side}` : a.side === "above" ? "up to" : "down to"} ${px(a.price)}${a.text.trim() ? `\n${a.text.trim()}` : ""}\nnow ${px(mid)}${a.feed === "sheet" ? " (15 min late)" : ""}`;
