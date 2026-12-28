/**
 * Charts read ahead of the page.
 *
 * A trade's chart is wanted the moment the trade is opened, and the trades
 * that get opened are the ones on now and the ones just closed. So their
 * windows are read into the cache before anybody asks: every minute for
 * the open ones, whose window moves with the clock, and once for the ones
 * closed in the last day, whose window does not. A venue that refuses
 * costs nothing here but a quick failure; the breaker in binance-ban.ts
 * sees to that.
 *
 * "Before anybody asks" needs somebody who might. The clock used to warm
 * every account's charts every minute around the clock: a query for who has
 * live trades, their trades, and a request to the venue for each open one,
 * with nobody at the page for most of a day. It now warms for the people
 * who are there: anyone with a tab open (the page's event stream says so)
 * or who asked for their trades in the last few minutes, the latter warmed
 * at once so the first chart of a visit is ready.
 *
 * Except the open and waiting trades: their charts are the first ones opened,
 * and a visit that has to wait for them is the slow visit. They are a handful,
 * so they are read every tick whoever is there, and the chart route draws
 * from that read at once while it reads again (server/candles.ts).
 *
 * "Read" is cheap now. Each market and timeframe is a series in memory
 * (server/bar-store.ts) that a tick only tops up with the bars since its
 * last: a tick used to read every open trade's whole window again, because
 * an open trade's window starts earlier each minute. So while somebody is
 * at the page the timeframes a live trade is switched to are kept warm too.
 *
 * And on Hyperliquid the markets with a trade on, the journal's, Propr's and
 * the coach account's, follow the venue's stream on every timeframe the
 * Terminal has: their charts are current whenever they are opened, and a tick
 * asks the venue nothing (`followTraded`).
 */
import { inArray, notInArray, or, and, gt, eq, isNotNull } from "drizzle-orm";
import { trades, users } from "@shared/schema";
import { venueOfAccount } from "@shared/hyperliquid";
import { BAR_MS, type Interval } from "./binance";
import { hlSocket } from "./hl-socket";
import { readLive } from "./propr-live";
import { readHl } from "./coach-hl";
import { candleStore, db, storageFor } from "./storage";
import { ensureCatalogue } from "./outcomes";
import { hyperliquidAssets } from "./hyperliquid";
import { readBeforeStream } from "./bar-store";
import { pairForTradeAt, readCandlesAt, seriesKey } from "./candles";
import { Turn } from "./read-turn";
import { chartWindow } from "./chart-window";
import { listeningUsers } from "./events";
import { replaySweep } from "./placement";

const RECENT_MS = 24 * 60 * 60_000;
/** The timeframes a chart of a trade on now is most often switched to: kept warm too while somebody is at the page. */
const SWITCHED_TO = ["15m", "1h", "4h"];

/**
 * `which`: "live" the open and waiting trades only (warmed for everyone, all the time: their charts are the ones
 * opened first, and their windows move with the clock), "all" those and the ones closed in the last day.
 */
export async function warmCharts(now = Date.now(), onlyUser?: number, which: "all" | "live" = "all"): Promise<{ users: number; warmed: number; failed: number }> {
  const since = new Date(now - RECENT_MS).toISOString();
  const onNow = inArray(trades.status, ["open", "pending"]);
  const live = which === "live" ? onNow : or(onNow, and(eq(trades.status, "closed"), gt(trades.exitTime, since)));
  const rows = await db
    .selectDistinct({ userId: trades.userId })
    .from(trades)
    .where(onlyUser != null ? and(live, eq(trades.userId, onlyUser)) : live);
  /*
   * A trial journal's charts are warmed only while its visitor is at the page (onlyUser): kept warm for
   * everyone all the time, a week of strangers' open positions would be read every few minutes.
   */
  if (onlyUser == null && rows.length) {
    const guests = new Set(
      (await db.select({ id: users.id }).from(users).where(and(inArray(users.id, rows.map((r) => r.userId)), isNotNull(users.guestWallet)))).map((r) => r.id),
    );
    for (let i = rows.length - 1; i >= 0; i--) if (guests.has(rows[i].userId)) rows.splice(i, 1);
  }
  const out = { users: rows.length, warmed: 0, failed: 0 };
  const cat = await ensureCatalogue();
  let hlNames: Awaited<ReturnType<typeof hyperliquidAssets>> | null = null;
  for (const { userId } of rows) {
    const s = storageFor(userId);
    const mine = (await s.listLiveTrades(since)).filter((t) => !t.scalp && (which === "all" || t.status === "open" || t.status === "pending"));
    for (const t of mine) {
      try {
        if (venueOfAccount(t.account) === "hyperliquid" && !hlNames) hlNames = await hyperliquidAssets().catch(() => []);
        const pair = pairForTradeAt(t, cat, venueOfAccount(t.account) === "hyperliquid" ? (hlNames ?? []) : []);
        if (!pair) continue;
        // The chart's own timeframe, and for someone at the page the ones a trade on now is switched to.
        const tfs = which === "all" && (t.status === "open" || t.status === "pending") ? [undefined, ...SWITCHED_TO] : [undefined];
        const seen = new Set<string>();
        for (const tf of tfs) {
          const w = chartWindow(t, tf, undefined, now);
          if (seen.has(w.interval)) continue;
          seen.add(w.interval);
          await readCandlesAt(pair, w.interval, w.from, w.to, 1200, true, true, new Turn("ahead"));
        }
        out.warmed += 1;
      } catch {
        out.failed += 1;
      }
    }
  }
  return out;
}

/** The Terminal's own timeframes, and as many bars as it opens with (/api/terminal/candles). */
const TRADED_TFS: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const TERMINAL_BARS = 600;
/** So many markets at most: six streams each, of the hundred a server follows. */
const TRADED_MAX = 12;
/** When each traded market and timeframe was last asked for, so that a quiet market costs one read in ten minutes, and whether that failed. */
const tradedAt = new Map<string, { at: number; failed: boolean }>();
const TRADED_EVERY_MS = 10 * 60_000;
/** The soonest one is asked for again, when its stream has begun anew or its read failed: a stream that keeps breaking, or a market the venue refuses, must not take the venue's minute from the charts on screen. */
const TRADED_AGAIN_MS = 3 * 60_000;

/** The Hyperliquid markets with a trade on or waiting: the owner's journal, Propr and the coach account. What is on comes first. */
export async function tradedCoins(): Promise<string[]> {
  const guests = db.select({ id: users.id }).from(users).where(isNotNull(users.guestWallet));
  const rows = await db.select().from(trades).where(and(inArray(trades.status, ["open", "pending"]), notInArray(trades.userId, guests)));
  const names = rows.length ? await hyperliquidAssets().catch(() => []) : [];
  const on: string[] = [];
  const waiting: string[] = [];
  for (const t of rows) {
    if (t.scalp) continue;
    // A pair picked by hand may be Hyperliquid's whatever the account is.
    const pair = pairForTradeAt(t, [], venueOfAccount(t.account) === "hyperliquid" ? names : []);
    if (pair?.venue === "hyperliquid" && pair.market === "futures") (t.status === "open" ? on : waiting).push(pair.symbol);
  }
  for (const doc of await Promise.all([readLive().catch(() => null), readHl().catch(() => null)]))
    for (const t of doc?.trades ?? []) if (t.state !== "done") (t.state === "open" ? on : waiting).push(t.ticket.coin);
  return Array.from(new Set([...on, ...waiting])).slice(0, TRADED_MAX);
}

/** Every traded market on every timeframe of the Terminal, read once and then kept current by the venue's stream. Nothing without the stream. */
export async function followTraded(): Promise<void> {
  if (!hlSocket() || following) return;
  following = true;
  try {
    await followAll();
  } finally {
    following = false;
  }
}
let following = false;
async function followAll(): Promise<void> {
  const coins = await tradedCoins();
  const keep = new Set<string>();
  for (const coin of coins)
    for (const tf of TRADED_TFS) {
      const pair = { symbol: coin, market: "futures" as const, venue: "hyperliquid" as const };
      const key = seriesKey(pair, tf);
      keep.add(key);
      // The time of each read, not of the tick: after a deploy they wait for one another, and a window that ended a minute ago is not followed.
      const now = Date.now();
      // The read that starts a stream comes before its first word, so it takes a second one before the stream is enough.
      const was = tradedAt.get(key);
      if (was && now - was.at < (was.failed || readBeforeStream(key) ? TRADED_AGAIN_MS : TRADED_EVERY_MS)) continue;
      const asked = { at: now, failed: false };
      tradedAt.set(key, asked);
      await readCandlesAt(pair, tf, now - BAR_MS[tf] * TERMINAL_BARS, now, 1200, true, true, new Turn("ahead")).catch(() => (asked.failed = true));
    }
  Array.from(tradedAt.keys()).forEach((k) => keep.has(k) || tradedAt.delete(k));
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let everyMs = 0;

/** How long after somebody last asked for their trades their charts are still kept warm without a tab's stream to go by. */
const INTEREST_MS = 10 * 60_000;
/** userId → when they last asked, and when their charts were last warmed. */
const interest = new Map<number, { seen: number; warmed: number }>();

async function warmFor(userId: number, now = Date.now()): Promise<void> {
  const mine = interest.get(userId) ?? { seen: 0, warmed: 0 };
  interest.set(userId, { ...mine, warmed: now });
  const r = await warmCharts(now, userId);
  if (r.failed) console.error(`[charts] warmed ${r.warmed}, ${r.failed} could not be read`);
}

/**
 * Somebody asked for their trades: their charts are wanted next. Warmed now
 * if they have not been within the clock's period, and kept warm by the tick
 * for a few minutes after. Nothing when the warm is switched off.
 */
export function chartsWanted(userId: number, now = Date.now()): void {
  if (!(everyMs > 0)) return;
  const mine = interest.get(userId) ?? { seen: 0, warmed: 0 };
  interest.set(userId, { ...mine, seen: now });
  if (now - mine.warmed < everyMs) return;
  void warmFor(userId, now).catch((err: any) => console.error("[charts] warm:", String(err?.message ?? err).slice(0, 200)));
}

/** Every minute, for whoever is there. `CHART_WARM_MS=0` turns it off. */
export function startChartWarm(every = Number(process.env.CHART_WARM_MS ?? "60000")): void {
  if (!(every > 0)) return;
  everyMs = every;
  // From zero, so the first tick after every start prunes: this host sleeps, and a process that rarely lives six hours would otherwise never prune at all.
  let lastPrune = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      // Rows past their time, gone — a few times a day is plenty.
      if (now - lastPrune > 6 * 60 * 60_000) {
        lastPrune = now;
        await candleStore.prune().catch(() => 0);
      }
      const there = new Set<number>(listeningUsers());
      Array.from(interest.entries()).forEach(([userId, i]) => {
        if (now - i.seen <= INTEREST_MS) there.add(userId);
        else if (!there.has(userId)) interest.delete(userId);
      });
      // Open and waiting trades, for everyone, every tick: the first chart of a visit is then already read.
      await warmCharts(now, undefined, "live").catch((err: any) => console.error("[charts] warm live:", String(err?.message ?? err).slice(0, 200)));
      // Not waited for: after a deploy it has every one of them to read, behind the charts.
      void followTraded().catch((err: any) => console.error("[charts] follow:", String(err?.message ?? err).slice(0, 200)));
      // The day's closed ones too, for whoever is there.
      const users = Array.from(there);
      for (let i = 0; i < users.length; i++) await warmFor(users[i], now);
      // And a couple of trades not yet played again on the candles, for the Stats page's placement card.
      for (let i = 0; i < users.length; i++) await replaySweep(users[i], 2, now).catch(() => null);
    } catch (err: any) {
      console.error("[charts] warm:", String(err?.message ?? err).slice(0, 200));
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), everyMs);
  timer.unref();
}

export function stopChartWarm(): void {
  if (timer) clearInterval(timer);
  timer = null;
  everyMs = 0;
  interest.clear();
}
