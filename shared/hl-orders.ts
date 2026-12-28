/**
 * Hyperliquid orders, as the venue wants them written.
 *
 * Pure: a plan (which way, entry, stop, target, dollars at risk) becomes the order "wires" and the actions that
 * carry them. Nothing here signs or sends; server/hl-sign.ts signs and server/hl-trade.ts sends. The shapes and
 * the rounding follow the venue's own SDK, and the signing tests hold them to its published signatures.
 */

/** A number as the venue's wire string: at most 8 decimals, no trailing zeros, no exponent. */
export function hlWire(x: number): string {
  if (!Number.isFinite(x)) throw new Error("not a number");
  const rounded = x.toFixed(8);
  if (Math.abs(Number(rounded) - x) >= 1e-12) throw new Error(`${x} needs more than 8 decimals`);
  const s = rounded.includes(".") ? rounded.replace(/0+$/, "").replace(/\.$/, "") : rounded;
  return s === "-0" ? "0" : s;
}

/**
 * A perp's price as the venue accepts it: five significant figures and no more than (6 − szDecimals) decimals;
 * a whole number is always allowed. Rounded to the nearest.
 */
export function hlPrice(px: number, szDecimals: number): number {
  if (!(px > 0)) return px;
  const maxDec = Math.max(0, 6 - szDecimals);
  const whole = Math.floor(Math.log10(px)) + 1;
  const dec = Math.max(0, Math.min(maxDec, 5 - whole));
  // Five figures or more before the point: a whole number, however many figures that is.
  return Number(px.toFixed(whole >= 5 ? 0 : dec));
}

/** A size cut down (never up: the risk asked for is a ceiling) to the market's size step. */
export function hlSize(sz: number, szDecimals: number): number {
  const k = 10 ** szDecimals;
  return Math.floor(sz * k + 1e-9) / k;
}

export interface HlPlan {
  /** The venue's asset number (see hlAsset in shared/hyperliquid.ts). */
  asset: number;
  szDecimals: number;
  long: boolean;
  entry: number;
  stop: number;
  target: number | null;
  /** Dollars lost when the stop is hit, before fees. */
  risk: number;
}

export interface HlSized {
  entry: number;
  stop: number;
  target: number | null;
  size: number;
  /** What the stop costs at that size, and what the target pays. */
  loss: number;
  gain: number | null;
  notional: number;
  /** Why this cannot be sent; empty when it can. */
  problems: string[];
}

/** The venue refuses an order worth less than this many dollars. */
export const HL_MIN_NOTIONAL = 10;

/** The plan at the venue's rounding: prices, the size the risk buys, and what stops it being sent. */
export function sizeHlPlan(p: HlPlan): HlSized {
  const entry = hlPrice(p.entry, p.szDecimals);
  const stop = hlPrice(p.stop, p.szDecimals);
  const target = p.target == null ? null : hlPrice(p.target, p.szDecimals);
  const per = Math.abs(entry - stop);
  const size = per > 0 && p.risk > 0 ? hlSize(p.risk / per, p.szDecimals) : 0;
  const problems: string[] = [];
  if (!(entry > 0) || !(stop > 0)) problems.push("entry and stop are needed");
  else if (per === 0) problems.push("stop is at the entry");
  else if (p.long ? stop > entry : stop < entry) problems.push(`stop is on the wrong side for a ${p.long ? "long" : "short"}`);
  if (target != null && entry > 0 && (p.long ? target <= entry : target >= entry)) problems.push(`target is on the wrong side for a ${p.long ? "long" : "short"}`);
  if (!(p.risk > 0)) problems.push("risk is needed");
  else if (size === 0 && per > 0) problems.push("risk is too small for one step of size");
  else if (size * entry < HL_MIN_NOTIONAL) problems.push(`order is under the ${HL_MIN_NOTIONAL} dollar minimum`);
  return { entry, stop, target, size, loss: size * per, gain: target == null ? null : size * Math.abs(target - entry), notional: size * entry, problems };
}

export interface HlOrderWire {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: { limit: { tif: "Gtc" | "Alo" | "Ioc" } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: "tp" | "sl" } };
  /** The sender's own name for it: 16 bytes in hex. */
  c?: string;
}

/** How far past its trigger a stop or target may still fill: what the venue's own app gives its market ones. */
export const HL_EXIT_SLIPPAGE = 0.1;

/** Its `p` is the worst price it takes once triggered, market or not. At the trigger itself, a jump past it would leave it unfilled. */
const trigger = (asset: number, buy: boolean, px: number, size: number, tpsl: "tp" | "sl", szDecimals: number): HlOrderWire => ({
  a: asset,
  b: buy,
  p: hlWire(hlPrice(px * (buy ? 1 + HL_EXIT_SLIPPAGE : 1 - HL_EXIT_SLIPPAGE), szDecimals)),
  s: hlWire(size),
  r: true,
  t: { trigger: { isMarket: true, triggerPx: hlWire(px), tpsl } },
});

/**
 * A resting limit with its stop and, when there is one, its target: sent together ("normalTpsl"), the venue
 * holds the two exits until the entry fills and sizes them to what filled. The key order is the venue's.
 */
export function hlPlanOrders(asset: number, long: boolean, s: Pick<HlSized, "entry" | "stop" | "target" | "size">, szDecimals: number): HlOrderWire[] {
  const out: HlOrderWire[] = [{ a: asset, b: long, p: hlWire(s.entry), s: hlWire(s.size), r: false, t: { limit: { tif: "Gtc" } } }];
  if (s.target != null) out.push(trigger(asset, !long, s.target, s.size, "tp", szDecimals));
  out.push(trigger(asset, !long, s.stop, s.size, "sl", szDecimals));
  return out;
}

/** A stop or a target for a position that is already on: the venue ties it to the position's size ("positionTpsl"). */
export const hlExitOrder = (asset: number, long: boolean, px: number, size: number, tpsl: "tp" | "sl", szDecimals: number): HlOrderWire => trigger(asset, !long, px, size, tpsl, szDecimals);

/**
 * Part (or all) of a position closed now: a reduce-only limit that takes the book at once or not at all ("Ioc"),
 * priced past the mid by the slippage it may take, as the venue's own SDK closes at market.
 */
export function hlCloseOrder(asset: number, long: boolean, size: number, mid: number, szDecimals: number, slippage = 0.05): HlOrderWire {
  const px = hlPrice(long ? mid * (1 - slippage) : mid * (1 + slippage), szDecimals);
  return { a: asset, b: !long, p: hlWire(px), s: hlWire(size), r: true, t: { limit: { tif: "Ioc" } } };
}

export const hlOrderAction = (orders: HlOrderWire[], grouping: "na" | "normalTpsl" | "positionTpsl") => ({ type: "order" as const, orders, grouping });
export const hlCancelAction = (cancels: { asset: number; oid: number }[]) => ({ type: "cancel" as const, cancels: cancels.map((c) => ({ a: c.asset, o: c.oid })) });
/** An order replaced in place: same id slot at the venue, new price or size. */
export const hlModifyAction = (modifies: { oid: number; order: HlOrderWire }[]) => ({ type: "batchModify" as const, modifies });
export const hlLeverageAction = (asset: number, isCross: boolean, leverage: number) => ({ type: "updateLeverage" as const, asset, isCross, leverage: Math.round(leverage) });

/** What the venue answered for each order of an action, in a word. */
export function hlStatusWord(s: unknown): { ok: boolean; text: string; oid: number | null } {
  if (s === "waitingForFill" || s === "waitingForTrigger") return { ok: true, text: "held", oid: null };
  if (s === "success") return { ok: true, text: "done", oid: null };
  const o = s as any;
  if (o?.error) return { ok: false, text: String(o.error), oid: null };
  if (o?.resting) return { ok: true, text: "resting", oid: Number(o.resting.oid) };
  if (o?.filled) return { ok: true, text: `filled at ${o.filled.avgPx}`, oid: Number(o.filled.oid) };
  return { ok: false, text: typeof s === "string" ? s : JSON.stringify(s), oid: null };
}
