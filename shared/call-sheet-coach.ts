/**
 * One coach's view: every call they made in the last few days folded into
 * one reading per instrument, their trades, and the raw updates behind it.
 * A coach who posts ES on Monday and BTC on Tuesday shows both. On each
 * symbol the newest day with levels is the map: levels from an older day
 * that were not posted again are gone, swing levels too; within that day a
 * later post's level with the same name or price replaces the earlier one;
 * two different levels from the same post are never merged.
 *
 * Display only: reads the stored documents, writes nothing.
 */
import {
  CARRY_DAYS,
  board,
  coachIds,
  dayDiff,
  isHidden,
  isUntracked,
  sortInstruments,
  tierOf,
  type BoardLevel,
  type CallCtx,
  type CallDoc,
  type CallItem,
  type CoachTrade,
  type Tier,
} from "./call-sheet-view";
import { feedKey, feedMs, isTradeLine, type FeedItem } from "./call-sheet-desk";
import { isInferred, tradeTime } from "./call-sheet-trades";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** How far back a coach's posts are read: enough to tell what the bias was before a flip. No level is kept from that far back. */
export const LOOKBACK_DAYS = 10;
/** Closed trades listed for this long. */
const CLOSED_MS = 2 * 864e5;
/** Two prices this close (as a share of price) are the same level. */
const SAME_PRICE = 0.0003;
/** Labels too plain to say two levels are the same one. */
const PLAIN = /^(support|resistance|level|pivot|target|key level|s|r|tp|sl)\s*\d*$/i;

const itemMs = (c: CallDoc, it: CallItem): number => {
  const ms = Date.parse(String(it.at ?? c.at ?? `${c.date}T12:00:00Z`));
  return Number.isFinite(ms) ? ms : Date.parse(`${c.date}T12:00:00Z`);
};
const labelKey = (l: { label?: string }): string | null => {
  const s = String(l.label ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return s && !PLAIN.test(s) ? s : null;
};
const samePrice = (a: unknown, b: unknown): boolean => isNum(a) && isNum(b) && Math.abs(a - b) <= SAME_PRICE * Math.max(Math.abs(a), Math.abs(b));

export interface CoachLevel extends BoardLevel {
  /** The day of the post that gave it, when older than the day shown. */
  from: string | null;
}
export interface CoachInstrument {
  instrument: string;
  bias?: string;
  /** Bias, plan and context are the newest post's. */
  item: CallItem | null;
  call: CallDoc | null;
  /** When the newest post on it went up (ISO), and its day. */
  at: string | null;
  date: string | null;
  /** The bias changed since the post before. */
  flipped: { from: string; at: string | null } | null;
  levels: CoachLevel[];
  /** Other Main coaches' bias on the same instrument: how many lean the same way and how many the other. */
  others: { with: number; against: number };
  /** Open or planned trades of this coach on it. */
  trades: number;
}
export interface CoachTrades {
  open: CoachTrade[];
  planned: CoachTrade[];
  closed: CoachTrade[];
}
export interface CoachUpdate {
  id: string;
  date: string;
  at: string | null;
  format: string;
  headline: string;
  link: string | null;
  instruments: string[];
  levels: number;
}
export interface CoachView {
  id: string;
  tier: Tier;
  /** The newest post (ISO). */
  lastAt: string | null;
  instruments: CoachInstrument[];
  trades: CoachTrades;
  timeline: CoachUpdate[];
}

/** Newest first: a coach's call documents up to the day, within `days`. */
function docsOf(ctx: CallCtx, id: string, day: string, days: number): CallDoc[] {
  return ctx.calls
    .filter((c) => c.source === id && c.date <= day && dayDiff(day, c.date) <= days)
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.at ?? "").localeCompare(String(a.at ?? "")));
}

/** A coach's trades worth showing: open, waiting for a fill, and closed in the last two days. */
export function coachTrades(ctx: CallCtx, id: string): CoachTrades {
  const mine = ctx.trades.filter((t) => t.source === id && !isUntracked(ctx, t));
  const newest = (a: CoachTrade, b: CoachTrade) => tradeTime(b) - tradeTime(a);
  return {
    open: mine.filter((t) => t.status === "open").sort(newest),
    // Waiting for a fill only with an entry the coach gave: a worked-out one is no order.
    planned: mine.filter((t) => t.status === "planned" && !isInferred(t, "entry")).sort(newest),
    closed: mine.filter((t) => t.status !== "open" && t.status !== "planned" && ctx.now - tradeTime(t) <= CLOSED_MS).sort(newest),
  };
}

/** Everything one coach said in the last few days, one reading per instrument. */
/**
 * `older`: also the levels from earlier days the coach did not post again (the last CARRY_DAYS days, and
 * swing levels from the whole lookback), each marked with its day. Off by default: the newest day is the map.
 */
export function coachView(ctx: CallCtx, id: string, day: string, opts: { older?: boolean } = {}): CoachView {
  const docs = docsOf(ctx, id, day, LOOKBACK_DAYS);
  const trades = coachTrades(ctx, id);
  const live = [...trades.open, ...trades.planned];
  // Every post on each instrument, newest first.
  const posts: Record<string, { c: CallDoc; it: CallItem; ms: number }[]> = {};
  docs.forEach((c) => (c.items ?? []).forEach((it) => it?.instrument && (posts[it.instrument] ??= []).push({ c, it, ms: itemMs(c, it) })));
  Object.values(posts).forEach((p) => p.sort((a, b) => b.ms - a.ms));
  // Other Main coaches' latest bias on each instrument, for the agree / disagree marker.
  const rows = board(ctx, day).by;
  const keys = new Set<string>([...Object.keys(posts), ...live.map((t) => t.instrument)]);
  const out: CoachInstrument[] = [];
  keys.forEach((k) => {
    const all = posts[k] ?? [];
    const recent = all.filter((p) => dayDiff(day, p.c.date) <= CARRY_DAYS);
    const top = recent[0] ?? null;
    const open = live.filter((t) => t.instrument === k).length;
    // Levels: the newest post's, then each older one's that a newer did not restate.
    const levels: CoachLevel[] = [];
    const takenLabels = new Set<string>();
    const takenPrices: unknown[] = [];
    // The newest day with levels is the map: an older day's level the coach did not post again is gone, even one marked swing.
    const levelDay = recent.find((p) => (p.it.levels ?? []).some(Boolean))?.c.date ?? null;
    for (const p of all) {
      const here: CoachLevel[] = [];
      for (const l of p.it.levels ?? []) {
        if (!l) continue;
        const stale = levelDay == null || p.c.date < levelDay;
        if (stale && !(opts.older && (dayDiff(day, p.c.date) <= CARRY_DAYS || l.horizon === "swing"))) continue;
        const lk = labelKey(l);
        if ((lk && takenLabels.has(lk)) || takenPrices.some((x) => samePrice(x, l.price))) continue;
        here.push({ ...l, src: id, lvStale: p.c.date < day, lvDate: p.c.date, lvAt: String(p.it.at ?? p.c.at ?? "") || undefined, from: p.c.date < day ? p.c.date : null });
      }
      // Only after the whole post: two levels of one post never replace each other.
      here.forEach((l) => {
        const lk = labelKey(l);
        if (lk) takenLabels.add(lk);
        if (isNum(l.price)) takenPrices.push(l.price);
        levels.push(l);
      });
    }
    if (!top && !open && !levels.length) return;
    const bias = top?.it.bias;
    const before = top ? all.slice(all.indexOf(top) + 1).find((p) => p.it.bias && p.it.bias !== "none") : null;
    const flipped = top && bias && bias !== "none" && before && before.it.bias !== bias ? { from: String(before.it.bias), at: String(before.it.at ?? before.c.at ?? "") || null } : null;
    const lean = bias === "bullish" || bias === "bearish" ? bias : null;
    const others = { with: 0, against: 0 };
    if (lean)
      (rows[k] ?? []).forEach((r) => {
        if (r.src === id || tierOf(ctx, r.src) !== "t1") return;
        if (r.it.bias === lean) others.with++;
        else if (r.it.bias === "bullish" || r.it.bias === "bearish") others.against++;
      });
    out.push({
      instrument: k,
      bias,
      item: top?.it ?? null,
      call: top?.c ?? null,
      at: top ? String(top.it.at ?? top.c.at ?? "") || null : null,
      date: top?.c.date ?? null,
      flipped,
      levels,
      others,
      trades: open,
    });
  });
  // Newest call first: the ticker the coach posted on last leads; one without a post (only a trade) goes after.
  const order = sortInstruments(out.map((x) => x.instrument));
  const when = (x: CoachInstrument) => x.at ?? (x.date ? `${x.date}T00:00:00Z` : "");
  out.sort((a, b) => when(b).localeCompare(when(a)) || order.indexOf(a.instrument) - order.indexOf(b.instrument));
  const timeline: CoachUpdate[] = docsOf(ctx, id, day, CARRY_DAYS).map((c) => ({
    id: c.id,
    date: c.date,
    at: c.at ?? null,
    format: String(c.format || "text"),
    headline: String(c.headline ?? ""),
    link: typeof c.link === "string" && c.link ? c.link : null,
    instruments: (c.items ?? []).map((it) => it.instrument).filter(Boolean),
    levels: (c.items ?? []).reduce((n, it) => n + (it.levels?.length ?? 0), 0),
  }));
  const times = [...docs.map((c) => c.at), ...out.map((x) => x.at)].filter((x): x is string => !!x).sort();
  return { id, tier: tierOf(ctx, id), lastAt: times[times.length - 1] ?? docs[0]?.date ?? null, instruments: out, trades, timeline };
}

export interface RailRow {
  id: string;
  tier: Tier;
  lastAt: string | null;
  /** New feed lines from this coach. */
  unseen: number;
  open: number;
}
/** Coaches to go through: Main first, then Other, each newest post first. Muted left out; quiet ones apart. */
export function coachRail(ctx: CallCtx, day: string, unseen: Readonly<Record<string, number>> = {}): { rows: RailRow[]; quiet: string[] } {
  const rows: RailRow[] = [];
  const quiet: string[] = [];
  coachIds(ctx).forEach((id) => {
    if (isHidden(ctx, id)) return;
    const docs = docsOf(ctx, id, day, CARRY_DAYS);
    const t = coachTrades(ctx, id);
    const open = t.open.length + t.planned.length;
    if (!docs.length && !open && !t.closed.length && !unseen[id]) {
      quiet.push(id);
      return;
    }
    const lastAt = docs.map((c) => String(c.at ?? `${c.date}T00:00:00Z`)).sort().pop() ?? null;
    rows.push({ id, tier: tierOf(ctx, id), lastAt, unseen: unseen[id] ?? 0, open });
  });
  rows.sort((a, b) => Number(b.tier === "t1") - Number(a.tier === "t1") || String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? "")));
  return { rows, quiet };
}

/** The next coach after `cur` (or before, with dir -1) that has something new; any next one when none has. */
export function nextCoach(rows: RailRow[], cur: string | null, dir: 1 | -1 = 1): string | null {
  if (!rows.length) return null;
  const at = Math.max(-1, rows.findIndex((r) => r.id === cur));
  const n = rows.length;
  for (let s = 1; s <= n; s++) {
    const r = rows[(((at + dir * s) % n) + n) % n];
    if (r.unseen > 0 && r.id !== cur) return r.id;
  }
  const r = at < 0 ? rows[dir > 0 ? 0 : n - 1] : rows[(at + dir + n) % n];
  return r.id === cur ? null : r.id;
}

export interface CoachNews {
  source: string;
  items: FeedItem[];
  /** Instruments named, in the order they came. */
  instruments: string[];
  newestAt: string;
  keys: string[];
}
/** New feed lines grouped by coach: one row per coach, newest coach first. */
export function newsByCoach(items: FeedItem[]): CoachNews[] {
  const by = new Map<string, CoachNews>();
  items.forEach((i) => {
    const s = i.source ?? "";
    const g = by.get(s) ?? { source: s, items: [], instruments: [], newestAt: i.at, keys: [] };
    g.items.push(i);
    g.keys.push(feedKey(i));
    if (i.instrument && !g.instruments.includes(i.instrument)) g.instruments.push(i.instrument);
    if (feedMs(i.at) > feedMs(g.newestAt)) g.newestAt = i.at;
    by.set(s, g);
  });
  return Array.from(by.values()).sort((a, b) => feedMs(b.newestAt) - feedMs(a.newestAt));
}
/** New feed lines as things to read one at a time: one row per coach and market, newest first. */
export function newsByThing(items: FeedItem[]): CoachNews[] {
  const by = new Map<string, CoachNews>();
  items.forEach((i) => {
    const s = i.source ?? "";
    const k = `${s}|${i.instrument ?? ""}`;
    const g = by.get(k) ?? { source: s, items: [], instruments: i.instrument ? [i.instrument] : [], newestAt: i.at, keys: [] };
    g.items.push(i);
    g.keys.push(feedKey(i));
    if (feedMs(i.at) > feedMs(g.newestAt)) g.newestAt = i.at;
    by.set(k, g);
  });
  return Array.from(by.values()).sort((a, b) => feedMs(b.newestAt) - feedMs(a.newestAt));
}
/** How many new lines each coach has. */
export const unseenCounts = (items: FeedItem[]): Record<string, number> =>
  items.reduce<Record<string, number>>((m, i) => (i.source ? ((m[i.source] = (m[i.source] ?? 0) + 1), m) : m), {});
/** Of one coach's new lines, which instruments and trades they are about, to mark in place. */
export function unseenMarks(items: FeedItem[]): { instruments: Set<string>; trades: Set<string> } {
  const instruments = new Set<string>();
  const trades = new Set<string>();
  items.forEach((i) => {
    if (i.tradeId && isTradeLine(i)) trades.add(i.tradeId);
    else if (i.instrument) instruments.add(i.instrument);
  });
  return { instruments, trades };
}
