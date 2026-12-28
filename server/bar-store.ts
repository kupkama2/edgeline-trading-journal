/**
 * The latest bars of every market someone is looking at, kept in memory and
 * topped up rather than read again.
 *
 * A chart that runs to now used to be read whole every time its window
 * moved. For an open trade the window moves every minute (it starts half
 * the hold before the entry, and the hold grows), so the warm loop read
 * every open trade's whole window, a few hundred kilobytes, every minute,
 * around the clock. Now each market and timeframe is one series in memory:
 * read whole once, then only the bars after the last one held (the forming
 * bar again, and whatever closed since), and only the missing bars when a
 * window reaches further back. A chart is cut from the series; when the
 * series is a little behind, the chart that may (`staleOk`) is cut at once
 * and the series catches up behind it.
 *
 * Only reads from the live API are kept. A Binance read that fell back to
 * the day-files is not a series: those stop a day short of now, and a
 * series that silently ended yesterday would be worse than none. The
 * caller then reads as it always did.
 *
 * A Hyperliquid series a chart is drawn from also follows the venue's stream
 * of that market's candles (server/hl-socket.ts), when the caller names it
 * (`stream`). While that stream is unbroken since the last read, the series is
 * current without asking: the venue answers only so many questions a minute,
 * and topping up the charts of a few open trades used to take a good part of
 * them. It is read again every half hour all the same, after any break, and as
 * before when the stream has gone quiet. The settler never names a stream: it
 * still asks the venue before it judges.
 *
 * Bounded: at most SERIES_MAX series and BARS_MAX bars in all, the least
 * recently used let go first, and no series longer than PER_SERIES bars.
 */
import type { Candle } from "@shared/binance";
import { BAR_MS, type CandleRead, type Interval } from "./binance";
import { parseCandleSnapshot } from "@shared/hyperliquid";
import { hlSocket, type HlSub } from "./hl-socket";
import { registerCache } from "./meter";
import { Turn } from "./read-turn";

/** One read from the venue: the bars with open times from `from` to `to`. `turn`: its place in the venue's queue. */
export type BarRead = (from: number, to: number, allowLateStart: boolean, maxBars: number, turn: Turn) => Promise<CandleRead>;

/** How far behind a series may be and still be drawn at once while it catches up. */
const STALE_MS = 10 * 60_000;
/** The same for what is read beside a chart, as long as no bar has closed since: only the forming one is behind. */
const BESIDE_STALE_MS = 60 * 60_000;

/** How long a series is current before the next ask tops it up. */
const FRESH_MS: Record<string, number> = { "1m": 15_000, "5m": 30_000, "15m": 60_000, "1h": 2 * 60_000, "4h": 5 * 60_000, "1d": 10 * 60_000 };
/** How long a series kept current by the stream goes without being read again. */
export const FOLLOWED_MS = 30 * 60_000;
/** A stream silent this long is not trusted to be a quiet market. */
const QUIET_MS = 5 * 60_000;
/** A series nobody has asked for in this long lets its stream go. */
const UNFOLLOW_MS = 15 * 60_000;
/** Bars held back at most while a read is waited for: two hours of a 1m chart. */
const HELD_MAX = 120;
/** How many series follow a stream at once, within what one socket may subscribe to (MAX_SUBS, server/hl-socket.ts). */
const FOLLOW_MAX = 100;
export const PER_SERIES = 3_000;
/** How many bars further back than asked a read reaches: an open trade's window starts a bar earlier every few minutes, and each of those used to be a read of its own. */
const REACH_BARS = 30;
export const SERIES_MAX = 120;
export const BARS_MAX = 200_000;

interface Series {
  interval: Interval;
  bars: Candle[];
  /** Every bar with an open time from here on is held. */
  from: number;
  /** When the venue was last asked up to now. */
  syncedAt: number;
  usedAt: number;
  busy: Promise<boolean> | null;
  /** The read under way (`busy`): whoever else comes to wait for it joins. */
  turn: Turn | null;
  /** The venue's stream it follows, and how to let that go. */
  follows: { sub: HlSub; release: () => void } | null;
  /** The bars the stream sent last, and when: put on again after a read, which may be older than they are. All of them while a read is out, as it brings only those up to when it was asked for. */
  sent: { bar: Candle; at: number }[];
  /** When the stream last added to it with nothing missing. */
  toldAt: number;
}

const store = new Map<string, Series>();
let totalBars = 0;
registerCache("barSeries", () => store.size);
registerCache("bars", () => totalBars);
const followed = () => Array.from(store.values()).filter((s) => s.follows);
registerCache("followed", () => followed().length);

/** Up to when its bars are known: the last read, or what the stream added since. */
const knownAt = (s: Series): number => Math.max(s.syncedAt, s.toldAt);

/** Whether the stream has said everything since the last read, so that there is nothing to ask. */
function streamed(s: Series, now: number): boolean {
  const heard = s.follows && hlSocket()?.heard(s.follows.sub);
  if (!heard || !s.bars.length) return false;
  const bar = BAR_MS[s.interval] ?? 60_000;
  // No bar for longer than one bar: a market nobody trades, or something missed. Read as before.
  return s.syncedAt >= heard.since && now - s.syncedAt < FOLLOWED_MS && now - heard.lastAt < QUIET_MS && s.bars[s.bars.length - 1].t + 2 * bar > now;
}

/** Whether a series follows a stream that began after its last read: one more read, and the stream says the rest. */
export function readBeforeStream(key: string): boolean {
  const s = store.get(key);
  const heard = s?.follows && hlSocket()?.heard(s.follows.sub);
  return !!s && !!heard && s.syncedAt < heard.since;
}

/** Follows the venue's stream for this series, from now until nobody asks for it. */
function follow(s: Series, sub: HlSub, now: number): void {
  const sock = hlSocket();
  if (!sock || s.follows) return;
  const all = followed();
  for (const x of all) if (now - x.usedAt > UNFOLLOW_MS) unfollow(x);
  if (all.length >= FOLLOW_MAX && followed().length >= FOLLOW_MAX) return;
  const release = sock.want(sub, (data) => {
    const [bar] = parseCandleSnapshot([data]);
    if (!bar) return;
    const at = Date.now();
    // After a break the bars in between are still missing: held back until they have been read.
    const heard = sock.heard(sub);
    const whole = !!heard && s.syncedAt > 0 && s.syncedAt >= heard.since;
    s.sent = [...s.sent.filter((x) => x.bar.t !== bar.t), { bar, at }].slice(whole && !s.busy ? -3 : -HELD_MAX);
    if (!whole) return;
    put(s, bar);
    s.toldAt = at;
  });
  s.follows = { sub, release };
}

function unfollow(s: Series): void {
  s.follows?.release();
  s.follows = null;
  s.sent = [];
}

/** One bar from the stream: the forming one again, or the next. */
function put(s: Series, bar: Candle): void {
  const last = s.bars[s.bars.length - 1];
  if (last && bar.t === last.t) s.bars[s.bars.length - 1] = bar;
  else setBars(s, mergeBars(s.bars, [bar]));
}

/** Later bars replace earlier ones at the same open time; the result is in order. */
export function mergeBars(a: Candle[], b: Candle[]): Candle[] {
  if (!a.length) return b.slice();
  if (!b.length) return a.slice();
  // The common case: b starts at or after a's last bar.
  if (b[0].t >= a[a.length - 1].t) {
    const out = a[a.length - 1].t === b[0].t ? a.slice(0, -1) : a.slice();
    for (const k of b) {
      if (out.length && out[out.length - 1].t === k.t) out[out.length - 1] = k;
      else if (!out.length || k.t > out[out.length - 1].t) out.push(k);
    }
    return out;
  }
  const byT = new Map<number, Candle>();
  for (const k of a) byT.set(k.t, k);
  for (const k of b) byT.set(k.t, k);
  return Array.from(byT.values()).sort((x, y) => x.t - y.t);
}

function setBars(s: Series, bars: Candle[]): void {
  totalBars -= s.bars.length;
  if (bars.length > PER_SERIES) {
    bars = bars.slice(bars.length - PER_SERIES);
    s.from = bars[0].t;
  }
  s.bars = bars;
  totalBars += bars.length;
}

function evict(keep: string): void {
  while (store.size > SERIES_MAX || totalBars > BARS_MAX) {
    let oldest: string | null = null;
    let at = Infinity;
    for (const [k, s] of Array.from(store.entries())) {
      if (k === keep || s.busy) continue;
      if (s.usedAt < at) {
        at = s.usedAt;
        oldest = k;
      }
    }
    if (oldest == null) return;
    drop(oldest);
  }
}

function drop(key: string): void {
  const s = store.get(key);
  if (!s) return;
  unfollow(s);
  totalBars -= s.bars.length;
  store.delete(key);
}

/** Where a read for a window from `from` starts: a little earlier than asked, but never so early that the series would outgrow PER_SERIES. */
function reachBack(from: number, now: number, bar: number): number {
  return Math.min(from, Math.max(from - REACH_BARS * bar, now - (PER_SERIES - 1) * bar));
}

/** One step of bringing a series up to `from` .. now. False when the venue's answer is not one to keep. */
async function sync(key: string, s: Series, from: number, now: number, read: BarRead, allowLateStart: boolean, chart: boolean, turn: Turn): Promise<boolean> {
  const bar = BAR_MS[s.interval] ?? 60_000;
  const began = Date.now();
  // The read may have been answered before the stream's last word on a bar.
  const synced = () => {
    s.syncedAt = now;
    for (const x of s.sent) if (x.at >= began && x.bar.t >= s.from) put(s, x.bar);
  };
  if (s.bars.length === 0 && s.syncedAt === 0) {
    const start = chart ? reachBack(from, now, bar) : from;
    const r = await read(start, now, allowLateStart, PER_SERIES, turn);
    if (r.source !== "api" || r.coveredTo < now - bar) return false;
    s.from = start;
    setBars(s, r.candles.slice());
    synced();
    return true;
  }
  if (from < s.from) {
    // Only the bars before the first one held.
    const start = chart ? reachBack(from, now, bar) : from;
    const r = await read(start, s.from - 1, true, PER_SERIES, turn);
    if (r.source !== "api") return false;
    setBars(s, mergeBars(r.candles, s.bars));
    s.from = Math.min(s.from, start);
  }
  if (now - s.syncedAt >= (FRESH_MS[s.interval] ?? 60_000)) {
    // From the last bar held (it may still have been forming) to now; what the stream has put there since the last read is read too.
    const tailFrom = s.bars.length ? Math.min(s.bars[s.bars.length - 1].t, Math.max(s.from, Math.floor(s.syncedAt / bar) * bar)) : Math.max(s.from, s.syncedAt - bar);
    const r = await read(tailFrom, now, true, PER_SERIES, turn);
    if (r.source !== "api") return false;
    setBars(s, mergeBars(s.bars, r.candles));
    synced();
  }
  return true;
}

function cut(s: Series, from: number, to: number, maxBars: number): CandleRead {
  let i = 0;
  // The first bar at or after `from`.
  let lo = 0;
  let hi = s.bars.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (s.bars[m].t < from) lo = m + 1;
    else hi = m;
  }
  i = lo;
  const out: Candle[] = [];
  for (; i < s.bars.length && s.bars[i].t <= to && out.length < maxBars; i++) out.push(s.bars[i]);
  const truncated = out.length >= maxBars && i < s.bars.length && s.bars[i].t <= to;
  return { candles: out, coveredTo: truncated ? out[out.length - 1].t : to, source: "api" };
}

/**
 * The bars of `key` (a market and timeframe) from `from` to `to`, a window
 * that runs to now. Null when this window is not one to keep (too long, or
 * the venue answered from somewhere other than its live API): the caller
 * then reads it as before.
 */
export async function liveBars(
  key: string,
  interval: Interval,
  from: number,
  to: number,
  maxBars: number,
  read: BarRead,
  opts: { staleOk?: boolean; allowLateStart?: boolean; now?: number; turn?: Turn; stream?: HlSub } = {},
): Promise<CandleRead | null> {
  const now = opts.now ?? Date.now();
  const turn = opts.turn ?? new Turn();
  const bar = BAR_MS[interval] ?? 60_000;
  // Only a chart's reads reach back. The settler, which takes neither, reads exactly the window it judges.
  const chart = !!(opts.allowLateStart || opts.staleOk);
  if (!(to > now - bar) || (now - from) / bar > PER_SERIES) return null;
  let s = store.get(key);
  if (!s) {
    s = { interval, bars: [], from, syncedAt: 0, usedAt: now, busy: null, turn: null, follows: null, sent: [], toldAt: 0 };
    store.set(key, s);
    evict(key);
  }
  s.usedAt = now;
  const covered = s.syncedAt > 0 && s.from <= from;
  if (opts.stream) follow(s, opts.stream, now);
  const fresh = covered && (now - s.syncedAt < (FRESH_MS[interval] ?? 60_000) || (!!opts.stream && streamed(s, now)));
  if (fresh) return cut(s, from, to, maxBars);
  // A market's other timeframes wait longest in the venue's queue, for a read that mostly brings nothing but the forming bar.
  const noneClosed = turn.lane === "beside" && Math.floor(now / bar) === Math.floor(knownAt(s) / bar);
  if (covered && opts.staleOk && now - knownAt(s) < (noneClosed ? BESIDE_STALE_MS : STALE_MS)) {
    // Drawn now from what is held; the series catches up behind it for the next ask.
    // Whoever asked has their answer and may go; the read is still wanted.
    // Of a market's other timeframes, one somebody still waits for goes first.
    const behind = new Turn(noneClosed ? "ahead" : turn.lane);
    if (s.busy) s.turn?.join(behind);
    else void run(key, s, from, now, read, opts.allowLateStart ?? false, chart, behind).catch(() => {});
    return cut(s, from, to, maxBars);
  }
  for (let round = 0; round < 3; round++) {
    if (s.busy) {
      s.turn?.join(turn);
      await s.busy.catch(() => false);
    }
    if (store.get(key) !== s) return null;
    if (s.syncedAt > 0 && s.from <= from && now - s.syncedAt < (FRESH_MS[interval] ?? 60_000)) return cut(s, from, to, maxBars);
    if (s.busy) continue;
    const ok = await run(key, s, from, now, read, opts.allowLateStart ?? false, chart, turn);
    if (!ok) return null;
    return cut(s, from, to, maxBars);
  }
  return null;
}

function run(key: string, s: Series, from: number, now: number, read: BarRead, allowLateStart: boolean, chart: boolean, turn: Turn): Promise<boolean> {
  s.turn = turn;
  const p = sync(key, s, from, now, read, allowLateStart, chart, turn)
    .then((ok) => {
      if (!ok) drop(key);
      else evict(key);
      return ok;
    })
    .catch((err) => {
      // A series that never filled is not kept; one that did keeps what it had and tries again next ask.
      if (s.syncedAt === 0) drop(key);
      throw err;
    })
    .finally(() => {
      if (s.busy === p) s.busy = null;
    });
  s.busy = p;
  return p;
}

/** A series as saved across a restart: bars as [t, o, h, l, c, v?, tb?]. */
export interface SavedSeries {
  key: string;
  interval: Interval;
  /** When the venue was last asked, which is what the settler goes by. */
  syncedAt: number;
  /** Up to when the stream added to it since. */
  toldAt?: number;
  bars: number[][];
}
/** The series read most recently, their latest `per` bars each: what a restart reloads. */
export function snapshotSeries(max = 30, per = 700): SavedSeries[] {
  return Array.from(store.entries())
    .filter(([, s]) => s.syncedAt > 0 && s.bars.length)
    .sort((a, b) => b[1].usedAt - a[1].usedAt)
    .slice(0, max)
    .map(([key, s]) => ({
      key,
      interval: s.interval,
      syncedAt: s.syncedAt,
      ...(s.toldAt > s.syncedAt ? { toldAt: s.toldAt } : {}),
      bars: s.bars.slice(-per).map((k) => {
        const row = [k.t, k.o, k.h, k.l, k.c];
        if (k.v != null || k.tb != null) row.push(k.v ?? 0);
        if (k.tb != null) row.push(k.tb);
        return row;
      }),
    }));
}
/**
 * Series saved before a restart, put back where none is held yet. Kept as synced when they were saved: a chart
 * asked for soon after is drawn from them at once and the bars since the last read are read behind it; an older one reads only
 * the bars it is missing, never the whole window again.
 */
export function restoreSeries(list: SavedSeries[], now = Date.now()): number {
  let n = 0;
  for (const x of list) {
    if (!x?.key || store.has(x.key) || !Array.isArray(x.bars) || !x.bars.length || !(x.interval in BAR_MS)) continue;
    const bars: Candle[] = x.bars
      .filter((r) => Array.isArray(r) && r.length >= 5 && r.every((v) => typeof v === "number" && Number.isFinite(v)))
      .map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], ...(r.length > 5 ? { v: r[5] } : {}), ...(r.length > 6 ? { tb: r[6] } : {}) }));
    if (!bars.length) continue;
    const syncedAt = Math.min(Number(x.syncedAt) || 0, now);
    const toldAt = Math.min(Number(x.toldAt) || 0, now);
    const s: Series = { interval: x.interval, bars: [], from: bars[0].t, syncedAt, usedAt: Math.max(syncedAt, toldAt), busy: null, turn: null, follows: null, sent: [], toldAt };
    if (!s.syncedAt) continue;
    store.set(x.key, s);
    setBars(s, bars);
    n++;
  }
  evict("");
  return n;
}

/** For tests and ?refresh=1: every series let go. */
export function forgetBars(): void {
  store.forEach(unfollow);
  store.clear();
  totalBars = 0;
}

export function barStoreSize(): { series: number; bars: number } {
  return { series: store.size, bars: totalBars };
}
