/**
 * The Call Sheet's desk: what is new since the reader last looked, which
 * coach trades are live, what was called for today and ahead, and where
 * price sits against the levels. Pure readings of the documents, so the
 * page only draws them.
 */
import type { CandleDoc } from "./call-sheet";
import {
  CALL_CRYPTO,
  CARRY_DAYS,
  INST_NAME,
  allLevels,
  board,
  callDates,
  coachIds,
  dayDiff,
  hasT1,
  instPriority,
  isHidden,
  isT1,
  isUntracked,
  lastPrice,
  levelMid,
  levelOutcome,
  sortInstruments,
  type BoardLevel,
  type BoardRow,
  type CallCtx,
  type CallDoc,
  type CallItem,
  type CallLevel,
  type CoachTrade,
  type Consensus,
} from "./call-sheet-view";
import { isInferred, livePnl, tradeTime } from "./call-sheet-trades";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/* ---------------------------------- roles -------------------------------- */

/**
 * Which coaches fill a part of the desk: "daily" gives the day's bias and
 * levels, "outlook" the setups called ahead. Chosen in the reader's
 * preferences, else in the list of coaches; kept as data, never in code.
 */
export function coachRoles(meta: Record<string, any>, ctx: Pick<CallCtx, "hidden" | "tiers">, role: "daily" | "outlook"): string[] {
  const own = meta?.coachPrefs?.roles?.[role];
  const given = meta?.sources?.roles?.[role];
  const ids: unknown[] = Array.isArray(own) && own.length ? own : Array.isArray(given) ? given : [];
  return ids.map(String).filter((id) => !isHidden(ctx, id));
}

/* ---------------------------------- feed --------------------------------- */

/** A feed time in milliseconds, written as text or as a number of seconds or milliseconds; NaN when it is neither. */
export const feedMs = (v: unknown): number => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) : NaN);

export interface FeedItem {
  at: string;
  kind?: string;
  source?: string;
  instrument?: string;
  text?: string;
  tradeId?: string;
  result?: string;
  [k: string]: unknown;
}
export interface Feed {
  items?: FeedItem[];
  lastRunAt?: string;
  lastChangeAt?: string;
}
export const FEED_KIND: Record<string, string> = { call: "Call", video: "Video", bias: "Bias", level: "Level", trade_open: "Trade", trade_close: "Closed" };
const feedRank = (i: FeedItem): number => (i.kind === "trade_open" || i.kind === "trade_close" ? 0 : i.kind === "video" ? 2 : 1);
export const isTradeLine = (i: FeedItem): boolean => feedRank(i) === 0;
/**
 * What a feed line is remembered by, for dismissing it and for telling of it once. It is what the line is about,
 * not when the check ran or how it worded it: a later check that reports the same thing again is the same line.
 * A trade line is its trade and whether it opened or closed. Any other is its kind, coach, symbol and the time
 * of the post when the text gives one ("06:15 UTC"), else the day of the check.
 */
export const feedKey = (i: FeedItem): string => {
  if (i.tradeId && isTradeLine(i)) return ["trade", i.kind, i.tradeId].join("|");
  const text = String(i.text ?? "");
  const day = /\b(\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))\b/.exec(text)?.[1];
  const time = /\b(\d{1,2}:\d{2})(?: ?UTC| Prague)?/.exec(text)?.[1];
  return [i.kind, i.source, i.instrument, day ?? String(i.at ?? "").slice(0, 10), time ?? ""].join("|");
};
/** The key lines had before, kept so what was dismissed then stays dismissed. */
const oldFeedKey = (i: FeedItem): string => [i.at, i.kind, i.source, i.instrument, String(i.text ?? "").slice(0, 40)].join("|");
export const isDismissed = (dismissed: ReadonlySet<string>, i: FeedItem): boolean => dismissed.has(feedKey(i)) || dismissed.has(oldFeedKey(i));

/** Trades the latest check brought: marked as new wherever they are listed. */
export function newTradeIds(feed: Feed | null | undefined, dismissed: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!feed?.lastChangeAt) return out;
  (feed.items ?? []).forEach((i) => {
    if (i.at === feed.lastChangeAt && i.tradeId && !isDismissed(dismissed, i)) out.add(i.tradeId);
  });
  return out;
}

export interface News {
  /** First-tier coaches' lines (every coach's while nobody is first tier). */
  main: FeedItem[];
  rest: FeedItem[];
  t1: boolean;
}
/** Feed lines since `seenAt` (milliseconds), newest first, without the hidden, the dismissed and trades not followed. */
export function newsItems(feed: Feed | null | undefined, ctx: CallCtx, seenAt: number, dismissed: ReadonlySet<string>): News {
  const items = (feed?.items ?? [])
    .filter((i) => i && i.at && feedMs(i.at) > seenAt && !(i.source && isHidden(ctx, i.source)) && !isDismissed(dismissed, i))
    .filter((i) => !(isTradeLine(i) && ((i.source && ctx.untracked.coaches.has(i.source)) || (i.tradeId && ctx.untracked.trades.has(i.tradeId)))))
    .sort((a, b) => b.at.localeCompare(a.at) || feedRank(a) - feedRank(b))
    // The same thing reported by two checks is one line: the newest.
    .filter((i, n, all) => all.findIndex((x) => feedKey(x) === feedKey(i)) === n);
  const t1 = hasT1(ctx);
  return { main: t1 ? items.filter((i) => !i.source || isT1(ctx, i.source)) : items, rest: t1 ? items.filter((i) => !!i.source && !isT1(ctx, i.source)) : [], t1 };
}

/**
 * Everything posted since a moment (the start of the reader's day), newest first, dismissed or not: the log behind
 * the "New" card, so a line cleared there can still be opened. Hidden coaches stay out; the same thing reported by
 * two checks is one line.
 */
export function todayLog(feed: Feed | null | undefined, ctx: CallCtx, since: number): FeedItem[] {
  return (feed?.items ?? [])
    .filter((i) => i && i.at && feedMs(i.at) >= since && !(i.source && isHidden(ctx, i.source)))
    .sort((a, b) => b.at.localeCompare(a.at) || feedRank(a) - feedRank(b))
    .filter((i, n, all) => all.findIndex((x) => feedKey(x) === feedKey(i)) === n);
}

export interface FeedContext {
  call: CallDoc | null;
  it: CallItem | null;
  trade: CoachTrade | null;
  /** The coach's levels on that symbol; `hit` when the line itself names the price. */
  levels: (BoardLevel & { hit: boolean })[];
  at: string | null;
  day: string;
}
/** What sits behind one feed line: the coach's stored call for that symbol, their levels, the trade it refers to. */
export function feedContext(ctx: CallCtx, i: FeedItem): FeedContext {
  const day = (i.at ?? "").slice(0, 10);
  const cs = ctx.calls.filter((c) => c.source === i.source && c.date <= day).sort((a, b) => b.date.localeCompare(a.date));
  let call: CallDoc | null = null;
  let it: CallItem | null = null;
  if (i.instrument) {
    for (const c of cs) {
      const x = (c.items ?? []).find((z) => z.instrument === i.instrument);
      if (x) {
        call = c;
        it = x;
        break;
      }
    }
  }
  if (!call) call = cs[0] ?? null;
  let trade = i.tradeId ? (ctx.trades.find((t) => t.id === i.tradeId) ?? null) : null;
  if (!trade && (i.kind === "trade_open" || i.kind === "trade_close")) {
    trade = ctx.trades.filter((t) => t.source === i.source && t.instrument === i.instrument && (t.date ?? "") <= day).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0] ?? null;
  }
  const at = it?.at ?? call?.at ?? null;
  const nums = new Set((String(i.text ?? "").match(/\d[\d,]*\.?\d*/g) ?? []).map((x) => parseFloat(x.replace(/,/g, ""))));
  const levels = (it?.levels ?? []).map((l) => ({ ...l, src: i.source ?? "", lvStale: false, lvDate: call?.date ?? day, lvAt: at ?? undefined, hit: isNum(l.price) && (nums.has(l.price) || (isNum(l.priceHigh) && nums.has(l.priceHigh))) }));
  return { call, it, trade, levels, at, day };
}

/* ---------------------------------- near --------------------------------- */

const NEAR: Record<string, number> = { ES: 0.001, NQ: 0.001, YM: 0.001, XAU: 0.0015, XAG: 0.002, BTC: 0.004, ETH: 0.005 };
export interface NearLevel {
  k: string;
  /** Distance to the level as a fraction of price: positive when the level is above, zero inside a zone. */
  pct: number;
  l: BoardLevel;
}
/** The live price within a small band of a level from a current call: the closest one a symbol, six at most. */
export function nearLevels(ctx: CallCtx): NearLevel[] {
  const by = board(ctx, callDates(ctx.calls)[0] ?? "").by;
  const out: (NearLevel & { score: number })[] = [];
  Object.keys(by).forEach((k) => {
    const px = lastPrice(ctx.candles, k);
    if (px == null) return;
    const band = px * (NEAR[k] ?? 0.003);
    allLevels(by[k]).forEach((l) => {
      if (!isNum(l.price)) return;
      const lo = l.price;
      const hi = l.priceHigh || l.price;
      const d = px < lo ? lo - px : px > hi ? hi - px : 0;
      if (Math.abs(d) <= band) out.push({ k, pct: d / px, l, score: Math.abs(d) / band });
    });
  });
  const seen = new Set<string>();
  return out
    .sort((a, b) => a.score - b.score)
    .filter((x) => (seen.has(x.k) ? false : (seen.add(x.k), true)))
    .slice(0, 6)
    .map(({ k, pct, l }) => ({ k, pct, l }));
}

/* --------------------------------- symbols ------------------------------- */

/** A label short enough for a chart's price scale. */
export function shortLabel(s: unknown): string {
  const t = String(s || "Level").split(/ \(| — | – |; |: |, /)[0].trim();
  return t.length > 24 ? `${t.slice(0, 23)}…` : t;
}
export function consensusShort(rows: BoardRow[], cons: Consensus): string {
  if (cons.cls !== "mixed" || !cons.txt.startsWith("Split")) return cons.txt.replace(/ · (\d+) of \d+$/, " · $1");
  const n = (k: string) => rows.filter((r) => r.it.bias === k).length;
  const parts = ([["bearish", "down"], ["bullish", "up"], ["two-sided", "two-sided"]] as const).filter(([k]) => n(k)).map(([k, word]) => `${n(k)} ${word}`);
  return `Split · ${parts.join(", ")}`;
}
export const SYMBOL_GROUPS = ["Core", "Crypto", "Equities and TradFi", "Forex"] as const;
export const symbolGroup = (k: string): number => Math.floor(instPriority(k) / 100);

/** Every symbol there is anything about: a candle, a call or a trade. */
export function knownSymbols(ctx: Pick<CallCtx, "calls" | "trades" | "candles">): string[] {
  const s = new Set<string>(Object.keys(ctx.candles));
  ctx.calls.forEach((c) => (c.items ?? []).forEach((it) => it.instrument && s.add(it.instrument)));
  ctx.trades.forEach((t) => t.instrument && s.add(t.instrument));
  return sortInstruments(Array.from(s).filter((k) => /^[A-Z0-9.\-]{1,12}$/.test(k)));
}

/** Rows for one symbol even when it is not on the day's board: older calls, then each coach's latest call on any date. */
export function rowsFor(ctx: CallCtx, day: string, k: string): BoardRow[] {
  const b = board(ctx, day, true).by;
  if (b[k]) return b[k];
  const rows: BoardRow[] = [];
  coachIds(ctx).forEach((src) => {
    if (isHidden(ctx, src)) return;
    const c = ctx.calls.filter((x) => x.source === src && x.date <= day && (x.items ?? []).some((i) => i.instrument === k)).sort((a, b2) => b2.date.localeCompare(a.date))[0];
    const it = c?.items?.find((i) => i.instrument === k);
    if (!c || !it) return;
    rows.push({ src, call: c, it, stale: c.date < day, levels: it.levels ?? [], lvStale: c.date < day, lvDate: c.date, lvAt: it.at ?? c.at, fresh: false });
  });
  return rows;
}

/** A coach by id, short code or any part of the name; an exact hit wins over a partial one. */
export function findCoach(ctx: Pick<CallCtx, "calls" | "trades" | "sources">, query: string): string | null {
  const q = String(query ?? "").trim().toLowerCase();
  if (q.length < 2) return null;
  const ids = coachIds(ctx);
  const name = (id: string) => (ctx.sources[id]?.name ?? id).toLowerCase();
  const exact = ids.find((id) => id === q || (ctx.sources[id]?.short ?? "").toLowerCase() === q || name(id) === q);
  if (exact) return exact;
  return ids.find((id) => name(id).includes(q) || id.includes(q)) ?? null;
}
/** What the search box opens: a known symbol, a symbol by its name, a coach, or the text taken as a symbol. */
export function resolveSearch(ctx: CallCtx, raw: string): { kind: "symbol" | "coach"; id: string } | null {
  const q = String(raw ?? "").trim().toUpperCase();
  if (!q) return null;
  const ks = knownSymbols(ctx);
  const byName = ks.find((k) => (INST_NAME[k] ?? "").toUpperCase().includes(q));
  if (!ks.includes(q) && !byName) {
    const coach = findCoach(ctx, q);
    if (coach) return { kind: "coach", id: coach };
  }
  return { kind: "symbol", id: ks.includes(q) ? q : (byName ?? q) };
}

export interface Ladder {
  /** Levels with a price, highest first. */
  levels: (BoardLevel & { cluster: boolean })[];
  /** Price ranges where two coaches' levels sit together, lowest to highest of each pair. */
  agree: [number, number][];
  noPrice: BoardLevel[];
  /** Coaches who gave a price on this symbol. */
  sources: string[];
}
/** A symbol's levels as a ladder; `only` keeps one coach's. Two coaches' neighbouring levels within a small step are marked as agreeing. */
export function symbolLadder(rows: BoardRow[], k: string, only: string | null): Ladder {
  const all = allLevels(rows);
  const sources = Array.from(new Set(rows.filter((r) => r.levels.some((l) => isNum(l.price))).map((r) => r.src)));
  const pick = only && sources.includes(only) ? only : null;
  const lv = all.filter((l) => isNum(l.price) && (!pick || l.src === pick)).sort((a, b) => (levelMid(b) as number) - (levelMid(a) as number));
  const tol = ["ES", "NQ", "YM", "XAU", "DXY", "EURUSD"].includes(k) ? 0.002 : 0.005;
  const cl = lv.map(() => false);
  const agree: [number, number][] = [];
  for (let i = 0; i < lv.length - 1; i++) {
    const a = levelMid(lv[i]) as number;
    const b = levelMid(lv[i + 1]) as number;
    if (lv[i].src !== lv[i + 1].src && Math.abs(a - b) / b <= tol) {
      cl[i] = cl[i + 1] = true;
      agree.push([b, a]);
    }
  }
  return { levels: lv.map((l, i) => ({ ...l, cluster: cl[i] })), agree, noPrice: all.filter((l) => !isNum(l.price) && (!pick || l.src === pick)), sources };
}
/**
 * The coach a symbol's chart opens on: the one the reader last picked there when they still have levels on it,
 * otherwise the coach whose call on it is the most recent. Null when no coach gave a price.
 */
export function defaultCoach(rows: BoardRow[], sources: string[], remembered?: string | null): string | null {
  if (!sources.length) return null;
  if (remembered && sources.includes(remembered)) return remembered;
  const when = (r: BoardRow): number => Date.parse(String(r.it.at ?? r.call.at ?? r.call.date ?? "")) || 0;
  const best = rows.filter((r) => sources.includes(r.src)).sort((a, b) => when(b) - when(a))[0];
  return best?.src ?? sources[0];
}
/** Which rungs of a long ladder to show: the three either side of price. Null shows all. */
export function nearestRungs(levels: CallLevel[], last: number | null, all: boolean): Set<number> | null {
  if (last == null || all || levels.length <= 8) return null;
  let sp = levels.findIndex((l) => (levelMid(l) as number) <= last);
  if (sp < 0) sp = levels.length;
  const show = new Set<number>();
  for (let i = Math.max(0, sp - 3); i < Math.min(levels.length, sp + 3); i++) show.add(i);
  return show;
}

/* ---------------------------------- desk --------------------------------- */

const WEEK = 7 * 864e5;
const DAY_AND_HALF = 36 * 36e5;
const live = (t: CoachTrade) => t.status === "open" || t.status === "planned";

export interface DeskSignals {
  /** Live trades with an entry price, heard of this week: first tier first, then newest. */
  cards: CoachTrade[];
  /** Live, but older than a week or without an entry. */
  thin: CoachTrade[];
  /** Closed in the last day and a half. */
  closed: CoachTrade[];
}
export function deskSignals(ctx: CallCtx): DeskSignals {
  // A limit whose entry was worked out, not posted, is not an order anyone placed: it does not wait for a fill.
  const ok = (t: CoachTrade) => !isHidden(ctx, t.source) && !isUntracked(ctx, t) && !(t.status === "planned" && isInferred(t, "entry"));
  const byT = (a: CoachTrade, b: CoachTrade) => Number(isT1(ctx, b.source)) - Number(isT1(ctx, a.source)) || tradeTime(b) - tradeTime(a);
  const open = ctx.trades.filter((t) => live(t) && ok(t));
  const cards = open.filter((t) => isNum(t.entry) && ctx.now - tradeTime(t) <= WEEK).sort(byT);
  const thin = open.filter((t) => !cards.includes(t)).sort(byT);
  const closed = ctx.trades.filter((t) => !live(t) && ok(t) && ctx.now - tradeTime(t) <= DAY_AND_HALF).sort((a, b) => tradeTime(b) - tradeTime(a));
  return { cards, thin, closed };
}
/** Reward to risk as the coach posted it; null without all three prices. */
export function postedRR(t: CoachTrade): number | null {
  const risk = isNum(t.entry) && isNum(t.stop) ? Math.abs(t.entry - t.stop) : null;
  return risk && isNum(t.target) && isNum(t.entry) ? Math.abs(t.target - t.entry) / risk : null;
}

/** A level a trade can be built on, rather than one given in passing. */
/** What kind of level it is, for telling them apart on a chart: a box the coach trades from, a value-area level, a higher-timeframe level, or any other. */
export type LevelSort = "box" | "profile" | "big" | "other";
export function levelSort(l: CallLevel): LevelSort {
  const label = l.label ?? "";
  if (l.tradable === true || isNum(l.priceHigh) || /^box\b/i.test(label)) return "box";
  if (/yearly|monthly|weekly|giga|\bhtf\b|daily chart/i.test(label)) return "big";
  if (/\b(n|p|pm|pw|nw|d|w|m)?(poc|vah|val|vwap|avwap)\b/i.test(label)) return "profile";
  return "other";
}
/**
 * How strongly to draw each level, 1 down to 0.2, by how near it is to the price: the nearest at full strength,
 * the farthest faint. By rank, not distance, so one far level does not flatten the rest.
 */
export function levelFades(levels: CallLevel[], last: number | null): number[] {
  // A handful of levels all keep their strength and their labels: fading is for a crowded chart.
  if (last == null || levels.length <= 5) return levels.map(() => 1);
  const dist = levels.map((l) => {
    const lo = isNum(l.price) ? l.price : NaN;
    const hi = isNum(l.priceHigh) ? l.priceHigh : lo;
    // A zone the price is inside is at no distance.
    return last >= Math.min(lo, hi) && last <= Math.max(lo, hi) ? 0 : Math.min(Math.abs(lo - last), Math.abs(hi - last));
  });
  const order = dist.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const out = levels.map(() => 1);
  order.forEach(([, i], rank) => (out[i] = Math.round((1 - 0.8 * (rank / (levels.length - 1))) * 100) / 100));
  return out;
}

/**
 * Which side of a level a coach leans to, read from its words: "above 48,300 = recovery" is bullish above it,
 * "lose 45,800 and it opens 42,700" is bearish below. Null when the words say neither.
 */
export function levelLean(l: CallLevel): "bull-above" | "bear-below" | null {
  const t = `${l.label ?? ""} ${l.idea ?? ""}`.toLowerCase();
  const above = /\b(above|over|reclaim\w*|hold\w* above|break\w* (?:above|out))\b/.test(t);
  const below = /\b(below|under|lose|loses|lost|losing|break\w* (?:below|down))\b/.test(t);
  const bull = /\b(bull\w*|recover\w*|long\w*|upside|higher|squeeze|reclaim\w*)\b/.test(t);
  const bear = /\b(bear\w*|short\w*|downside|lower|new low|dump|fail\w*)\b/.test(t);
  // An area to sell or buy from ("short area just below 50K") is a place to fade, not a side to lean to.
  if (/\b(area|zone|resistance|supply|support|demand)\b/.test(t) && !/\b(bullish above|bearish below)\b/.test(t)) return null;
  if (above && bull && !(below && bear)) return "bull-above";
  if (below && bear && !(above && bull)) return "bear-below";
  return null;
}

export const isKeyLevel = (l: CallLevel): boolean => l.horizon !== "scalp" && (l.tradable === true || (l.tradable == null && (isNum(l.priceHigh) || /box|entry|key/i.test(l.label ?? ""))));

export interface DailyPick {
  src: string;
  call: CallDoc;
  it: CallItem;
  levels: BoardLevel[];
  key: number;
}
export interface DeskDaily {
  /** Symbols with a daily call, index futures first. */
  keys: string[];
  picks: DailyPick[];
}
/** The daily coaches' latest word on each symbol, from the last few days. */
export function deskDaily(ctx: CallCtx, day: string, ids: string[]): DeskDaily {
  const picks: DailyPick[] = [];
  ids.forEach((id) => {
    const cs = ctx.calls.filter((c) => c.source === id && c.date <= day && dayDiff(day, c.date) <= CARRY_DAYS).sort((a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at)));
    const seen = new Set<string>();
    cs.forEach((c) =>
      (c.items ?? []).forEach((it) => {
        if (seen.has(it.instrument)) return;
        seen.add(it.instrument);
        const levels = (it.levels ?? []).filter((l) => isNum(l.price)).map((l) => ({ ...l, src: id, lvStale: c.date < day, lvAt: it.at ?? c.at, lvDate: c.date }));
        picks.push({ src: id, call: c, it, levels, key: levels.filter((l) => isKeyLevel(l) || l.horizon === "scalp").length });
      }),
    );
  });
  const dp = (x: string) => (["ES", "NQ"].indexOf(x) + 1 || 9) * 1000 + instPriority(x);
  return { keys: Array.from(new Set(picks.map((p) => p.it.instrument))).sort((a, b) => dp(a) - dp(b)), picks };
}

export interface AheadBlock {
  k: string;
  /** Open setups, nearest to price first (highest first without a price). */
  levels: BoardLevel[];
  says: { src: string; call: CallDoc; it: CallItem }[];
}
/**
 * Setups called in advance by the outlook coaches and not played out yet:
 * swing levels, levels with an idea of how to trade them, and the big
 * timeframe marks. A daily coach's levels for today belong to Today.
 */
export function deskAhead(ctx: CallCtx, day: string, daily: string[], outlook: string[]): AheadBlock[] {
  const isDaily = new Set(daily);
  const rows: { k: string; L: BoardLevel }[] = [];
  const seen = new Set<string>();
  const says: Record<string, AheadBlock["says"]> = {};
  outlook.forEach((id) => {
    const cs = ctx.calls.filter((c) => c.source === id && c.date <= day && dayDiff(day, c.date) <= 10).sort((a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at)));
    const first = new Set<string>();
    cs.forEach((c) =>
      (c.items ?? []).forEach((it) => {
        const k = it.instrument;
        const latest = !first.has(k);
        if (latest) {
          first.add(k);
          (says[k] ??= []).push({ src: id, call: c, it });
        }
        (it.levels ?? []).forEach((l) => {
          if (!isNum(l.price) || l.horizon === "scalp") return;
          if (!(l.horizon === "swing" || l.idea || l.tradable === true || /giga|yearly|monthly|weekly/i.test(l.label ?? ""))) return;
          if (isDaily.has(id) && latest && c.date === day && l.horizon !== "swing") return;
          const key = [id, k, l.price, l.priceHigh].join("|");
          if (seen.has(key)) return;
          seen.add(key);
          const L: BoardLevel = { ...l, src: id, lvStale: c.date < day, lvAt: it.at ?? c.at, lvDate: c.date };
          const o = levelOutcome(L, k, L.lvAt, ctx.candles);
          if (o && ["held", "broke", "stalled"].includes(o.status ?? "")) return;
          rows.push({ k, L });
        });
      }),
    );
  });
  return sortInstruments(Array.from(new Set(rows.map((r) => r.k)))).map((k) => {
    const last = lastPrice(ctx.candles, k);
    const mid = (l: BoardLevel) => levelMid(l) as number;
    const levels = rows.filter((r) => r.k === k).map((r) => r.L).sort((a, b) => (last != null ? Math.abs(mid(a) - last) - Math.abs(mid(b) - last) : mid(b) - mid(a)));
    return { k, levels, says: (says[k] ?? []).filter((s) => ((s.it.plan as unknown[] | undefined) ?? []).length > 0 || !!s.it.context) };
  });
}

/* ----------------------------- running trades ---------------------------- */

export interface Running {
  /** Open first, then those with a live reading, newest first; first tier ahead when anyone is. */
  rich: CoachTrade[];
  /** Open with no entry posted. */
  thin: CoachTrade[];
  hidden: CoachTrade[];
  open: number;
  closed: number;
  /** Net of the open trades that can be measured, in R, and how many that is. */
  netR: number | null;
  tracked: number;
}
/** Trades opened or closed in the last day and a half, and anything open heard of this week, or of any age with `aged`. */
export function runningTrades(ctx: CallCtx, aged = false): Running {
  const base = ctx.trades.filter((t) => !isHidden(ctx, t.source) && (ctx.now - tradeTime(t) <= DAY_AND_HALF || (t.status === "open" && (aged || ctx.now - tradeTime(t) <= WEEK))));
  const hidden = base.filter((t) => isUntracked(ctx, t));
  const list = base.filter((t) => !isUntracked(ctx, t));
  const thin = list.filter((t) => t.status === "open" && !isNum(t.entry));
  const has = (t: CoachTrade) => Number(!!livePnl(t, ctx.candles));
  const rich = list.filter((t) => !thin.includes(t)).sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || has(b) - has(a) || tradeTime(b) - tradeTime(a));
  if (hasT1(ctx)) rich.sort((a, b) => Number(isT1(ctx, b.source)) - Number(isT1(ctx, a.source)));
  const rs = list.map((t) => livePnl(t, ctx.candles)?.R).filter(isNum);
  const open = list.filter((t) => t.status === "open").length;
  return { rich, thin, hidden, open, closed: list.length - open, netR: rs.length ? rs.reduce((a, r) => a + r, 0) : null, tracked: rs.length };
}

/* ---------------------------------- chart -------------------------------- */

/** Bars folded into a longer timeframe (seconds a bar). */
export function aggregateBars(cd: CandleDoc, size: number): CandleDoc {
  const line = !!cd.line || !cd.o || !cd.h || !cd.l;
  const m = new Map<number, { o: number; h: number; l: number; c: number }>();
  cd.t.forEach((t, i) => {
    const b = Math.floor(t / size) * size;
    const c = cd.c[i];
    const p = m.get(b);
    if (line) return void m.set(b, { o: c, h: c, l: c, c });
    const o = (cd.o as number[])[i];
    const h = (cd.h as number[])[i];
    const l = (cd.l as number[])[i];
    if (p) {
      p.h = Math.max(p.h, h);
      p.l = Math.min(p.l, l);
      p.c = c;
    } else m.set(b, { o, h, l, c });
  });
  const t = Array.from(m.keys()).sort((a, b) => a - b);
  const col = (f: "o" | "h" | "l" | "c") => t.map((x) => (m.get(x) as { o: number; h: number; l: number; c: number })[f]);
  return { ...cd, tf: size, t, c: col("c"), ...(line ? { line: true, o: undefined, h: undefined, l: undefined } : { o: col("o"), h: col("h"), l: col("l") }) };
}

/** The symbol on TradingView, for a link out; null when there is no obvious one. */
export function tradingViewSymbol(k: string, src?: string): string | null {
  const fixed: Record<string, string> = { ES: "CME_MINI:ES1!", NQ: "CME_MINI:NQ1!", YM: "CBOT_MINI:YM1!", XAU: "COMEX:GC1!", XAG: "COMEX:SI1!", WTI: "NYMEX:CL1!", BTC: "BINANCE:BTCUSDT" };
  if (fixed[k]) return fixed[k];
  if (CALL_CRYPTO.has(k) || (src ?? "").startsWith("binance") || src === "hyperliquid") return `BINANCE:${k}USDT`;
  return null;
}
