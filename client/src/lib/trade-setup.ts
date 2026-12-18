/**
 * "Set it up": a trade that exists as a picture (a position drawn with the long or short tool, the chat's version
 * of a setup, a trade read off a pasted chart) handed to the Terminal's order ticket, which opens filled in with
 * it. Only the risk is left to choose. Nothing is sent by this: the ticket's own two clicks do that.
 */
export interface TradeSetup {
  /** The market as the chart names it: BTC, HYPE, xyz:GOLD. */
  coin: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  /** Where it came from: his own drawing (already a box on the chart) or anything else (drawn as a box by the ticket). */
  from: "drawn" | "ai" | "chat" | "watch";
  /** Risk in dollars per venue, when it was named (the chat filling the ticket at his word). */
  risk?: { hl?: number; ownit?: number };
  /** Open the ticket armed: the Send button already asks for the one confirm click. Nothing is sent without it. */
  arm?: boolean;
  /** The entry follows a level on the venue ("fib:<rule>:<coeff>", "vwap:day"). The stop may then be 0: his to set. */
  peg?: string;
}

export const SETUP_EVENT = "edgeline:trade-setup";
let waiting: TradeSetup | null = null;

const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
/** The setup when it is one: prices there, the stop on the losing side, a target (if any) on the winning one. */
export function validSetup(s: TradeSetup): TradeSetup | null {
  if (!s.coin || !ok(s.entry)) return null;
  if (s.peg && !ok(s.stop)) return { ...s, stop: 0, target: null };
  if (!ok(s.stop)) return null;
  const dir = s.side === "long" ? 1 : -1;
  if ((s.entry - s.stop) * dir <= 0) return null;
  const target = ok(s.target) && (s.target - s.entry) * dir > 0 ? s.target : null;
  return { ...s, target };
}

/** Hand a trade to the ticket. Kept until the Terminal takes it, so it survives the walk from another page. */
export function setUpTrade(s: TradeSetup): boolean {
  const v = validSetup(s);
  if (!v) return false;
  waiting = v;
  window.dispatchEvent(new Event(SETUP_EVENT));
  return true;
}
/** The trade waiting for the ticket, once. */
export function takeSetup(): TradeSetup | null {
  const s = waiting;
  waiting = null;
  return s;
}
