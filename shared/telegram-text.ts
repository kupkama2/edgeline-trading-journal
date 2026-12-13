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

export interface PriceAlert {
  id: number;
  coin: string;
  price: number;
  /** Fires when the price is at or above (`above`) or at or below the level: set from where the price was when it was made. */
  side: "above" | "below";
  text: string;
}

export const alertSide = (price: number, last: number): "above" | "below" => (price >= last ? "above" : "below");
export const alertHit = (a: Pick<PriceAlert, "price" | "side">, mid: number): boolean => (a.side === "above" ? mid >= a.price : mid <= a.price);
export const alertText = (a: PriceAlert, mid: number): string => `${a.coin} ${a.side === "above" ? "up to" : "down to"} ${px(a.price)}${a.text.trim() ? `\n${a.text.trim()}` : ""}\nnow ${px(mid)}`;
