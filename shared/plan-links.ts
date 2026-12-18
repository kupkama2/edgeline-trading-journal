/**
 * A coach's "this, then that" read as prices: "Back inside above 26,533.25 → 27,100" is a condition at 26,533.25
 * (price has to be above it) that leads to 27,100. Drawn on the chart as an arrow from the one to the other, and
 * what ties a line of his notes to the levels it names. Pure text work.
 */
import { nums } from "./terminal-levels";

export interface PlanLink {
  /** His words. */
  text: string;
  /** The level price has to take. */
  ifPrice: number;
  /** Which side of it price has to be on. */
  cond: "above" | "below";
  /** The condition in a word, for the chart: "reclaim", "break", "lose". */
  word: string;
  /** Where it leads, nearest first. Empty when he names no price. */
  targets: number[];
}

const WORDS: [RegExp, string, "above" | "below"][] = [
  [/\breclaim|\bback (?:inside|above|over)\b|\bregain/i, "reclaim", "above"],
  [/\blos[es]|\bloss of\b|\bback below\b|\bbreak(?:s|ing)? (?:down|below|under)\b|\bbreakdown\b/i, "lose", "below"],
  [/\breject|\bfail/i, "reject", "below"],
  [/\bbreak(?:s|ing|out)?\b|\bclear/i, "break", "above"],
  [/\baccept/i, "accept", "above"],
  [/\bhold(?:s|ing)?\b/i, "hold", "above"],
  [/\bbelow\b|\bunder\b/i, "below", "below"],
  [/\babove\b|\bover\b/i, "above", "above"],
];

/**
 * A line that states a trade, not a condition: "Long from 100 → 115, stop 95". Its arrow is entry to target and its
 * stop is no place price leads to, so it is no "this, then that"; the trade itself is what the chart draws.
 */
const SIDE = /\b(?:long|short|buy|sell|bought|sold)\b/i;
const STOP = /\b(?:stop(?:ped)?|sl|stop-?loss|invalidation)\b/i;
const ENTRY = /\b(?:from|entry|entered|filled|limit)\b|@/i;
export const tradeLine = (text: string): boolean => SIDE.test(text) && (STOP.test(text) || ENTRY.test(text));
/**
 * A line that reports what already happened: "back to 130 → his target zone 130.63 hit", "14:40: took profits".
 * A condition is about what price has yet to do.
 */
const DONE = /\b(?:hit|tagged|reached|filled|took profits?|taken|stopped(?: out)?|closed|played out|done|nailed)\b|^\s*\d{1,2}:\d{2}\b/i;
export const reportLine = (text: string): boolean => DONE.test(text) || text.includes("🎯") || text.includes("✅");
/** A pointer to a stored record ("trades/2026-01-02-x-1") holds no price. */
const withoutRefs = (text: string): string => text.replace(/\b(?:trades|calls|days|posts)\/[\w-]+/gi, " ");

/** The condition and where it leads in one line, or null when it is not one. "A → B → C" leads from the first priced step on. */
export function planLink(raw: string): PlanLink | null {
  if (tradeLine(raw) || reportLine(raw)) return null;
  const text = withoutRefs(raw);
  const segs = text.split(/→|->|=>/);
  const at = segs.findIndex((x) => nums(x).length > 0);
  if (segs.length < 2 || at < 0 || at === segs.length - 1) return null;
  const said = segs.slice(0, at + 1).join(" ");
  const left = nums(segs[at]);
  const ifPrice = left[left.length - 1];
  const targets = nums(segs.slice(at + 1).join(" ")).filter((p) => p !== ifPrice);
  const hit = WORDS.find(([re]) => re.test(said));
  // No word for it: the side the target is on says which way.
  const cond = hit?.[2] ?? (targets.length ? (targets[0] > ifPrice ? "above" : "below") : null);
  if (!cond) return null;
  const sorted = [...targets].sort((a, b) => Math.abs(a - ifPrice) - Math.abs(b - ifPrice));
  return { text: raw, ifPrice, cond, word: hit?.[1] ?? cond, targets: sorted };
}

/** Every such line among a call's lines, in their order. */
export const planLinks = (lines: string[]): PlanLink[] => lines.map(planLink).filter((x): x is PlanLink => !!x);

/** Whether a link names this price: within a hundredth of a percent, so a rounded quote still counts. */
export const linkNames = (link: PlanLink, price: number, priceHigh?: number | null): boolean =>
  [link.ifPrice, ...link.targets].some((p) => Math.abs(p - price) <= Math.abs(p) * 1e-4 || (priceHigh != null && p >= Math.min(price, priceHigh) && p <= Math.max(price, priceHigh)));

/** A moving average a line names: "H4 100 MA", "H1 200 EMA". */
export interface MaRef {
  tf: "5m" | "15m" | "1h" | "4h" | "1d";
  len: number;
  /** "smma": the chart's own structure average (the "200", a smoothed 99), meant by an average named without a length. */
  kind: "ema" | "sma" | "smma";
  /** As it is written on the chart: "H4 200 EMA". */
  label: string;
  /** Where it stands in the line. */
  at: number;
  end: number;
}
const TF: Record<string, MaRef["tf"]> = { m5: "5m", "5m": "5m", m15: "15m", "15m": "15m", h1: "1h", "1h": "1h", h4: "4h", "4h": "4h", d1: "1d", "1d": "1d", daily: "1d" };
const TF_NAME: Record<MaRef["tf"], string> = { "5m": "M5", "15m": "M15", "1h": "H1", "4h": "H4", "1d": "D1" };
// "H4 200 EMA", and with no length "H4 MA" / "4h MMA": the timeframe's structure average, as the chart draws it.
const MA = /\b(m5|5m|m15|15m|h1|1h|h4|4h|d1|1d|daily)\s+(?:(\d{1,3})\s*)?(ema|smma|sma|mma|ma)s?\b/gi;
export function maRefs(text: string): MaRef[] {
  const out: MaRef[] = [];
  for (const m of Array.from(text.matchAll(MA))) {
    const tf = TF[m[1].toLowerCase()];
    if (!tf) continue;
    const word = m[3].toLowerCase();
    const at = m.index!;
    const end = at + m[0].length;
    if (m[2] == null) {
      out.push({ tf, len: 99, kind: "smma", label: `${TF_NAME[tf]} 200`, at, end });
      continue;
    }
    const len = Number(m[2]);
    if (!(len >= 2)) continue;
    const kind = word === "ema" ? "ema" : word === "smma" ? "smma" : "sma";
    out.push({ tf, len, kind, label: `${TF_NAME[tf]} ${len} ${kind === "ema" ? "EMA" : kind === "smma" ? "SMMA" : "MA"}`, at, end });
  }
  return out;
}
/** Where a moving average stands now, from closes oldest first; null with too few bars. */
export function maNow(closes: number[], len: number, kind: "ema" | "sma" | "smma"): number | null {
  if (closes.length < len) return null;
  if (kind === "sma") return closes.slice(-len).reduce((a, b) => a + b, 0) / len;
  if (kind === "smma") {
    // Wilder's smoothing, seeded with the first average: as the chart's structure line.
    let v = closes.slice(0, len).reduce((a, b) => a + b, 0) / len;
    for (let i = len; i < closes.length; i++) v = (v * (len - 1) + closes[i]) / len;
    return v;
  }
  const k = 2 / (len + 1);
  let e = closes.slice(0, len).reduce((a, b) => a + b, 0) / len;
  for (let i = len; i < closes.length; i++) e = closes[i] * k + e * (1 - k);
  return e;
}

/** A line of his notes as the chart shows it: the prices it names, the averages it names at their value now, and its "this, then that". */
export interface LineRead {
  /** Every price the line names, averages included. */
  prices: number[];
  /** The averages it names, where each stands now. */
  marks: { price: number; label: string }[];
  link: (PlanLink & { ifTag?: string; thenTag?: string }) | null;
}
export function readLine(text: string, value: (ref: MaRef) => number | null): LineRead {
  const marks: { price: number; label: string }[] = [];
  let t = "";
  let from = 0;
  // Each average becomes its value, so the line reads as prices; one with no value yet is left out, its length not taken for a price.
  for (const r of maRefs(text)) {
    const v = value(r);
    const price = v != null && Number.isFinite(v) && v > 0 ? Number(v.toPrecision(8)) : null;
    t += text.slice(from, r.at) + (price != null ? ` ${price} ` : " ");
    from = r.end;
    if (price != null) marks.push({ price, label: r.label });
  }
  t = withoutRefs(t + text.slice(from));
  const link = planLink(t);
  const tag = (p: number | undefined) => marks.find((m) => m.price === p)?.label;
  return { prices: nums(t), marks, link: link ? { ...link, text, ifTag: tag(link.ifPrice), thenTag: tag(link.targets[0]) } : null };
}
/** Whether a line names anything a chart can show: a price or a moving average. */
export const chartable = (text: string): boolean => maRefs(text).length > 0 || nums(text).length > 0;
