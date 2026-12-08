/**
 * "Copy for TradingView": the levels on a Call Sheet chart as plain text in
 * the paste format of the generic "Edgeline levels" TradingView indicator.
 * Paste it into the indicator's text box and it draws the same levels, with
 * no Pine publish (so no daily publish limit).
 *
 * The format, version 1 (the indicator's handover holds the full spec):
 *
 *   # a comment line
 *   [ES]                                   later lines are for ES (and MES) charts only; [*] for every chart
 *   7466.75 wVAH @ONE /r                   a level: price, label, then tags
 *   7432-7440 Two box @TWO /s !            a zone (low-high); ! = boxed / key level
 *   7415 Prev weekly POC @THR ?            ? = unsure or inferred price (dashed), ~ = scalp only (dotted)
 *   long 7400 sl 7380 tp 7480 @ONE ES long a coach trade, drawn as a position box
 *
 * Items are split by new lines or by ";", so one line pasted into a single-line field works too.
 * Kinds: /r resistance, /s support, /t target, /p pivot (the default when none is given).
 */
import { levelSort } from "./call-sheet-desk";
import type { BoardLevel, CoachTrade } from "./call-sheet-view";

export const TV_FORMAT_VERSION = 1;
/** Above this a single TradingView text box may not take it: the button says so. */
export const TV_SOFT_LIMIT = 4000;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** A price as plain digits, without the float noise (7466.750000001) or thousands separators. */
export function tvPrice(p: number): string {
  return String(Number(p.toFixed(6)));
}

/** A coach tag the indicator reads: letters and digits, at most five. */
export function tvTag(short: string): string {
  return short.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
}

/** A label that cannot be read as anything else: no item breaks, no brackets, no word taken for a tag. */
export function tvLabel(label: string | undefined | null): string {
  return (label ?? "")
    .replace(/[;\r\n\t[\]|]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => (/^[@/]/.test(w) ? w.slice(1) : w))
    .filter((w) => w && !/^[!?~#]+$/.test(w))
    .join(" ")
    .replace(/^#+/, "")
    .slice(0, 60)
    .trim();
}

const KIND: Record<string, string> = { resistance: "/r", support: "/s", target: "/t" };

/** One level as one line, or null when it has no price. */
export function tvLevelLine(l: BoardLevel, tag: string): string | null {
  const p = typeof l.price === "string" ? Number(l.price) : l.price;
  if (!isNum(p)) return null;
  const hi = isNum(l.priceHigh) && l.priceHigh !== p ? l.priceHigh : null;
  const lo = hi != null ? Math.min(p, hi) : p;
  const top = hi != null ? Math.max(p, hi) : null;
  const parts = [top != null ? `${tvPrice(lo)}-${tvPrice(top)}` : tvPrice(p)];
  const label = tvLabel(l.label);
  if (label) parts.push(label);
  if (tag) parts.push(`@${tag}`);
  const kind = KIND[l.kind ?? ""];
  if (kind) parts.push(kind);
  if (levelSort(l) === "box") parts.push("!");
  if (l.confidence === "check" || l.inferred === true) parts.push("?");
  if (l.horizon === "scalp") parts.push("~");
  return parts.join(" ");
}

/** A coach's open or waiting trade with all three prices, as a position line; null otherwise. */
export function tvTradeLine(t: CoachTrade, tag: string): string | null {
  if (t.status !== "open" && t.status !== "planned") return null;
  if (!isNum(t.entry) || !isNum(t.stop) || !isNum(t.target)) return null;
  const side = String(t.side ?? t.direction ?? "").toLowerCase();
  const long = side ? side.startsWith("l") || side === "buy" : t.target > t.entry;
  const parts = [long ? "long" : "short", tvPrice(t.entry), "sl", tvPrice(t.stop), "tp", tvPrice(t.target)];
  if (tag) parts.push(`@${tag}`);
  if (t.status === "planned") parts.push("planned");
  return parts.join(" ");
}

export interface TvPaste {
  text: string;
  levels: number;
  trades: number;
}

/**
 * The paste text for one symbol: a comment saying what it is, the symbol line, then every level and trade.
 * `tagOf` gives a coach's short tag (the page's own coachShort).
 */
export function tvPaste(opts: { symbol: string; levels: BoardLevel[]; trades?: CoachTrade[]; tagOf: (src: string) => string; title?: string }): TvPaste {
  const sym = opts.symbol.toUpperCase().replace(/[^A-Z0-9.!*]/g, "");
  const lv: string[] = [];
  // Highest first, as the ladder reads; a level said by two coaches stays twice (each coach keeps their own).
  const sorted = opts.levels
    .filter((l) => isNum(typeof l.price === "string" ? Number(l.price) : l.price))
    .slice()
    .sort((a, b) => Number(b.price) - Number(a.price));
  for (const l of sorted) {
    const line = tvLevelLine(l, tvTag(opts.tagOf(l.src)));
    if (line) lv.push(line);
  }
  const tr: string[] = [];
  for (const t of opts.trades ?? []) {
    const line = tvTradeLine(t, tvTag(opts.tagOf(t.source)));
    if (line) tr.push(line);
  }
  const head = `# Edgeline levels v${TV_FORMAT_VERSION}${opts.title ? ` · ${tvLabel(opts.title)}` : ""}`;
  return { text: [head, `[${sym}]`, ...lv, ...tr].join("\n"), levels: lv.length, trades: tr.length };
}
