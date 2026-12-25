/**
 * The coaches' levels as the terminal's chart draws them: context behind the
 * order lines, never something to drag.
 *
 * The same reading as the Call Sheet's symbol page (the newest day's board,
 * one row per coach), narrowed to the coaches switched on. The owner's rules
 * for levels hold here too: every level is its own line at its exact price,
 * nothing is merged, and a box is shading only, without a label.
 */
import { parseDrawings, type CoachDrawing } from "./call-sheet-drawings";
import { allLevels, board, callDates, coachShort, type BoardLevel, type CallCtx } from "./call-sheet-view";
import { levelFades, levelSort, shortLabel, type LevelSort } from "./call-sheet-desk";
import { HL_TRADFI } from "./call-sheet";
import { planCoin } from "./plan-levels";
import { earlierLevels } from "./call-sheet-history";

/** One coach's levels by kind: the boxes they trade from, value-area levels, higher-timeframe levels, the rest quiet. */
export const LEVEL_KIND_COLOR: Record<LevelSort, string> = { box: "#ff9800", profile: "#38bdf8", big: "#eab308", other: "#94a3b8" };
/** A box the coach drew on his chart: magenta, as on the owner's TradingView. */
export const CHART_BOX_COLOR = "#e040fb";

/** A line or a zone behind the candles. */
export interface ContextLevel {
  price: number;
  /** A zone when set and different from `price`. */
  priceHigh: number | null;
  /** On the price scale; empty for a box. */
  title: string;
  color: string;
  /** 1 down to 0.2 by how near the price it is. */
  fade: number;
  dashed: boolean;
  dotted: boolean;
  /** Shaded between its two prices. */
  zone: boolean;
  /** A box the coach drew: shaded stronger. */
  box: boolean;
  /**
   * A level he trades from, not one he only marks: named in a long or short line of his plan (with the side), or,
   * when his plan names none, a box or a level he calls tradable.
   */
  trade?: "long" | "short" | true;
  /** From an earlier call of the same coach, not the one being read: drawn fainter and thinner, and its hover says its day. */
  earlier?: boolean;
  src: string;
  /** What the level is, for the reader who clicks it: its full name, the coach's words on it, and when he gave it. */
  /** When the level came to be, ms, for one that is not a coach's post: its line starts there and its first touch after is marked. */
  from?: number;
  about?: {
    label: string;
    note: string;
    idea: string;
    date: string;
    at: string | null;
    instrument: string;
    /** Read off the coach's own chart (a box he drew), not written. */
    fromChart?: boolean;
    /** A price worked out, not given by the coach. */
    inferred?: boolean;
    /** The coach's plan on this market that day, and where it was posted. */
    lead?: string;
    link?: string | null;
  };
}

/** What one coach said on the charted market: read beside the chart, and opened by a click on one of his levels. */
export interface CoachContext {
  src: string;
  instrument: string;
  bias: string;
  /** The conclusion in one line, when the scan wrote one. */
  lead: string;
  headline: string;
  context: string;
  plan: string[];
  date: string;
  at: string | null;
  link: string | null;
  levels: number;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isZone = (l: BoardLevel): boolean => isNum(l.priceHigh) && l.priceHigh !== l.price;
const isBox = (l: BoardLevel): boolean => isZone(l) && (l.chartBox === true || /^box\b/i.test(String(l.label ?? "")));

/**
 * The trades a coach's plan gives, by side: each line that says long or short (buy, sell), its entry prices, and the
 * stop and targets when it names them. "Short 40-42, stop H4 close above 43.50 → 36" is a short from 40 to 42, stop
 * 43.50, target 36. A number inside a word ("H4", "D1") is not a price.
 */
export interface PlanTrade {
  side: "long" | "short";
  /** Where he gets in: one price, or the two ends of a zone. */
  prices: number[];
  stop: number | null;
  targets: number[];
  line: string;
}
const NUM = /(?<![A-Za-z\d.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![A-Za-z\d])|(?<![A-Za-z\d.])\d+(?:\.\d+)?(?:k\b|(?![A-Za-z\d]|\.\d))/gi;
/** The prices a line of text names. "95.5k" is 95,500, and in "95-97k" both ends are thousands. */
export const nums = (t: string) =>
  (t.replace(/(?<![A-Za-z\d.,])(\d+(?:\.\d+)?)(\s*(?:[-–—/]|to)\s*\d+(?:\.\d+)?k\b)/gi, "$1k$2").match(NUM) ?? [])
    .map((x) => (/k$/i.test(x) ? Math.round(Number(x.slice(0, -1)) * 1e6) / 1e3 : Number(x.replace(/,/g, ""))))
    .filter((x) => Number.isFinite(x) && x > 0);
/** Words with long, short, buy or sell in them that name no side. */
const NO_SIDE = /\b(?:short|long|medium|near|mid)(?:er)?[-\s]term\b|\b(?:as|so|how) long(?: as)?\b|\bbefore long\b|\b(?:buy|sell)[-\s]side\b/gi;
/** Fibonacci ratios: "the 0.618" is a place on a swing, not a price. */
const RATIOS = new Set([0.236, 0.382, 0.618, 0.65, 0.66, 0.705, 0.786, 0.886, 1.272, 1.618]);
/** A line's prices without its ratios: those of a line that speaks of a fib, or that stand beside prices ten times as large. */
const pricesOf = (part: string, line: string) => {
  const fib = /\bfibs?\b|\bfibonacci\b|\bretrace|\bgolden pocket\b|\bthe (?:0|1)\.\d{3}\b/i.test(line);
  const top = Math.max(0, ...nums(line));
  return nums(part).filter((n) => !((RATIOS.has(n) && (fib || top >= n * 10)) || (fib && n === 0.5)));
};
export function planSides(plan: unknown): PlanTrade[] {
  const lines = (Array.isArray(plan) ? plan.map(String) : typeof plan === "string" ? plan.split(/\n|;|•/) : []).map((x) => x.trim()).filter(Boolean);
  const out: PlanTrade[] = [];
  for (const line of lines) {
    const m = /\b(short|long|sell|buy)s?\b/i.exec(line.replace(NO_SIDE, (w) => " ".repeat(w.length)));
    if (!m) continue;
    // Entry, then the stop, then where it goes: "→", "->", "target", "TP".
    const rest = line.slice(m.index);
    const toAt = rest.search(/→|->|\btargets?\b|\btps?\d?\b/i);
    const stopAt = rest.search(/\bstop\b|\bsl\b|\binvalidat/i);
    const cut = Math.min(...[toAt, stopAt].filter((i) => i >= 0), rest.length);
    const prices = pricesOf(rest.slice(0, cut), line);
    if (!prices.length) continue;
    const stopEnd = toAt > stopAt ? toAt : rest.length;
    const stop = stopAt >= 0 ? (pricesOf(rest.slice(stopAt, stopEnd), line)[0] ?? null) : null;
    const targets = toAt >= 0 ? pricesOf(rest.slice(toAt, stopAt > toAt ? stopAt : rest.length), line) : [];
    out.push({ side: /short|sell/i.test(m[1]) ? "short" : "long", prices, stop, targets, line });
  }
  return out;
}
/** Whether a price is one the plan names: within a hundredth of a percent, so a rounded quote still counts. */
const named = (price: number, prices: number[]) => prices.some((p) => Math.abs(p - price) <= Math.max(1e-9, Math.abs(price) * 1e-4));
const span = (a: number, b: number) => `${Math.min(a, b).toLocaleString("en-US", { maximumFractionDigits: 2 })}–${Math.max(a, b).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
/** "Level 7,220.50" says nothing the price scale does not. */
const bare = (label: string) => /^level\s*[\d.,\s-]*$/i.test(label.trim());

/**
 * The Call Sheet's instruments a charted market answers to.
 *
 * A Binance pair is its coin. A Hyperliquid market is its coin too, or, for
 * a builder book's market, the instruments that are read from it: gold from
 * "xyz:GOLD", the cash S&P from "xyz:SP500". The index futures (ES, NQ) are
 * deliberately not here: the venue's index perps follow the cash index, a
 * moving basis under the contract the coaches quote, and a futures level
 * drawn unshifted on the perp would sit at the wrong price.
 */
export function levelInstruments(feed: "binance" | "hyperliquid" | "sheet", symbol: string): string[] {
  if (feed === "binance") return [planCoin(symbol)];
  // The Call Sheet's own source: the symbol is the instrument, at the prices the coaches quote.
  if (feed === "sheet") return [symbol.toUpperCase()];
  const named = Object.keys(HL_TRADFI).filter((k) => HL_TRADFI[k] === symbol);
  if (named.length) return named;
  if (symbol.includes(":")) return [symbol.slice(symbol.indexOf(":") + 1).toUpperCase()];
  // "kPEPE" is a thousand PEPE: its levels would be a thousandth of the chart's prices.
  return /^k[A-Z]/.test(symbol) ? [] : [symbol.toUpperCase()];
}

/**
 * The Call Sheet's markets for walking through on a chart: BTC, ES and NQ always first, then every other market
 * a coach posted on in the last ten days, the latest post first.
 */
export const PINNED_TICKERS = ["BTC", "ES", "NQ"];
export function sheetTickers(ctx: CallCtx): { instrument: string; at: string | null }[] {
  const day = callDates(ctx.calls)[0];
  if (!day) return PINNED_TICKERS.map((instrument) => ({ instrument, at: null }));
  const last = new Map<string, string>();
  for (const [k, rows] of Object.entries(board(ctx, day).by)) {
    for (const r of rows) {
      const at = (typeof r.it.at === "string" ? r.it.at : null) ?? (typeof r.call.at === "string" ? r.call.at : null) ?? `${r.call.date}T00:00:00Z`;
      if (at > (last.get(k) ?? "")) last.set(k, at);
    }
  }
  const rest = Array.from(last.keys())
    .filter((k) => !PINNED_TICKERS.includes(k))
    .sort((a, b) => (last.get(b) as string).localeCompare(last.get(a) as string));
  return [...PINNED_TICKERS, ...rest].map((instrument) => ({ instrument, at: last.get(instrument) ?? null }));
}

export interface TerminalLevels {
  /** Coaches with a priced level on this instrument, in the sheet's order. */
  sources: string[];
  levels: ContextLevel[];
  /** Every coach with something on this market, levels or not switched on: their words, in the sheet's order. */
  coaches: CoachContext[];
}

/**
 * The levels for one instrument, or for the several names one market goes by. `off` holds the coaches switched off;
 * `colorOf` gives a coach their colour, used when more than one is on.
 */
export function terminalLevels(ctx: CallCtx, inst: string | string[], off: ReadonlySet<string>, last: number | null, colorOf: (src: string) => string): TerminalLevels {
  const day = callDates(ctx.calls)[0];
  if (!day) return { sources: [], levels: [], coaches: [] };
  const by = board(ctx, day).by;
  const rows = (Array.isArray(inst) ? inst : [inst]).flatMap((k) => by[k] ?? []);
  const priced = allLevels(rows).filter((l) => isNum(l.price));
  const sources = Array.from(new Set(priced.map((l) => l.src)));
  const shown = priced.filter((l) => !off.has(l.src));
  const single = new Set(shown.map((l) => l.src)).size === 1;
  const fades = levelFades(shown, last);
  // Each coach's plan, read once: the prices he trades from, by side.
  const sides = new Map(rows.map((r) => [r.src, planSides(r.it.plan)] as const));
  const levels = shown.map((l, i): ContextLevel => {
    const box = isBox(l);
    const scalp = l.horizon === "scalp";
    const row = rows.find((r) => r.src === l.src && r.levels.some((x) => x.price === l.price && x.label === l.label));
    const plan = sides.get(l.src) ?? [];
    const ends = isZone(l) ? [l.price as number, l.priceHigh as number] : [l.price as number];
    const side = plan.find((p) => ends.some((x) => named(x, p.prices)))?.side;
    const trade: ContextLevel["trade"] = side ?? (plan.length ? (l.chartBox === true ? true : undefined) : box || levelSort(l) === "box" || (typeof l.idea === "string" && l.idea.trim()) ? true : undefined);
    const name = bare(shortLabel(l.label)) ? "" : shortLabel(l.label);
    return {
      price: l.price as number,
      priceHigh: isZone(l) ? (l.priceHigh as number) : null,
      // A box says what it is, or, named only "Box", its two prices: the scale does not show a box's.
      title: [single ? "" : coachShort(ctx, l.src), `${side === "short" ? "▼ " : side === "long" ? "▲ " : ""}${box && /^box\b/i.test(name) ? span(l.price as number, l.priceHigh as number) : name}`.trim()].filter(Boolean).join(" · "),
      ...(trade ? { trade } : {}),
      // One coach: the colour says what kind of level it is. Several: whose it is.
      color: box ? CHART_BOX_COLOR : single ? LEVEL_KIND_COLOR[levelSort(l)] : colorOf(l.src),
      // A drawn box stays visible however far it is: it is where he trades from.
      fade: box ? Math.max(fades[i], 0.7) : fades[i],
      dashed: l.lvStale || l.confidence === "check" || l.inferred === true,
      dotted: scalp,
      zone: isZone(l) && !scalp,
      box,
      src: l.src,
      about: {
        label: String(l.label ?? ""),
        note: typeof l.note === "string" ? l.note : "",
        idea: typeof l.idea === "string" ? l.idea : "",
        date: l.lvDate,
        at: l.lvAt ?? null,
        instrument: row?.it.instrument ?? "",
        fromChart: l.chartBox === true,
        inferred: l.inferred === true || l.confidence === "check",
        lead: typeof row?.it.lead === "string" ? row.it.lead : "",
        link: typeof row?.call.link === "string" && row.call.link ? row.call.link : null,
      },
    };
  });
  // A plan line that is a whole trade (an entry with its stop or target): drawn as one, the entry a zone or a line,
  // the stop and targets as lines. An entry he also gave as a level is not drawn twice.
  // One coach here, levels or plan: his own colours and no name on each line.
  const alone = new Set([...shown.map((l) => l.src), ...rows.filter((r) => !off.has(r.src) && (sides.get(r.src) ?? []).length).map((r) => r.src)]).size === 1;
  for (const r of rows) {
    if (off.has(r.src)) continue;
    for (const t of sides.get(r.src) ?? []) {
      if (t.stop == null && !t.targets.length) continue;
      const lo = Math.min(...t.prices);
      const hi = Math.max(...t.prices);
      const who = alone ? "" : `${coachShort(ctx, r.src)} · `;
      const at = (typeof r.it.at === "string" ? r.it.at : null) ?? (typeof r.call.at === "string" ? r.call.at : null);
      const about = (label: string) => ({ label, note: "", idea: t.line, date: r.call.date, at, instrument: r.it.instrument, lead: typeof r.it.lead === "string" ? r.it.lead : "", link: typeof r.call.link === "string" && r.call.link ? r.call.link : null });
      const mk = (price: number, priceHigh: number | null, title: string, color: string, dashed: boolean, label: string): ContextLevel => ({ price, priceHigh, title, color, fade: 1, dashed, dotted: false, zone: priceHigh != null, box: false, trade: t.side, src: r.src, about: about(label) });
      const arrow = t.side === "short" ? "▼" : "▲";
      const given = levels.some((l) => l.src === r.src && t.prices.some((p) => named(p, [l.price, ...(l.priceHigh != null ? [l.priceHigh] : [])])));
      if (!given) levels.push(mk(lo, hi !== lo ? hi : null, `${who}${arrow} entry`, alone ? LEVEL_KIND_COLOR.box : colorOf(r.src), false, `${t.side} entry`));
      if (t.stop != null) levels.push(mk(t.stop, null, `${who}stop`, "#ef4444", true, `${t.side} stop`));
      t.targets.forEach((x, i) => levels.push(mk(x, null, `${who}${t.targets.length > 1 ? `target ${i + 1}` : "target"}`, "#22c55e", true, `${t.side} target`)));
    }
  }
  const coaches = rows.map(
    (r): CoachContext => ({
      src: r.src,
      instrument: r.it.instrument,
      bias: String(r.it.bias ?? "none"),
      lead: typeof r.it.lead === "string" ? r.it.lead : "",
      headline: String(r.call.headline ?? ""),
      context: typeof r.it.context === "string" ? r.it.context : "",
      plan: Array.isArray(r.it.plan) ? r.it.plan.map(String) : [],
      date: r.call.date,
      at: (typeof r.it.at === "string" ? r.it.at : null) ?? (typeof r.call.at === "string" ? r.call.at : null),
      link: typeof r.call.link === "string" && r.call.link ? r.call.link : null,
      levels: r.levels.filter((l) => isNum(l.price)).length,
    }),
  );
  return { sources, levels, coaches };
}

/**
 * One coach's levels on this market from his calls of the week before the one on the chart, as that chart draws
 * them: coloured by kind like his own, each from when it was given, fading with distance among everything drawn.
 * `current` is what the chart already has of his; a level it holds is not given twice.
 */
export function earlierContext(calls: CallCtx["calls"], coach: string, inst: string | string[], beforeIso: string, current: ContextLevel[], last: number | null): ContextLevel[] {
  const found = earlierLevels(calls, coach, inst, beforeIso, { current, last });
  if (!found.length) return [];
  const fades = levelFades([...current.map((c) => ({ price: c.price, priceHigh: c.priceHigh })), ...found.map((f) => f.level)], last).slice(current.length);
  return found.map((f, i): ContextLevel => {
    const l = { ...f.level, src: coach, lvStale: true, lvDate: f.date } as BoardLevel;
    const box = isBox(l);
    const scalp = l.horizon === "scalp";
    const name = bare(shortLabel(l.label)) ? "" : shortLabel(l.label);
    return {
      price: l.price as number,
      priceHigh: isZone(l) ? (l.priceHigh as number) : null,
      title: box && /^box\b/i.test(name) ? span(l.price as number, l.priceHigh as number) : name,
      color: box ? CHART_BOX_COLOR : LEVEL_KIND_COLOR[levelSort(l)],
      fade: fades[i],
      // Dashed is for a price to check, not for age: the line's start and its faintness say it is older.
      dashed: l.confidence === "check" || l.inferred === true,
      dotted: scalp,
      zone: isZone(l) && !scalp,
      box,
      earlier: true,
      src: coach,
      from: f.at,
      about: {
        label: String(l.label ?? ""),
        note: typeof l.note === "string" ? l.note : "",
        idea: typeof l.idea === "string" ? l.idea : "",
        date: f.date,
        at: f.atIso,
        instrument: f.instrument,
        fromChart: l.chartBox === true,
        inferred: l.inferred === true || l.confidence === "check",
        lead: f.lead,
        link: f.link,
      },
    };
  });
}

/**
 * What the coaches drew on their own charts of this market: from each one's latest call on it and from his
 * running or waiting trades. Coaches switched off are left out.
 */
export function terminalDrawings(ctx: CallCtx, inst: string | string[], off: ReadonlySet<string>): { src: string; drawings: CoachDrawing[] }[] {
  const day = callDates(ctx.calls)[0];
  if (!day) return [];
  const names = Array.isArray(inst) ? inst : [inst];
  const by = board(ctx, day).by;
  const out: { src: string; drawings: CoachDrawing[] }[] = [];
  for (const r of names.flatMap((k) => by[k] ?? [])) {
    if (off.has(r.src)) continue;
    const d = parseDrawings((r.it as { drawings?: unknown }).drawings);
    if (d.length) out.push({ src: r.src, drawings: d });
  }
  for (const t of ctx.trades) {
    if (off.has(t.source) || (t.status !== "open" && t.status !== "planned") || !names.includes(String(t.instrument ?? "").toUpperCase())) continue;
    const d = parseDrawings(t.drawings);
    if (d.length) out.push({ src: t.source, drawings: d });
  }
  return out;
}
