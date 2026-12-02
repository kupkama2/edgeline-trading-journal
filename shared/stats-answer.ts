/**
 * The Stats page's answer, before its evidence.
 *
 * Every card on the page is a slice of the same record, and reading them all
 * to learn "am I up, and why" is the work the page should do. This picks
 * the answer out of the slices that already exist: what the record adds up
 * to, the four numbers that describe it, and the groups of trades that are
 * making the result and the ones taking from it.
 *
 * It names a group only when the record can carry the claim: enough
 * measured trades in it, enough R for it to matter, and a group that is not
 * simply the whole record under another name. When nothing clears that bar
 * the sentence says what is missing; it never fills the gap.
 *
 * In R throughout. R needs no account size, so the block reads the same
 * with amounts hidden, and nothing here carries money.
 */
import type { MistakeTag, TradeWithTags } from "./schema";
import { aggregate, fmtR } from "./metrics";
import { byEntryType, byHour, byMistake, bySetup, bySymbol, closedTrades, sliceBy, type Slice } from "./breakdowns";
import { drawdown } from "./streaks";
import { managementEdge } from "./management";

/** Measured trades a group needs before it may be named as working or costing. */
export const ANSWER_MIN_TRADES = 5;
/** A habit (a tag, tilt, a management row) is rarer by nature: three is a pattern. */
export const ANSWER_MIN_HABIT = 3;
/** Summed R, either way, below which a group is noise beside the total. */
export const ANSWER_MIN_R = 0.5;
/** No more than this many groups a side, and no more than two of one kind. */
export const ANSWER_ROWS = 4;

export type FactorKind = "setup" | "entry" | "hour" | "symbol" | "habit" | "management";

export interface Factor {
  id: string;
  kind: FactorKind;
  /** Reads after "from" or "by": "limit entries", "BTC", "entries at 14:00". */
  label: string;
  totalR: number;
  trades: number;
  /** Null for a management row, which is a difference against the plan and not a set of results. */
  winRate: number | null;
  /** Of the largest row on its side, 0 to 1: the bar's length. */
  share: number;
}

export interface StatsAnswer {
  /** Closed trades in view, and those of them with an R. */
  trades: number;
  measured: number;
  totalR: number;
  winRate: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  /** The deepest fall from a high, by day. Null when the curve never fell. */
  drawdown: { r: number; troughDay: string; days: number; recovered: boolean } | null;
  working: Factor[];
  costing: Factor[];
  sentence: string;
}

type Row = Omit<Factor, "share">;

const KIND_ORDER: FactorKind[] = ["setup", "entry", "hour", "symbol", "habit", "management"];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function fromSlices(kind: FactorKind, slices: Slice[], label: (s: Slice) => string, min: number): Row[] {
  return slices
    .filter((s) => s.measured >= min && Math.abs(s.totalR) >= ANSWER_MIN_R)
    .map((s) => ({ id: `${kind}:${s.key}`, kind, label: label(s), totalR: s.totalR, trades: s.measured, winRate: s.measured ? s.wins / s.measured : null }));
}

/** The largest first; a tie goes to the group with more trades behind it, then by kind and name, so the order never depends on the order trades arrived in. */
function ranked(rows: Row[], sign: 1 | -1): Factor[] {
  const side = rows
    .filter((r) => (sign === 1 ? r.totalR > 0 : r.totalR < 0))
    .sort((a, b) => Math.abs(b.totalR) - Math.abs(a.totalR) || b.trades - a.trades || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.label.localeCompare(b.label));
  const kept: Row[] = [];
  const perKind: Partial<Record<FactorKind, number>> = {};
  for (const r of side) {
    const n = perKind[r.kind] ?? 0;
    if (n >= 2) continue;
    perKind[r.kind] = n + 1;
    kept.push(r);
    if (kept.length >= ANSWER_ROWS) break;
  }
  const top = kept.length ? Math.abs(kept[0].totalR) : 1;
  return kept.map((r) => ({ ...r, share: top > 0 ? Math.abs(r.totalR) / top : 0 }));
}

export function statsAnswer(trades: TradeWithTags[], tags: MistakeTag[] = []): StatsAnswer {
  const closed = closedTrades(trades);
  const a = aggregate(closed);
  const dd = drawdown(closed);
  const totalR = a.measured ? a.expectancyR * a.measured : 0;

  /* A group that holds every measured trade says nothing the total has not. */
  const partial = (s: Slice) => s.measured < a.measured;
  const rows: Row[] = [
    ...fromSlices("setup", bySetup(closed).filter(partial), (s) => `“${s.label}” setups`, ANSWER_MIN_TRADES),
    ...fromSlices("entry", byEntryType(closed).filter((s) => s.key !== "" && partial(s)), (s) => `${s.label.toLowerCase()} entries`, ANSWER_MIN_TRADES),
    ...fromSlices("hour", byHour(closed).filter(partial), (s) => `entries at ${s.label}`, ANSWER_MIN_TRADES),
    ...fromSlices("symbol", bySymbol(closed).filter(partial), (s) => s.label, ANSWER_MIN_TRADES),
    ...fromSlices("habit", byMistake(closed, tags).filter(partial), (s) => `trades tagged “${s.label}”`, ANSWER_MIN_HABIT),
    ...fromSlices(
      "habit",
      sliceBy(closed, (t) => (t.tilt === true ? { key: "tilt", label: "tilt" } : null)).filter(partial),
      () => "tilt trades",
      ANSWER_MIN_HABIT,
    ),
  ];
  const mgmt = managementEdge(closed);
  for (const b of [...mgmt.edges, ...mgmt.leaks]) {
    if (b.trades < ANSWER_MIN_HABIT || Math.abs(b.r) < ANSWER_MIN_R) continue;
    rows.push({ id: `management:${b.id}`, kind: "management", label: `management: ${b.label.charAt(0).toLowerCase()}${b.label.slice(1)}`, totalR: b.r, trades: b.trades, winRate: null });
  }

  const working = ranked(rows, 1);
  const costing = ranked(rows, -1);
  const of = (f: Factor) => `${f.label} (${fmtR(f.totalR, 1)} over ${f.trades})`;

  let sentence: string;
  if (closed.length === 0) sentence = "No closed trades in this view yet: the answer starts with the first one.";
  else if (a.measured === 0) sentence = `${plural(closed.length, "closed trade", "closed trades")}, none with a stop, so there is no R to add up. Log the stop and the answer appears.`;
  else {
    const head = `${totalR >= 0 ? "Up" : "Down"} ${Math.abs(totalR).toFixed(1)}R over ${plural(a.measured, "trade", "trades")}.`;
    const w = working[0];
    const c = costing[0];
    if (w && c) sentence = `${head} The most comes from ${of(w)}; the most is given back by ${of(c)}.`;
    else if (w) sentence = `${head} The most comes from ${of(w)}. Nothing has cost enough, over enough trades, to name.`;
    else if (c) sentence = `${head} The most is given back by ${of(c)}. Nothing has paid enough, over enough trades, to name.`;
    else sentence = `${head} Where it comes from cannot be said yet: no setup, entry type, hour or symbol has ${ANSWER_MIN_TRADES} measured trades and half an R to its name.`;
  }

  return {
    trades: closed.length,
    measured: a.measured,
    totalR,
    winRate: a.measured ? a.winRate : null,
    avgWinR: a.measured && a.wins > 0 ? a.avgWinnerR : null,
    avgLossR: a.measured && a.losses > 0 ? a.avgLoserR : null,
    drawdown: dd.maxDrawdownR > 0 && dd.troughDay ? { r: dd.maxDrawdownR, troughDay: dd.troughDay, days: dd.troughLengthDays, recovered: dd.recovered } : null,
    working,
    costing,
    sentence,
  };
}
