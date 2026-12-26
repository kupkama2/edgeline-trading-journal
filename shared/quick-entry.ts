/**
 * The journal's one-line entry bar, decided.
 *
 * The bar is the short way to log the common trade: a symbol, three prices
 * and a size. It is not a second entry form. It takes exactly the decisions
 * the full form takes, from the same helpers (the contract table, the
 * direction read off the levels, the rule that a live trade owes a stop),
 * and anything it cannot decide safely it does not decide: it hands what was
 * typed to the full form instead, which is where the gate, a contract's
 * size, a screenshot and a trade already closed are dealt with.
 *
 * So there are three answers here: the trade to save, a sentence about what
 * is wrong with what was typed, or a reason to open the full form.
 */
import { contractFor, looksLikeFuturesContract } from "./symbols";
import { conflictWarning, directionWarning, readDirection } from "./direction";
import { parseTypedNumber } from "./loose-number";
import { missingRisk } from "./trade-helpers";

export type SizeUnit = "base" | "quote";

/** An empty or half-typed box is not a price: Number("") is 0, and a zero is a level. */
export const priceOrNull = (v: unknown): number | null => {
  if (typeof v === "number") return isFinite(v) ? v : null;
  return parseTypedNumber(String(v ?? ""));
};

export interface UnitRead {
  /** The unit the size is typed in unless the owner picks the other. */
  unit: SizeUnit;
  /** A listed contract is bought in contracts and nothing else. */
  fixed: boolean;
  /** What the unit is called beside the box. */
  label: (unit: SizeUnit) => string;
  /**
   * Written like a contract, or logged before as one, and not in the table:
   * its size per contract has to be told, which the full form asks for.
   */
  needsContractSize: boolean;
}

/**
 * The unit a symbol is sized in, by the full form's own rule: a listed
 * contract in contracts; anything else in dollars, the far commoner case
 * for an unlisted ticker, unless it is written or remembered as a contract.
 */
export function unitFor(symbol: string | null | undefined, remembered: number | null): UnitRead {
  const sym = (symbol ?? "").trim();
  const spec = contractFor(sym);
  if (spec) return { unit: "base", fixed: true, label: () => "contracts", needsContractSize: false };
  const contractLike = Boolean(sym) && ((remembered != null && remembered !== 1) || looksLikeFuturesContract(sym));
  const coin = sym.toUpperCase().replace(/(USDT|USDC|USD|-PERP|PERP)$/, "") || "units";
  return {
    unit: contractLike ? "base" : "quote",
    fixed: contractLike,
    label: (u) => (contractLike ? "contracts" : u === "quote" ? "USD" : coin),
    needsContractSize: contractLike,
  };
}

export interface QuickInput {
  symbol: string;
  /** What the side buttons say. */
  direction: "long" | "short";
  /** Whether the owner pressed one; until then the side is read off the levels. */
  directionPicked: boolean;
  entry: string;
  stop: string;
  target: string;
  size: string;
  /** The unit picked beside the size box; null while the symbol's own is in force. */
  unit: SizeUnit | null;
  entryType: "limit" | "market" | null;
}

export interface QuickContext {
  /** The entry gate is on: it is answered on the full form, never skipped here. */
  gateRequired: boolean;
  /** The tilt guard has something to say about this entry: the full form says it. */
  tiltGuarded: boolean;
  /** What one contract of this symbol was worth the last time it was logged. */
  remembered: number | null;
  styleId: number | null;
  account: string | null;
  source: string | null;
  /** ISO, the moment of logging. */
  now: string;
}

export interface QuickTrade {
  symbol: string;
  direction: "long" | "short";
  size: number;
  sizeUnit: SizeUnit;
  entryPrice: number;
  initialStop: number;
  initialTarget: number | null;
  entryType: "limit" | "market" | null;
  styleId: number | null;
  account: string | null;
  source: string | null;
  entryTime: string;
  status: "open";
  tilt: false;
  gate: null;
}

export type QuickAnswer =
  | { kind: "save"; trade: QuickTrade }
  /** Something typed is wrong or missing: said beside the bar, nothing saved. */
  | { kind: "fix"; message: string }
  /** The full form is where this one is finished. */
  | { kind: "handoff"; reason: string };

/** The side in force: the one pressed, else the one the levels describe, else what the buttons show. */
export function sideOf(v: Pick<QuickInput, "direction" | "directionPicked" | "entry" | "stop" | "target">): "long" | "short" {
  if (v.directionPicked) return v.direction;
  return readDirection(priceOrNull(v.entry), priceOrNull(v.stop), priceOrNull(v.target)).implied ?? v.direction;
}

/** Risk and reward as the bar shows them while it is typed: 1R is entry to stop. */
export function quickPreview(v: Pick<QuickInput, "entry" | "stop" | "target">): { rr: number | null } | null {
  const e = priceOrNull(v.entry);
  const s = priceOrNull(v.stop);
  const t = priceOrNull(v.target);
  if (e == null || s == null) return null;
  const risk = Math.abs(e - s);
  if (!(risk > 0)) return null;
  return { rr: t == null ? null : Math.abs(t - e) / risk };
}

export function quickEntry(v: QuickInput, ctx: QuickContext): QuickAnswer {
  const symbol = v.symbol.trim().toUpperCase();
  if (!symbol) return { kind: "fix", message: "Which symbol?" };
  const entryPrice = priceOrNull(v.entry);
  const initialStop = priceOrNull(v.stop);
  const initialTarget = priceOrNull(v.target);
  if (entryPrice == null || !(entryPrice > 0)) return { kind: "fix", message: "An entry price is needed." };
  // Text that is no number is not an empty box: saved as none, the level would be lost without a word.
  if (initialStop == null && v.stop.trim()) return { kind: "fix", message: "The stop is not a number." };
  if (initialTarget == null && v.target.trim()) return { kind: "fix", message: "The target is not a number." };
  if ((initialStop != null && !(initialStop > 0)) || (initialTarget != null && !(initialTarget > 0))) return { kind: "fix", message: "A level cannot be zero or less: clear the box if there is none." };

  // The same sentences the full form says, from the same reader.
  const read = readDirection(entryPrice, initialStop, initialTarget);
  const conflict = conflictWarning(read);
  if (conflict) return { kind: "fix", message: conflict };
  const direction = sideOf(v);
  const mismatch = directionWarning(direction, read);
  if (mismatch) return { kind: "fix", message: mismatch };

  // The server's rule, asked first: a live plan trade owes a stop. Without one it is a tilt trade, and that is the full form's to say.
  if (initialStop == null || missingRisk({ status: "open", initialStop, initialTarget, tilt: false }).length) return { kind: "handoff", reason: "No stop: a trade with no plan is logged on the full form, as tilt." };
  if (initialStop === entryPrice) return { kind: "fix", message: "The stop is at the entry: 1R would be nothing." };

  const size = priceOrNull(v.size);
  if (size == null || !(size > 0)) return { kind: "fix", message: "A size is needed." };

  const unit = unitFor(symbol, ctx.remembered);
  if (unit.needsContractSize) return { kind: "handoff", reason: `${symbol} is written like a contract the journal has no size for: the full form asks what one is worth.` };
  if (ctx.gateRequired) return { kind: "handoff", reason: "The gate comes first: it is answered on the full form." };
  if (ctx.tiltGuarded) return { kind: "handoff", reason: "The tilt guard has something to say about this one: the full form says it." };

  return {
    kind: "save",
    trade: {
      symbol,
      direction,
      size,
      // A listed contract is in contracts whatever was picked; otherwise what the owner picked, else the symbol's own.
      sizeUnit: unit.fixed ? unit.unit : (v.unit ?? unit.unit),
      entryPrice,
      initialStop,
      initialTarget,
      entryType: v.entryType,
      styleId: ctx.styleId,
      account: ctx.account?.trim() || null,
      source: ctx.source?.trim() || null,
      entryTime: ctx.now,
      status: "open",
      tilt: false,
      gate: null,
    },
  };
}

/** What was typed, as the full form's draft: the form opens holding it, the unit included. */
export function quickDraft(v: QuickInput, ctx: Pick<QuickContext, "remembered" | "source">, entryTimeLocal: string): string {
  const unit = unitFor(v.symbol, ctx.remembered);
  return JSON.stringify({
    form: { symbol: v.symbol.trim().toUpperCase(), direction: sideOf(v), size: v.size.trim(), entryPrice: v.entry.trim(), initialStop: v.stop.trim(), initialTarget: v.target.trim(), entryTime: entryTimeLocal, notes: "", rationale: "" },
    lifecycle: "open",
    sizeUnit: unit.fixed ? unit.unit : (v.unit ?? unit.unit),
    extraTps: [],
    source: ctx.source ?? "",
    entryType: v.entryType,
    styleId: null,
    directionPicked: v.directionPicked,
    exitPrice: "",
    exitReason: null,
    closeNote: "",
    gate: null,
  });
}
