/**
 * What an order was placed on, written down at the moment it was placed from the Terminal's ticket.
 *
 * The chart knows things the venue never will: that the limit sits on the 0.786 of the leg drawn on the 1h, a
 * coach's level a few ticks away, today's VWAP. The ticket hands that here, the trade keeps it
 * (trades.entryContext, JSON), and nothing read from the venue later replaces it.
 *
 * "On a level": within ON_LEVEL_PCT of the price (0.15%), or three ticks when the market's tick is larger than
 * that. "Near": within twice that. A zone counts from its edges; inside it is distance zero.
 *
 * Pure on purpose: the page gathers the levels it has drawn, this decides which one the entry is on.
 */
import { coeffName, px } from "./terminal-rules";
import { LEVEL_KIND_COLOR, type ContextLevel } from "./terminal-levels";

export type EntryLevelKind = "fib" | "coach" | "daily" | "vwap" | "ma" | "atr" | "level";

/** A price the chart had drawn when the order went out. */
export interface EntryLevel {
  kind: EntryLevelKind;
  price: number;
  /** The other edge, for a zone. */
  priceHigh?: number | null;
  /** What it is called on the chart: "0.786" for a fib, "pdVAH", "VWAP", a coach's label. */
  name: string;
  /** Whose it is: a coach's short name, "drawn", "watched". */
  source?: string | null;
  /** A fib's leg: its 1 at `from`, its 0 at `to`, as TradingView draws it. */
  leg?: { from: number; to: number } | null;
}

/** A fib on the chart: its leg, and the ratios it shows. */
export interface FibLeg {
  from: number;
  to: number;
  source?: string | null;
  coeffs?: number[];
}

/** Where the entry came from: a position drawn on the chart, the AI's or the chat's setup, typed, or a peg. */
export type EntryFrom = "drawn" | "ai" | "chat" | "typed" | "pegged" | "watch";

/** Observation at order submission. Never reclassified after a later fill. */
export type DrawingMatch = {
  label: string;
  price: number;
  /** Signed distance from the contemplated entry, in basis points. */
  bps: number;
  since: number;
  until?: number;
};

export type SetupSnapshot = {
  drawings?: DrawingMatch[];
  ratio: ".786" | ".66" | ".618" | null;
  touch: "untested" | "tested" | null;
  avwap: boolean;
  profile: boolean;
  higherTf: string | null;
};

function cleanSetup(raw: unknown): SetupSnapshot | undefined {
  const x = raw as Partial<SetupSnapshot> | null;
  if (!x || typeof x.avwap !== "boolean" || typeof x.profile !== "boolean") return;
  const ratio = x.ratio === ".786" || x.ratio === ".66" || x.ratio === ".618" ? x.ratio : null;
  const touch = ratio && (x.touch === "untested" || x.touch === "tested") ? x.touch : null;
  const drawings = Array.isArray(x.drawings) ? x.drawings.slice(0, 5).flatMap(d => {
    if (!d || typeof d.label !== "string" || !/^(?:Fib \.(?:382|5|618|66|7275|757|786)|AVWAP|≈ (?:VAL|POC|VAH)|Line)$/.test(d.label)
        || !pos(d.price) || !Number.isFinite(d.bps) || Math.abs(d.bps)>10.00001
        || !Number.isSafeInteger(d.since) || d.since<=0 || d.since>8.64e15) return [];
    const until = d.until != null && Number.isSafeInteger(d.until) && d.until>d.since && d.until<=8.64e15 ? d.until : undefined;
    return [{label:d.label, price:d.price, bps:d.bps, since:d.since, ...(until ? {until} : {})}];
  }) : [];
  return {ratio, touch, avwap:x.avwap, profile:x.profile, ...(drawings.length ? {drawings} : {}),
    higherTf:typeof x.higherTf === "string" && /^\d{1,3}[mhdw]$/.test(x.higherTf) ? x.higherTf : null};
}

export interface EntryContext {
  setup?: SetupSnapshot;
  v: 1;
  /** When it was placed (ISO). */
  at: string;
  market: string;
  /** The chart's timeframe then. */
  tf: string | null;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  /** The level the entry sits on, the nearest when several are. */
  on: EntryLevel | null;
  /** Other levels close by (at most three). */
  near: EntryLevel[];
  stopOn: EntryLevel | null;
  targetOn: EntryLevel | null;
  from: EntryFrom | null;
  /** A pegged order's level as the ticket named it ("fib 0.786", "VWAP day"). */
  peg: string | null;
}

/** 0.15%: on BTC at 60,000 that is 90; on a 2.00 coin, 0.003. */
export const ON_LEVEL_PCT = 0.0015;
/** The owner's fib ratios, and the half. */
export const FIB_RATIOS = [0.382, 0.5, 0.618, 0.66, 0.7275, 0.757, 0.786];

const KIND_RANK: Record<EntryLevelKind, number> = { fib: 0, coach: 1, daily: 2, vwap: 3, ma: 4, atr: 5, level: 6 };
const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const pos = (x: unknown): x is number => fin(x) && x > 0;

/** A fib's price at a ratio: 1 at `from`, 0 at `to`. */
export const fibPriceAt = (leg: { from: number; to: number }, coeff: number) => leg.to + (leg.from - leg.to) * coeff;

/** Every ratio of every fib, as levels. */
export function fibLevels(legs: FibLeg[]): EntryLevel[] {
  const out: EntryLevel[] = [];
  for (const f of legs) {
    if (!pos(f.from) || !pos(f.to) || f.from === f.to) continue;
    for (const c of f.coeffs?.length ? f.coeffs : FIB_RATIOS) {
      const price = fibPriceAt(f, c);
      if (pos(price)) out.push({ kind: "fib", price, priceHigh: null, name: coeffName(c), source: f.source ?? null, leg: { from: f.from, to: f.to } });
    }
  }
  return out;
}

/** How far a price is from a level; zero inside a zone. */
export function distanceTo(price: number, l: Pick<EntryLevel, "price" | "priceHigh">): number {
  const hi = fin(l.priceHigh) && l.priceHigh !== l.price ? l.priceHigh : null;
  if (hi == null) return Math.abs(price - l.price);
  const lo = Math.min(l.price, hi);
  const up = Math.max(l.price, hi);
  return price < lo ? lo - price : price > up ? price - up : 0;
}

/** How close counts as "on" at this price: ON_LEVEL_PCT, or three ticks when that is more. */
export const onTolerance = (price: number, tick?: number | null) => Math.max(Math.abs(price) * ON_LEVEL_PCT, pos(tick) ? tick * 3 : 0);

const same = (a: EntryLevel, b: EntryLevel) => a.kind === b.kind && a.name === b.name && Math.abs(a.price - b.price) <= Math.abs(a.price) * 1e-9;

/** The levels within `tol` of a price: nearest first, a fib before a coach's level before the rest at the same distance. */
export function levelsAt(price: number, levels: EntryLevel[], tol: number): EntryLevel[] {
  if (!pos(price) || !(tol >= 0)) return [];
  const hits = levels.filter((l) => pos(l.price) && distanceTo(price, l) <= tol);
  const out: EntryLevel[] = [];
  // Distances a millionth of the price apart are the same distance: a fib worked out to 121.39999 is on 121.4.
  const eps = Math.abs(price) * 1e-6;
  const by = (a: EntryLevel, b: EntryLevel) => {
    const d = distanceTo(price, a) - distanceTo(price, b);
    return Math.abs(d) > eps ? d : KIND_RANK[a.kind] - KIND_RANK[b.kind];
  };
  for (const l of hits.sort(by)) if (!out.some((x) => same(x, l))) out.push(l);
  return out;
}

export interface EntryContextIn {
  setup?: SetupSnapshot;
  market: string;
  tf: string | null;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  levels: EntryLevel[];
  fibs?: FibLeg[];
  from?: EntryFrom | null;
  /** A pegged order: the level it follows, which is then the one it is on. */
  pegLevel?: EntryLevel | null;
  peg?: string | null;
  tick?: number | null;
  at?: string;
}

/** The context of an order at the moment it goes out. */
export function buildEntryContext(c: EntryContextIn): EntryContext {
  const all = [...c.levels, ...fibLevels(c.fibs ?? [])];
  const tol = onTolerance(c.entry, c.tick);
  const at = levelsAt(c.entry, all, tol);
  const on = c.pegLevel ?? at[0] ?? null;
  const near = levelsAt(c.entry, all, tol * 2)
    .filter((l) => !on || !same(l, on))
    // One per kind: the nearest fib, the nearest coach's level…
    .filter((l, i, xs) => xs.findIndex((x) => x.kind === l.kind) === i)
    .slice(0, 3);
  const exitOn = (p: number | null) => (p != null && pos(p) ? levelsAt(p, all, onTolerance(p, c.tick))[0] ?? null : null);
  return {
    v: 1,
    setup:cleanSetup(c.setup),
    at: c.at ?? new Date().toISOString(),
    market: c.market,
    tf: c.tf,
    side: c.side,
    entry: c.entry,
    stop: c.stop,
    target: c.target,
    on,
    near,
    stopOn: exitOn(c.stop),
    targetOn: exitOn(c.target),
    from: c.from ?? null,
    peg: c.peg ?? null,
  };
}

/** A level as the trade page names it: the number first. */
export function levelName(l: EntryLevel): string {
  const where = fin(l.priceHigh) && l.priceHigh !== l.price ? `${px(Math.min(l.price, l.priceHigh))}–${px(Math.max(l.price, l.priceHigh))}` : px(l.price);
  switch (l.kind) {
    case "fib":
      return `${l.name} fib`;
    case "coach":
      return `coach level ${where}`;
    default:
      return l.name;
  }
}

/** The one line on the trade's page: "0.786 fib · 1h · near coach level 27,100". Null when it was on nothing. */
export function contextLine(c: EntryContext): string | null {
  const first = c.on ?? c.near[0] ?? null;
  if (!first) return null;
  const rest = c.on ? c.near[0] : c.near[1];
  return [c.on ? levelName(c.on) : `near ${levelName(first)}`, c.tf, rest ? `near ${levelName(rest)}` : null, c.stopOn ? `SL ${levelName(c.stopOn)}` : null].filter(Boolean).join(" · ");
}

/* ───────────────────────── reading it back ───────────────────────── */

const KINDS: EntryLevelKind[] = ["fib", "coach", "daily", "vwap", "ma", "atr", "level"];
const FROMS: EntryFrom[] = ["drawn", "ai", "chat", "typed", "pegged", "watch"];
const str = (x: unknown, max = 80): string | null => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);

function cleanLevel(x: any): EntryLevel | null {
  if (!x || typeof x !== "object" || !KINDS.includes(x.kind) || !pos(x.price)) return null;
  const leg = x.leg && pos(x.leg.from) && pos(x.leg.to) ? { from: x.leg.from, to: x.leg.to } : null;
  return { kind: x.kind, price: x.price, priceHigh: pos(x.priceHigh) ? x.priceHigh : null, name: str(x.name) ?? x.kind, source: str(x.source, 40), leg };
}

/** An entry context from anywhere (a request, the database), checked field by field; null when it is not one. */
export function cleanEntryContext(x: unknown): EntryContext | null {
  const o = x as any;
  if (!o || typeof o !== "object" || !pos(o.entry) || !pos(o.stop) || (o.side !== "long" && o.side !== "short")) return null;
  return {
    v: 1,
    setup:cleanSetup(o.setup),
    at: str(o.at, 40) ?? new Date().toISOString(),
    market: str(o.market, 40) ?? "",
    tf: str(o.tf, 12),
    side: o.side,
    entry: o.entry,
    stop: o.stop,
    target: pos(o.target) ? o.target : null,
    on: cleanLevel(o.on),
    near: Array.isArray(o.near) ? o.near.map(cleanLevel).filter((l: EntryLevel | null): l is EntryLevel => !!l).slice(0, 3) : [],
    stopOn: cleanLevel(o.stopOn),
    targetOn: cleanLevel(o.targetOn),
    from: FROMS.includes(o.from) ? o.from : null,
    peg: str(o.peg, 40),
  };
}

export function parseEntryContext(raw: string | null | undefined): EntryContext | null {
  if (!raw) return null;
  try {
    return cleanEntryContext(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * What the context changes on the trade it was sent as: the context itself, once (the first placing wins), and the
 * stop and target the ticket set where the trade does not know them yet, or knows only the 1R default.
 */
export function contextPatch(
  t: { direction: string; entryPrice: number; initialStop?: number | null; initialTarget?: number | null; targetSource?: string | null; entryContext?: string | null },
  c: EntryContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!parseEntryContext(t.entryContext ?? null)) out.entryContext = JSON.stringify(c);
  const dir = t.direction === "short" ? -1 : 1;
  if (t.initialStop == null && (t.entryPrice - c.stop) * dir > 0) out.initialStop = c.stop;
  if (c.target != null && (c.target - t.entryPrice) * dir > 0 && (t.initialTarget == null || t.targetSource === "default")) {
    out.initialTarget = c.target;
    if (t.targetSource === "default") out.targetSource = null;
  }
  return out;
}

/* ───────────────────────── what the chart has drawn ───────────────────────── */

/** A drawing as the chart's snapshot gives it: its kind and points. */
export interface DrawnShape {
  kind: string;
  points: { time: number; price: number }[];
}

/**
 * The Terminal chart's levels as entry levels: the context lines behind the candles (coaches' levels, the daily
 * levels, the ATR bounds), the fibs and horizontal lines drawn, the VWAP and structure MAs where they are on.
 * Alerts are the owner's reminders, not levels: left out.
 */
export function levelsFromChart(c: {
  context: { price: number; priceHigh: number | null; title: string; src: string; zone?: boolean; about?: { label?: string } }[];
  sourceName?: (src: string) => string;
  drawings?: DrawnShape[];
  vwap?: { value: number; from: "day" | "week" | "month" } | null;
  mas?: { name: string; value: number }[];
}): { levels: EntryLevel[]; fibs: FibLeg[] } {
  const levels: EntryLevel[] = [];
  for (const l of c.context) {
    if (!pos(l.price) || l.src === "alert") continue;
    const name = (l.about?.label || l.title || "").replace(/\s*✓$/, "").trim();
    const kind: EntryLevelKind = l.src === "daily" ? "daily" : l.src === "atr" ? "atr" : l.src === "read" ? "level" : "coach";
    const priceHigh = pos(l.priceHigh) && l.priceHigh !== l.price ? l.priceHigh : null;
    levels.push({ kind, price: l.price, priceHigh, name: name || (priceHigh != null ? "box" : "level"), source: kind === "coach" ? c.sourceName?.(l.src) ?? null : null });
  }
  const fibs: FibLeg[] = [];
  for (const d of c.drawings ?? []) {
    const [a, b] = d.points;
    if (d.kind === "fib-retracement" && a && b) fibs.push({ from: a.price, to: b.price, source: "drawn" });
    else if ((d.kind === "horizontal-line" || d.kind === "ray") && a && pos(a.price)) levels.push({ kind: "level", price: a.price, name: "drawn line", source: "drawn" });
  }
  if (c.vwap && pos(c.vwap.value)) levels.push({ kind: "vwap", price: c.vwap.value, name: c.vwap.from === "day" ? "VWAP" : `${c.vwap.from} VWAP`, source: null });
  for (const m of c.mas ?? []) if (pos(m.value)) levels.push({ kind: "ma", price: m.value, name: m.name, source: null });
  return { levels, fibs };
}

/** The chart at one moment, as the ticket asks for it when it sends. */
export interface ChartNow {
  setupAt?:(entry:number,side:"long"|"short")=>SetupSnapshot | undefined;
  tf: string | null;
  levels: EntryLevel[];
  fibs: FibLeg[];
}

/**
 * The level the entry was placed on, as a line behind a trade's candles: named on hover ("0.786 fib", and whose),
 * orange when it is a coach's, grey otherwise. A level the order only sat near is not drawn.
 */
export function entryContextLines(c: EntryContext | null): ContextLevel[] {
  const l = c?.on;
  if (!l) return [];
  const coach = l.kind === "coach";
  const zone = fin(l.priceHigh) && l.priceHigh !== l.price;
  return [
    {
      price: l.price,
      priceHigh: zone ? l.priceHigh! : null,
      title: levelName(l),
      color: coach ? LEVEL_KIND_COLOR.box : LEVEL_KIND_COLOR.other,
      fade: 1,
      dashed: false,
      dotted: !coach,
      zone,
      box: false,
      src: l.source || (l.kind === "fib" ? "fib" : "placed on"),
      about: { label: [levelName(l), c!.tf].filter(Boolean).join(" · "), note: "", idea: "", date: c!.at.slice(0, 10), at: c!.at, instrument: c!.market },
    },
  ];
}
