/**
 * What the Call Sheet page works out from its documents: who said what
 * about each instrument on a day, whether they agree, and what price did
 * at each level afterwards.
 *
 * Kept free of the page so the same reading can be tested, and so the
 * scoring matches the one the daily run stores on the levels.
 */
import type { CandleDoc } from "./call-sheet";

export interface CallLevel {
  kind?: string;
  label?: string;
  note?: string;
  price?: number | string | null;
  priceHigh?: number | null;
  src?: string;
  horizon?: string;
  score?: boolean;
  outcome?: LevelOutcome | null;
  scalp?: Record<string, any> | null;
  [k: string]: unknown;
}
export interface CallItem {
  instrument: string;
  bias?: string;
  context?: string;
  at?: string;
  levels?: CallLevel[];
  [k: string]: unknown;
}
export interface CallDoc {
  id: string;
  date: string;
  source: string;
  at?: string;
  format?: string;
  headline?: string;
  link?: string;
  items?: CallItem[];
  [k: string]: unknown;
}
export interface CoachTrade {
  id: string;
  source: string;
  instrument: string;
  status: string;
  side?: string;
  direction?: string;
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  date?: string;
  openedAt?: string;
  closedAt?: string;
  [k: string]: unknown;
}
/** A coach, as the `meta/sources` document names them. Kept as data, not code: who is followed is the reader's own business. */
export interface CoachSource {
  name: string;
  short?: string;
  group?: string;
}
export type Tier = "t1" | "other" | "muted";

export interface CallCtx {
  calls: CallDoc[];
  trades: CoachTrade[];
  candles: Record<string, CandleDoc>;
  sources: Record<string, CoachSource>;
  /** Coaches hidden on this device. */
  hidden: ReadonlySet<string>;
  tiers: Record<string, Tier>;
  untracked: { trades: ReadonlySet<string>; coaches: ReadonlySet<string> };
  /** Milliseconds. */
  now: number;
}

/** Every coach id there is anything from, named ones first in their given order. */
export function coachIds(ctx: Pick<CallCtx, "calls" | "trades" | "sources">): string[] {
  const out = Object.keys(ctx.sources);
  const seen = new Set(out);
  const add = (id?: string) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };
  ctx.calls.forEach((c) => add(c.source));
  ctx.trades.forEach((t) => add(t.source));
  return out;
}
export const coachName = (ctx: Pick<CallCtx, "sources">, id: string): string => ctx.sources[id]?.name ?? id;
export const coachShort = (ctx: Pick<CallCtx, "sources">, id: string): string => ctx.sources[id]?.short ?? id.replace(/^[a-z]+-/, "").slice(0, 5).toUpperCase();
/** One of sixteen series colours, steady for a coach as long as the list's order is. */
const colorOrder = new WeakMap<object, Map<string, number>>();
export const coachColorIndex = (ctx: Pick<CallCtx, "calls" | "trades" | "sources">, id: string): number => {
  // The order is worked out once for a list of calls, not once for every name drawn.
  let order = colorOrder.get(ctx.calls);
  if (!order || (order as any).trades !== ctx.trades || (order as any).sources !== ctx.sources) {
    order = new Map(coachIds(ctx).map((x, i) => [x, i]));
    (order as any).trades = ctx.trades;
    (order as any).sources = ctx.sources;
    colorOrder.set(ctx.calls, order);
  }
  return Math.max(0, order.get(id) ?? 0) % 16;
};

export const tierOf = (ctx: Pick<CallCtx, "tiers">, id: string): Tier => ctx.tiers[id] ?? "other";
export const hasT1 = (ctx: Pick<CallCtx, "tiers">): boolean => Object.values(ctx.tiers).includes("t1");
/** With no first-tier coach chosen, every coach counts as one. */
export const isT1 = (ctx: Pick<CallCtx, "tiers">, id: string): boolean => !hasT1(ctx) || tierOf(ctx, id) === "t1";
export const isHidden = (ctx: Pick<CallCtx, "hidden" | "tiers">, id: string): boolean => ctx.hidden.has(id) || ctx.tiers[id] === "muted";
export const isUntracked = (ctx: Pick<CallCtx, "untracked">, t: Pick<CoachTrade, "id" | "source">): boolean => ctx.untracked.trades.has(t.id) || ctx.untracked.coaches.has(t.source);

/* ------------------------------ instruments ------------------------------ */

const INST_ORDER = ["BTC", "ES", "NQ", "ETH", "SOL", "HYPE", "ZEC", "INJ", "YM", "XAU", "XAG", "NVDA", "AAPL", "ELF", "MRNA", "SPACEX", "DXY", "EURUSD", "AUDUSD", "AUDCAD", "USDJPY", "GBPUSD"];
const TOP = ["BTC", "ES", "NQ"];
export const CALL_CRYPTO: ReadonlySet<string> = new Set("ETH SOL HYPE ZEC INJ XRP DOGE BNB ADA AVAX LINK SUI TAO PEPE AAVE ENA LTC TON NEAR UNI ATOM POL PYTH LIT EIGEN ONDO BLUR PUMP MON LDO PENDLE TIA JTO CRO TRUMP PIEVERSE FARTCOIN XMR ASTER VIRTUAL WLD SEI BERA JUP BCH TRX ARB OP APT XPL PENGU DOT FIL HBAR XLM ALGO RENDER FET ICP IMX STRK".split(" "));
export const CALL_FX: ReadonlySet<string> = new Set(["EURUSD", "AUDUSD", "AUDCAD", "USDJPY", "GBPUSD", "USDCAD", "USDCHF", "NZDUSD", "EURJPY", "GBPJPY", "EURGBP"]);
/** BTC, ES and NQ first; then other crypto; then equities and the rest; forex last. */
export const instPriority = (k: string): number => (TOP.includes(k) ? 0 : CALL_CRYPTO.has(k) ? 1 : CALL_FX.has(k) ? 3 : 2) * 100 + (INST_ORDER.indexOf(k) < 0 ? 99 : INST_ORDER.indexOf(k));
export const sortInstruments = (keys: string[]): string[] => keys.slice().sort((a, b) => instPriority(a) - instPriority(b) || a.localeCompare(b));
export const INST_NAME: Record<string, string> = { ES: "ES · S&P 500", NQ: "NQ · Nasdaq 100", YM: "YM · Dow Jones", DXY: "Dollar index", BTC: "Bitcoin", ETH: "Ethereum", XAU: "Gold", XAG: "Silver", ZEC: "Zcash", HYPE: "Hyperliquid", INJ: "Injective", NVDA: "Nvidia", ELF: "e.l.f. Beauty", MRNA: "Moderna", AAPL: "Apple", SPCX: "SpaceX", TSLA: "Tesla", WTI: "Crude oil", PUMP: "Pump.fun", TRUMP: "Official Trump", ASML: "ASML", GOOGL: "Alphabet", INTC: "Intel", SNDK: "Sandisk", BAC: "Bank of America", QQQ: "Nasdaq 100 ETF", AVAX: "Avalanche", SOL: "Solana" };
const DEC: Record<string, number> = { ES: 2, NQ: 2, YM: 0, DXY: 3, EURUSD: 4, XAU: 1, XAG: 2, BTC: 0, ETH: 1, ZEC: 1, HYPE: 2, AUDUSD: 4, AUDCAD: 4, INJ: 2, NVDA: 2, ELF: 2, MRNA: 2, AAPL: 2 };
export const CARRY_DAYS = 4;

/** Decimals from the size of the price, so 0.002915 is not shown as 0. */
const autoDec = (n: number): number => {
  const a = Math.abs(n || 0);
  return a === 0 || a >= 1 ? 2 : a >= 0.01 ? 4 : a >= 0.0001 ? 6 : 8;
};
export const fmtCallPrice = (n: unknown, inst: string): string => (typeof n === "number" ? n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: DEC[inst] ?? autoDec(n) }) : "n/a");
/** A distance in price, with enough decimals for a small one to show. */
export const fmtCallDist = (n: unknown, inst: string): string => (typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: Math.max(DEC[inst] ?? 2, n < 0.0001 ? 8 : n < 0.01 ? 6 : n < 1 ? 4 : n < 10 ? 2 : n < 100 ? 1 : 0) }) : "n/a");
export const biasText = (b?: string): string => ({ bearish: "Bearish", bullish: "Bullish", "two-sided": "Two-sided", none: "No bias" } as Record<string, string>)[b ?? ""] ?? "No bias";
export const levelMid = (l: CallLevel): number | null => (typeof l.price !== "number" ? null : l.priceHigh ? (l.price + l.priceHigh) / 2 : l.price);
export const dayDiff = (a: string, b: string): number => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 864e5);
export const median = (a: number[]): number | null => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The days there are calls for, newest first. */
export const callDates = (calls: CallDoc[]): string[] => Array.from(new Set(calls.map((c) => c.date))).sort().reverse();
export function lastPrice(candles: Record<string, CandleDoc>, inst: string): number | null {
  const c = candles[inst];
  return c?.c?.length ? c.c[c.c.length - 1] : null;
}

/* ---------------------------------- board -------------------------------- */

export interface BoardRow {
  src: string;
  call: CallDoc;
  it: CallItem;
  /** The call is from an earlier day than the one shown. */
  stale: boolean;
  levels: CallLevel[];
  lvStale: boolean;
  lvDate: string;
  lvAt?: string;
  /** Talked about in the last day (or on the day shown), or the coach has a trade open on it. */
  fresh: boolean;
}
export interface Board {
  by: Record<string, BoardRow[]>;
  /** Instruments left out because nothing about them is live. */
  older: number;
}

/**
 * For a day: per instrument, the latest item from each coach, today's or
 * carried from the last few days. Levels are carried from an older call
 * when the latest gave none.
 */
export function board(ctx: CallCtx, day: string, showOld = false): Board {
  const by: Record<string, BoardRow[]> = {};
  const ref = day === callDates(ctx.calls)[0] ? ctx.now : Date.parse(`${day}T23:59:59Z`);
  for (const src of coachIds(ctx)) {
    if (isHidden(ctx, src)) continue;
    const mine = ctx.calls.filter((c) => c.source === src && c.date <= day && dayDiff(day, c.date) <= 10).sort((a, b) => b.date.localeCompare(a.date));
    const seen = new Set<string>();
    for (const call of mine) {
      for (const it of call.items ?? []) {
        if (seen.has(it.instrument)) continue;
        seen.add(it.instrument);
        let levels = it.levels ?? [];
        let lvDate = call.date;
        let lvAt = it.at ?? call.at;
        if (!levels.length) {
          const older = mine.find((c) => c.date < call.date && (c.items ?? []).some((i) => i.instrument === it.instrument && (i.levels ?? []).length));
          const oi = older?.items?.find((i) => i.instrument === it.instrument);
          if (older && oi) {
            levels = oi.levels ?? [];
            lvDate = older.date;
            lvAt = oi.at ?? older.at;
          }
        }
        const t = Date.parse(it.at ?? call.at ?? `${call.date}T12:00:00Z`);
        const running = ctx.trades.some((x) => x.status === "open" && x.source === src && x.instrument === it.instrument && !isUntracked(ctx, x));
        const fresh = call.date === day || ref - t <= 864e5 || running;
        if (!fresh && dayDiff(day, call.date) > CARRY_DAYS) continue;
        (by[it.instrument] ??= []).push({ src, call, it, stale: call.date < day, levels, lvStale: lvDate < day, lvDate, lvAt, fresh });
      }
    }
  }
  const all = Object.keys(by).length;
  if (!showOld) {
    Object.keys(by).forEach((k) => {
      by[k] = by[k].filter((r) => r.fresh);
      if (!by[k].length) delete by[k];
    });
  }
  return { by, older: showOld ? 0 : all - Object.keys(by).length };
}

export interface Consensus {
  cls: "none" | "bearish" | "bullish" | "mixed";
  txt: string;
}
export function consensus(rows: BoardRow[]): Consensus {
  const b = rows.map((r) => r.it.bias).filter((x): x is string => !!x && x !== "none");
  if (!b.length) return { cls: "none", txt: "No bias given" };
  const n = (k: string) => b.filter((x) => x === k).length;
  const be = n("bearish");
  const bu = n("bullish");
  if (be === b.length) return { cls: "bearish", txt: b.length > 1 ? `Bearish · ${be} of ${b.length}` : "Bearish" };
  if (bu === b.length) return { cls: "bullish", txt: b.length > 1 ? `Bullish · ${bu} of ${b.length}` : "Bullish" };
  if (!be && !bu) return { cls: "mixed", txt: "Two-sided" };
  const ts = b.length - be - bu;
  return { cls: "mixed", txt: `Split · ${[be ? `${be} bearish` : "", bu ? `${bu} bullish` : "", ts ? `${ts} two-sided` : ""].filter(Boolean).join(", ")}` };
}

export type BoardLevel = CallLevel & { src: string; lvStale: boolean; lvDate: string; lvAt?: string };
export function allLevels(rows: BoardRow[]): BoardLevel[] {
  const out: BoardLevel[] = [];
  rows.forEach((r) => r.levels.forEach((l) => out.push({ ...l, src: r.src, lvStale: r.lvStale, lvDate: r.lvDate, lvAt: r.lvAt })));
  return out;
}

/* --------------------------------- scoring ------------------------------- */

export interface LevelOutcome {
  status?: "waiting" | "not_reached" | "held" | "broke" | "stalled" | "testing" | "front_run" | string;
  side?: string;
  refPrice?: number;
  threshold?: number;
  closest?: number | null;
  touchedAt?: number;
  overshoot?: number;
  bounce?: number;
  overshootPct?: number;
  bouncePct?: number;
  laterBroke?: boolean;
  laterBrokeAt?: number;
  reactionComplete?: boolean;
  scalp?: boolean;
  b15?: number;
  reversal?: number;
  tf?: unknown;
}

/** How far through a level counts as a break, and how far back as a hold, as a fraction of price. */
export const LEVEL_THRESH: Record<string, number> = { ES: 0.002, NQ: 0.002, YM: 0.002, XAU: 0.002, XAG: 0.003, BTC: 0.006, ETH: 0.006, ZEC: 0.01, HYPE: 0.01, INJ: 0.01, NVDA: 0.005, ELF: 0.006, MRNA: 0.006, AAPL: 0.004 };
const DAY_W = 86400;
const SWING_W = 864000;
const REACT_W = 21600;
const FINAL = new Set(["held", "broke", "stalled", "not_reached"]);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const r3 = (x: number) => Math.round(x * 1e3) / 1e3;

/**
 * Scores already worked out. The same level on the same document is not scored twice (`had`), and an outcome
 * that can no longer change is kept for the instrument, across the documents that follow one another (`Kept`):
 * the price moving in the last bar, or a new bar, re-scores only the levels still open.
 *
 * An outcome is kept with the number of leading bars it rests on: the bars up to the first one that ends at or
 * past the level's window (or its six hours of reaction). Later bars start past that, so the scoring never reads
 * their prices, and any document with the same leading bars gives the same outcome. That needs bars a full bar
 * apart and in order (`regular`); a document that is not is scored on its own, as before. The leading bars a
 * document shares with the kept ones are counted bar by bar, never assumed: bars rewritten or dropped off the
 * front share fewer, and what rested on the others is scored again.
 */
const COLS = ["t", "o", "h", "l", "c"] as const;
interface Kept {
  tf: number;
  /** The bars the kept outcomes were read from: a copy, so nothing done to a document later reaches them. */
  bars: Record<(typeof COLS)[number], unknown[]>;
  /** Goes up whenever `bars` change. */
  gen: number;
  /** No kept outcome rests on more bars than this. */
  top: number;
  map: Map<string, { o: LevelOutcome; bars: number }>;
}
interface Seen {
  had: Map<string, LevelOutcome | null>;
  /** Bars in order of time. */
  ordered: boolean;
  /** Null when the bars are not regular. */
  kept: Kept | null;
  /** How many leading bars this document shares with the kept ones, as of `gen`. */
  same: number;
  gen: number;
}
const kept = new Map<string, Kept>();
const scored = new WeakMap<CandleDoc, Seen>();
/** How many leading bars of a document are the kept ones, bar for bar. */
function sameBars(k: Kept, cd: CandleDoc): number {
  if (k.tf !== cd.tf) return 0;
  const n = Math.min(k.bars.t.length, cd.t.length);
  let i = 0;
  while (i < n && COLS.every((c) => k.bars[c][i] === (cd[c] as unknown[])[i])) i++;
  return i;
}
/** A document met for the first time: its bars checked, and the kept ones brought to it. */
function meet(cd: CandleDoc, inst: string): Seen {
  const n = cd.t.length;
  let ordered = true;
  // Whole seconds, so the sums below are exact.
  let regular = Number.isSafeInteger(cd.tf) && cd.tf > 0 && Number.isSafeInteger(cd.t[0]);
  for (let i = 1; i < n; i++) {
    if (!(cd.t[i] >= cd.t[i - 1])) ordered = false;
    if (!Number.isSafeInteger(cd.t[i]) || !(cd.t[i] >= cd.t[i - 1] + cd.tf)) regular = false;
  }
  const seen: Seen = { had: new Map(), ordered, kept: null, same: n, gen: 0 };
  if (!regular) return seen;
  let k = kept.get(inst);
  if (!k) kept.set(inst, (k = { tf: cd.tf, bars: { t: [], o: [], h: [], l: [], c: [] }, gen: 0, top: 0, map: new Map() }));
  const same = sameBars(k, cd);
  if (same < k.top) {
    k.map.forEach((e, key) => {
      if (e.bars > same) k.map.delete(key);
    });
    k.top = same;
  }
  k.tf = cd.tf;
  for (const c of COLS) {
    k.bars[c].length = same;
    for (let i = same; i < n; i++) k.bars[c].push((cd[c] as unknown[])[i]);
  }
  seen.kept = k;
  seen.gen = ++k.gen;
  return seen;
}
/** How many leading bars an outcome rests on, or 0 while later bars could still change it. */
function restsOn(out: LevelOutcome, lv: CallLevel, at: number, cd: CandleDoc): number {
  const end = at + (lv.horizon === "swing" ? SWING_W : DAY_W);
  const until = out.touchedAt == null ? end : Math.min(out.touchedAt + REACT_W, end);
  const { t, tf } = cd;
  let a = 0;
  let b = t.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (t[m] + tf >= until) b = m;
    else a = m + 1;
  }
  return a < t.length ? a + 1 : 0;
}
/**
 * What price did at a level after it was given (`at`, seconds): reached or
 * not within its window (a day, ten for a swing level), and in the six
 * hours after the touch, whether it ran a threshold through (broke) or came
 * a threshold back (held) first.
 */
export function scoreLevel(lv: CallLevel, at: number | null, cd: CandleDoc | null | undefined, inst: string): LevelOutcome | null {
  if (typeof lv.price !== "number" || lv.score === false || !cd || cd.line || !cd.t?.length || !cd.o || !cd.h || !cd.l || !at) return null;
  let seen = scored.get(cd);
  if (!seen) scored.set(cd, (seen = meet(cd, inst)));
  const key = `${lv.price}|${lv.priceHigh ?? ""}|${lv.horizon ?? ""}|${at}|${inst}`;
  if (seen.had.has(key)) return seen.had.get(key) as LevelOutcome | null;
  const k = seen.kept;
  if (k) {
    if (seen.gen !== k.gen) {
      seen.same = sameBars(k, cd);
      seen.gen = k.gen;
    }
    const e = k.map.get(key);
    if (e && e.bars <= seen.same) return e.o;
  }
  const out = scoreFresh(lv, at, cd, inst, seen.ordered);
  const bars = k && out ? restsOn(out, lv, at, cd) : 0;
  if (k && out && bars && bars <= seen.same) {
    k.map.set(key, { o: out, bars });
    if (bars > k.top) k.top = bars;
  } else seen.had.set(key, out);
  return out;
}
function scoreFresh(lv: CallLevel, at: number, cd: CandleDoc, inst: string, ordered: boolean): LevelOutcome | null {
  if (typeof lv.price !== "number" || !cd.t?.length) return null;
  const lo = lv.price;
  const hi = lv.priceHigh || lo;
  const T = (LEVEL_THRESH[inst] ?? 0.003) * lo;
  const { t, o, h, l, c, tf } = cd as Required<Pick<CandleDoc, "t" | "o" | "h" | "l" | "c" | "tf">>;
  // The bars are in order of time: the first one still open at `at` is found by halving, not by walking them all.
  let a = 0;
  let b = t.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (t[m] + tf > at) b = m;
    else a = m + 1;
  }
  const n = t.length;
  if (a >= n) return { status: "waiting" };
  const p0 = o[a];
  let side = lo <= p0 && p0 <= hi ? "inside" : p0 < lo ? "below" : "above";
  const end = at + (lv.horizon === "swing" ? SWING_W : DAY_W);
  const dataEnd = t[n - 1] + tf;
  const complete = dataEnd >= end;
  let near = side === "below" ? lo : hi;
  let far = side === "below" ? hi : lo;
  const out: LevelOutcome = { side, refPrice: p0, threshold: r4(T) };
  // The bars of its window, walked once: the first that reaches the level, and until then how close price came.
  let touch = -1;
  let closest = Infinity;
  let seen = false;
  let i = a;
  for (; i < n; i++) {
    if (t[i] >= end) break;
    if (side === "inside" || (side === "below" && h[i] >= near) || (side === "above" && l[i] <= near)) {
      touch = i;
      break;
    }
    if (t[i] < end) {
      seen = true;
      closest = Math.min(closest, Math.abs((side === "below" ? h[i] : l[i]) - near));
    }
  }
  if (touch < 0) {
    // Bars in order of time have none of the window left past its end; bars out of order are read to the last, as they always were.
    if (!ordered)
      for (i++; i < n; i++)
        if (t[i] < end) {
          seen = true;
          closest = Math.min(closest, Math.abs((side === "below" ? h[i] : l[i]) - near));
        }
    out.status = complete ? "not_reached" : "waiting";
    out.closest = seen ? r4(closest) : null;
    return out;
  }
  if (side === "inside") {
    side = c[touch] <= lo ? "below" : "above";
    near = side === "below" ? lo : hi;
    far = side === "below" ? hi : lo;
  }
  out.touchedAt = t[touch];
  let over = 0;
  let bounce = 0;
  let verdict: string | null = null;
  let frozen: number | null = null;
  const rend = Math.min(t[touch] + REACT_W, end);
  for (let i = touch; i < t.length; i++) {
    if (t[i] >= rend) break;
    const beyond = side === "below" ? h[i] - far : far - l[i];
    const back = side === "below" ? near - (i === touch ? c[i] : l[i]) : (i === touch ? c[i] : h[i]) - near;
    if (verdict !== "held") over = Math.max(over, beyond);
    if (verdict == null && over >= T) verdict = "broke";
    if (verdict !== "broke") {
      bounce = Math.max(bounce, back);
      if (verdict == null && bounce >= T) {
        verdict = "held";
        frozen = over;
      }
    }
    if (verdict === "held" && i > touch && beyond >= T) {
      out.laterBroke = true;
      out.laterBrokeAt = t[i];
      break;
    }
  }
  const rc = dataEnd >= rend;
  if (verdict == null) verdict = rc ? "stalled" : "testing";
  out.status = verdict;
  out.overshoot = r4(Math.max(verdict === "held" ? (frozen ?? 0) : over, 0));
  out.bounce = r4(Math.max(bounce, 0));
  out.overshootPct = r3((out.overshoot / lo) * 100);
  out.bouncePct = r3((out.bounce / lo) * 100);
  out.reactionComplete = rc;
  return out;
}

/** A scalp level's stored result (one-minute bars, scored by the daily run), in the shape the rest reads. */
function fromScalp(l: CallLevel): LevelOutcome {
  const s = l.scalp as Record<string, any>;
  const lo = l.price as number;
  const pc = (x: number) => Math.round(((x || 0) / lo) * 1e5) / 1e3;
  const base = { scalp: true, tf: s.tf, side: l.kind === "resistance" ? "below" : "above", touchedAt: s.touchedAt };
  if (s.status === "reacted" || s.status === "reacted_failed") return { ...base, status: "held", overshoot: s.pierceFirst, bounce: s.b60, overshootPct: pc(s.pierceFirst), bouncePct: pc(s.b60), laterBroke: s.status === "reacted_failed", b15: s.b15, reactionComplete: true };
  if (s.status === "failed") return { ...base, status: "broke", overshoot: s.p60, bounce: s.b15, overshootPct: pc(s.p60), bouncePct: pc(s.b15), reactionComplete: true };
  if (s.status === "stalled" || s.status === "testing") return { ...base, status: s.status, overshoot: s.p60, bounce: s.b60, overshootPct: pc(s.p60), bouncePct: pc(s.b60) };
  return { scalp: true, status: s.status, closest: s.closest, reversal: s.reversal };
}

/** A settled stored outcome is never rewritten; otherwise the level is scored from the latest candles. */
export function levelOutcome(l: CallLevel, inst: string, at: string | undefined, candles: Record<string, CandleDoc>): LevelOutcome | null {
  if (l.scalp && (l.scalp as any).status) return fromScalp(l);
  const o = l.outcome;
  if (o && o.status && FINAL.has(o.status) && o.reactionComplete !== false) return o;
  const ts = at ? Date.parse(at) / 1000 : null;
  return scoreLevel(l, ts, candles[inst], inst) ?? o ?? null;
}

export interface OutcomeText {
  cls: "" | "held" | "broke" | "stalled" | "testing";
  txt: string;
}
export function outcomeText(l: CallLevel & { lvAt?: string }, inst: string, candles: Record<string, CandleDoc>): OutcomeText | null {
  const o = levelOutcome(l, inst, l.lvAt, candles);
  if (!o) return null;
  const p = (n: unknown) => fmtCallDist(n, inst);
  if (o.scalp) {
    if (o.status === "front_run") return { cls: "held", txt: `Front-run · turned ${p(o.closest)} short of it, then moved ${p(o.reversal)} away` };
    if (o.status === "held") return { cls: o.laterBroke ? "stalled" : "held", txt: `Reacted · ${p(o.b15)} in 15 min, ${p(o.bounce)} in an hour${(o.overshoot ?? 0) > 0 ? ` · pierced ${p(o.overshoot)} first` : ""}${o.laterBroke ? " · then failed" : ""}` };
    if (o.status === "broke") return { cls: "broke", txt: `Failed · ran ${p(o.overshoot)} through within an hour${(o.bounce ?? 0) > 0 ? ` · best bounce ${p(o.bounce)}` : ""}` };
  }
  if (o.status === "waiting") return { cls: "", txt: `Not reached yet${o.closest != null ? ` · came within ${p(o.closest)}` : ""}` };
  if (o.status === "not_reached") return { cls: "", txt: `Not reached · closest ${p(o.closest)} away` };
  if (o.status === "held") return { cls: "held", txt: `Held · pierced by ${p(o.overshoot)} · bounced ${p(o.bounce)}${o.laterBroke ? " · broke on a later test" : ""}` };
  if (o.status === "broke") return { cls: "broke", txt: `Broke · ran ${p(o.overshoot)} through${(o.bounce ?? 0) > 0 ? ` · best bounce ${p(o.bounce)}` : ""}` };
  if (o.status === "testing") return { cls: "testing", txt: "Being tested now" };
  if (o.status === "stalled") return { cls: "stalled", txt: `Touched, no clear reaction · pierced ${p(o.overshoot)} · bounced ${p(o.bounce)}` };
  return null;
}
