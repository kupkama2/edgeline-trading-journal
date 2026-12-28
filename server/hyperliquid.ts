/**
 * Hyperliquid's perp universe, fetched and cached.
 *
 * One public endpoint, no key: `POST /info {"type":"meta"}` answers with
 * every perp the venue lists, delisted ones flagged. Reading it is in
 * shared/hyperliquid.ts and pure; this file asks, remembers, and reports.
 *
 * The universe is refreshed once a day and read from the database between
 * refreshes, the same way the Binance catalogue is. A venue that cannot be
 * reached is an empty universe with a reason attached, never a thrown error:
 * the picker losing one column of suggestions is not a broken journal.
 */
import { fetch as undiciFetch } from "undici";
import { egressFor } from "./egress";
import {
  parseAllMids,
  parseCandleSnapshot,
  parseFundingHistory,
  parseHistoricalOrders,
  parseHyperliquidMeta,
  parsePerpDexs,
  parseUserFills,
  perpsFromMids,
  type HlFill,
  type HlOrder,
  type HyperliquidPerp,
  parseClearinghouseState,
  parseFrontendOpenOrders,
  type HlPosition,
  type HlOpenOrder,
} from "@shared/hyperliquid";
import type { Candle } from "@shared/binance";
import type { CandleRead, Interval } from "./binance";
import { hyperliquid as universe } from "./storage";
import { hlSocket, type HlSub } from "./hl-socket";
import { metered, registerCache } from "./meter";
import { ReadDropped, Turn, type Lane } from "./read-turn";

const BASE = (process.env.HYPERLIQUID_BASE || "https://api.hyperliquid.xyz").replace(/\/+$/, "");

const TTL_MS = 24 * 60 * 60 * 1000;
/**
 * How long a failed fetch is left alone before it is tried again.
 *
 * Without this an empty cache is "stale" on every request, and every open of
 * the trade form would wait out a twelve-second timeout against a venue that
 * refused a minute ago.
 */
const RETRY_MS = 10 * 60 * 1000;

export interface HyperliquidStatus {
  lastTriedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  /** Perps the last successful fetch returned, delisted ones included. */
  perps: number;
  /** Builder-deployed perp DEXs the last refresh found beyond the main one. */
  dexes: number;
  /** How many of `perps` came from those books rather than the coin universe. */
  builderPerps: number;
  /** How many the per-book listings missed and the price feed supplied. */
  fromMids: number;
  /**
   * Why there are no builder books, when there are none for a reason. Null
   * both when they loaded and when the venue simply has none — those two are
   * fine, and only a refusal is worth printing.
   */
  dexError: string | null;
}

const status: HyperliquidStatus = {
  lastTriedAt: null,
  lastOkAt: null,
  lastError: null,
  perps: 0,
  dexes: 0,
  builderPerps: 0,
  fromMids: 0,
  dexError: null,
};
export const hyperliquidStatus = (): HyperliquidStatus => ({ ...status });

const host = () => new URL(BASE).hostname;

/**
 * One question to the venue. Everything Hyperliquid answers — the universe,
 * a wallet's fills, a coin's candles or funding, every mid at once — is a
 * POST to /info with a `type`, and this is the only place the request is
 * written.
 */
export async function hlInfo(body: Record<string, unknown>, timeoutMs = 12_000, opts: { lane?: Lane | Turn } = {}): Promise<unknown> {
  return info(body, timeoutMs, opts.lane ?? "now");
}

/* ------------------------------- the budget ------------------------------- */

/**
 * One weight budget for every request this process sends the venue.
 *
 * Hyperliquid allows an aggregated weight of 1200 a minute per IP: 2 for a
 * wallet's state, the mids or a book, 20 for most other reads, a candle
 * read 20 plus one per 60 bars. The screener, the liquidation map, the
 * tracker and the portfolio used to pace themselves each on its own, and
 * together they went over — a screener run with the liquidation map behind
 * it left the portfolio reading HTTP 429 for every wallet.
 *
 * Six lanes, each allowed to fill only so much of the minute, so the more
 * urgent always finds room. "now" may use all of it: accounts, positions,
 * orders, rules, and whatever does not say otherwise. "chart" is the chart on
 * screen. "beside" is what a page reads beside it: the market's other
 * timeframes and its history, the day's bias. "ahead" is charts nobody has opened yet. These
 * two move up a lane as they wait (after 30 s beside a chart, after each minute ahead of one), as far as
 * "late", which still leaves room for a chart opened now. The Call Sheet's price
 * run lets every read somebody waits for go before its own, for a minute at
 * most, until it is short of time itself.
 * "background" is the screener, the liquidation map and snapshots. After a
 * 429 the background lane stands back for a while, and the others wait a beat
 * and try again twice before they give up.
 */
export type { Lane };
const LIMIT = Number(process.env.HL_WEIGHT_PER_MIN ?? "1100");
// Half the minute at most: a chart someone has open never queues behind a scan.
const BACKGROUND_SHARE = Number(process.env.HL_BACKGROUND_SHARE ?? "0.5");
const SHARE: Record<Lane, number> = { now: 1, chart: 0.9, late: 0.8, beside: 0.65, ahead: 0.45, background: BACKGROUND_SHARE };
const BACKOFF_MS = Number(process.env.HL_BACKOFF_MS ?? "30000");
const RETRY_WAITS = (process.env.HL_RETRY_WAITS ?? "2000,6000").split(",").map(Number);
const LIGHT = new Set(["clearinghouseState", "spotClearinghouseState", "allMids", "l2Book", "orderStatus", "exchangeStatus"]);
const INTERVAL_MS: Record<string, number> = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3 };

export function weightOf(body: Record<string, unknown>): number {
  const type = String(body.type);
  if (LIGHT.has(type)) return 2;
  if (type === "userRole") return 60;
  if (type === "candleSnapshot") {
    const req = (body.req ?? {}) as { interval?: string; startTime?: number; endTime?: number };
    const step = INTERVAL_MS[String(req.interval)] ?? 3600e3;
    const bars = Math.min(5000, Math.max(1, ((req.endTime ?? Date.now()) - (req.startTime ?? 0)) / step));
    return 20 + Math.ceil(bars / 60);
  }
  return 20;
}

const spent: { at: number; w: number; lane: Lane; type: string }[] = [];
// Who the last minute went to, for the [meter] line.
for (const lane of Object.keys(SHARE) as Lane[]) registerCache(`hl-${lane}`, () => spent.reduce((sum, x) => sum + (x.lane === lane && Date.now() - x.at < 60_000 ? x.w : 0), 0));
// Of the urgent ones, what candles took: they are what a chart waits behind.
registerCache("hl-now-candles", () => spent.reduce((sum, x) => sum + (x.lane === "now" && x.type === "candleSnapshot" && Date.now() - x.at < 60_000 ? x.w : 0), 0));
let standBackUntil = 0;
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The reads waiting for room. */
const queued = new Set<{ turn: Turn }>();
/** How long a read nobody looks at lets the others go first, and how often it looks again. */
const YIELD_MS = 60_000;
const YIELD_LOOK_MS = 250;
const somebodyWaits = () => Array.from(queued).some(({ turn }) => !turn.yields && !turn.dropped && turn.lane !== "ahead" && turn.lane !== "background");

async function take(w: number, turn: Turn, type: string): Promise<void> {
  const place = { turn };
  try {
    await room(w, turn, type, () => void queued.add(place));
  } finally {
    queued.delete(place);
  }
}

async function room(w: number, turn: Turn, type: string, waits: () => void): Promise<void> {
  const since = Date.now();
  for (;;) {
    if (turn.dropped) throw new ReadDropped("Nobody is waiting for this read any more.");
    // Read anew each time round: the turn may have been moved up while it waited.
    const now = Date.now();
    const cap = Math.floor(LIMIT * SHARE[turn.laneAfter(now - since)]);
    if (turn.lane === "background" && now < standBackUntil) {
      await turn.wait(standBackUntil - now);
      continue;
    }
    if (turn.yields && now - since < YIELD_MS && somebodyWaits()) {
      await turn.wait(YIELD_LOOK_MS);
      continue;
    }
    while (spent.length && now - spent[0].at >= 60_000) spent.shift();
    const used = spent.reduce((sum, x) => sum + x.w, 0);
    if (used + w <= cap || spent.length === 0) {
      spent.push({ at: now, w, lane: turn.lane, type });
      return;
    }
    // Wait for enough of the minute to roll off to fit this one.
    let freed = used + w - cap;
    let until = spent[0].at;
    for (const x of spent) {
      until = x.at;
      freed -= x.w;
      if (freed <= 0) break;
    }
    waits();
    await turn.wait(Math.max(50, Math.min(until + 60_000 - now + 10, turn.nextStep(now - since))));
  }
}

/** A refusal with its status, so a caller can tell a rate limit (429) from the rest. */
export class HlHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function info(body: Record<string, unknown>, timeoutMs = 12_000, lane: Lane | Turn = "now", meter = "hl"): Promise<unknown> {
  const turn = lane instanceof Turn ? lane : new Turn(lane);
  const w = weightOf(body);
  for (let attempt = 0; ; attempt++) {
    await take(w, turn, String(body.type));
    try {
      return await infoOnce(body, timeoutMs, meter);
    } catch (err) {
      if (!(err instanceof HlHttpError && err.status === 429)) throw err;
      standBackUntil = Math.max(standBackUntil, Date.now() + BACKOFF_MS);
      // The background callers have their own retry; someone waiting on a page gets two more tries.
      if (turn.lane === "background" || attempt >= RETRY_WAITS.length) throw err;
      await nap(RETRY_WAITS[attempt]);
    }
  }
}

async function infoOnce(body: Record<string, unknown>, timeoutMs: number, meter = "hl"): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = metered(`${meter}:${String(body.type)}`, await undiciFetch(`${BASE}/info`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal,
      dispatcher: egressFor(BASE),
    } as any));
    if (!res.ok) throw new HlHttpError(res.status, `${host()} → HTTP ${res.status} on /info (${String(body.type)})`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How many builder-deployed DEXs are worth asking about in one refresh.
 *
 * Each is its own round trip and the list is open-ended — anybody can deploy
 * one. The universe is fetched once a day, so this is a ceiling on a daily
 * cost rather than a limit on anything a trader does, and a cap that is
 * plainly too low is better than a refresh that takes a minute.
 */
const MAX_DEXES = 40;

/**
 * Every perp the venue lists, across every book it lists them in.
 *
 * Hyperliquid's own universe is the coin perps. The equity and commodity
 * perps are deployed by builders (HIP-3) into SEPARATE perp DEXs, each with
 * its own universe, and none of them appear in the default answer — which is
 * why a trade on one used to match nothing, chart nothing, and settle never.
 *
 * The extra books are strictly a bonus. The main universe is fetched first
 * and its failure is still the failure; everything after it is best-effort,
 * so a builder DEX that is slow, renamed or gone leaves the journal exactly
 * where it was rather than taking the coin perps down with it.
 */
/** Which builder books gave no answer at the last read: their names, or "all" when the list of books itself did not come. */
let unanswered: string[] | "all" = [];

/** A fresh list, with the rows already stored for the books that did not answer kept in it: silence is not a delisting. */
export function withUnanswered(fresh: HyperliquidPerp[], stored: HyperliquidPerp[], silent: string[] | "all"): HyperliquidPerp[] {
  if (silent !== "all" && silent.length === 0) return fresh;
  const key = (p: HyperliquidPerp) => `${p.dex ?? ""}:${p.name.toUpperCase()}`;
  const kept = stored.filter((p) => p.dex && (silent === "all" || silent.includes(p.dex)));
  // The stored row wins: what the price feed alone knows of a market lacks its leverage.
  const have = new Set(kept.map(key));
  return [...fresh.filter((p) => !have.has(key(p))), ...kept];
}

export async function fetchHyperliquidPerps(): Promise<HyperliquidPerp[]> {
  status.lastTriedAt = new Date().toISOString();
  try {
    const perps = parseHyperliquidMeta(await info({ type: "meta" }));
    if (perps.length === 0) throw new Error(`${host()} answered /info without a universe`);

    /*
     * The builder books, and WHY when there are none.
     *
     * Swallowing this made two very different situations identical from the
     * outside: a venue that genuinely has no builder-deployed books, and a
     * request that was refused. Both read "0 books, no error", and only one
     * of them is something to fix.
     */
    let dexes: string[] = [];
    let dexError: string | null = null;
    try {
      const answer = await info({ type: "perpDexs" }, 10_000);
      dexes = parsePerpDexs(answer).slice(0, MAX_DEXES);
      if (dexes.length === 0) {
        // Answered, but with nothing this could use. Say which, because a
        // list of one null is the venue saying "only my own book" while an
        // object is the shape having moved under us.
        dexError = Array.isArray(answer)
          ? answer.length <= 1
            ? null // just the venue's own universe — nothing wrong
            : `${host()} listed ${answer.length} perp dexes, none of them usable`
          : `${host()} answered /info (perpDexs) with ${typeof answer}, not a list`;
      }
    } catch (err: any) {
      dexError = String(err?.message ?? err);
    }

    let extra = 0;
    const refused: string[] = [];
    // A book that answers and yields nothing is its own failure, and the one
    // that actually happened: ten books, no perps, nothing thrown, nothing
    // said. Counted separately from a refusal because they are different
    // problems — one is the venue, one is us reading it wrong.
    const empty: string[] = [];
    for (const dex of dexes) {
      try {
        const listed = parseHyperliquidMeta(await info({ type: "meta", dex }, 10_000), dex);
        if (listed.length === 0) empty.push(dex);
        perps.push(...listed);
        extra += listed.length;
      } catch {
        // One book refusing says nothing about the others.
        refused.push(dex);
      }
    }
    if (refused.length && !dexError) {
      dexError = `${refused.length} of ${dexes.length} builder books did not answer (${refused.slice(0, 3).join(", ")})`;
    }

    /*
     * And the same question asked a completely different way.
     *
     * Every market the venue quotes shows up in allMids, and one in a builder
     * book is keyed with its book on the front. That is an independent census
     * of what exists: one request rather than ten, it cannot half-fail, and a
     * market that is being quoted is real whatever a catalogue says.
     *
     * It runs every time rather than only as a rescue, because the two
     * disagree in both directions — a book can list an asset the feed does
     * not quote, and the feed has repeatedly known about assets the per-book
     * listings did not hand over. Anything already found keeps its listing,
     * which is where the leverage comes from; the rest arrive with what the
     * feed knows, which is that they exist.
     */
    let fromMids = 0;
    const have = new Set(perps.map((p) => `${p.dex ?? ""}:${p.name.toUpperCase()}`));
    const take = (p: HyperliquidPerp) => {
      const key = `${p.dex ?? ""}:${p.name.toUpperCase()}`;
      if (have.has(key)) return;
      have.add(key);
      perps.push(p);
      extra++;
      fromMids++;
    };
    // Each book's own feed, named. This is the request that was missing: the
    // unnamed one answers for the coin universe alone.
    for (const dex of dexes) {
      try {
        for (const p of perpsFromMids(await fetchAllMids(dex), dex)) take(p);
      } catch {
        // One book's feed refusing says nothing about the others.
      }
    }
    // And the unnamed one, in case a venue ever does qualify keys in it.
    try {
      for (const p of perpsFromMids(await fetchAllMids())) take(p);
    } catch {
      // The listings, or nothing. Whatever they found still stands.
    }

    if (empty.length === dexes.length && dexes.length > 0 && extra === 0 && !dexError) {
      dexError = `all ${dexes.length} builder books answered with no perps, and none are quoted either (${empty.slice(0, 3).join(", ")})`;
    }
    status.fromMids = fromMids;
    unanswered = dexes.length === 0 && dexError ? "all" : refused;
    status.dexError = dexError;

    status.lastOkAt = new Date().toISOString();
    status.lastError = null;
    status.perps = perps.length;
    status.dexes = dexes.length;
    status.builderPerps = extra;
    return perps;
  } catch (err: any) {
    status.lastError = String(err?.message ?? err);
    throw err;
  }
}

/**
 * The same list with the delisted flag intact, for resolving a ticker.
 *
 * Names alone lose the one fact that decides an ambiguous ticker: whether a
 * book's version of it still trades. See hlAssetFor — a dead listing must not
 * make a live market unresolvable.
 */
export async function hyperliquidAssets(): Promise<
  { name: string; dex: string | null; delisted: boolean }[]
> {
  return (await ensureHyperliquid()).map((p) => ({
    name: p.name,
    dex: p.dex ?? null,
    delisted: p.delisted,
  }));
}

/**
 * When the stored catalogue was written.
 *
 * Distinct from `status.lastOkAt`, which is this process's memory of its own
 * fetches and reads null on every restart. What a reader wants to know is how
 * old the list they are searching actually is, and that is a property of the
 * rows rather than of the server that happens to be serving them.
 */
export async function hyperliquidFetchedAt(): Promise<string | null> {
  return universe.lastFetchedAt();
}

/* ------------------------------ a wallet ------------------------------ */

/** The most recent fills of a wallet — the venue keeps the last two thousand. */
export async function fetchUserFills(address: string, opts: AskOpts = {}): Promise<HlFill[]> {
  return parseUserFills(await info({ type: "userFills", user: address }, 20_000, opts.lane ?? "now", opts.meter));
}

/** Who is asking: the lane in the weight budget, and the name the [meter] line counts the bytes under. */
export interface AskOpts {
  lane?: Lane;
  /** "trial" counts as "trial:userFills" rather than "hl:userFills". */
  meter?: string;
}

/** The most the venue answers `userFillsByTime` with at once; a full page means there may be more. */
const FILLS_PAGE = 2000;

/**
 * The wallet's fills from a moment on: what the live tracker reads every pass.
 *
 * The venue answers with at most two thousand fills, the earliest first, so a
 * busy week used to come back without its most recent fills — exactly the
 * ones the tracker reads. A full page is followed by the next, from the last
 * fill's time on (fills sharing that millisecond are told apart by trade id),
 * up to the ten thousand the venue keeps.
 */
export async function fetchUserFillsSince(address: string, startTime: number): Promise<HlFill[]> {
  const out: HlFill[] = [];
  const seen = new Set<number>();
  let from = Math.max(0, Math.floor(startTime));
  for (let page = 0; page < 5; page++) {
    const raw = await info({ type: "userFillsByTime", user: address, startTime: from }, 20_000);
    const rows = parseUserFills(raw);
    for (const f of rows) {
      if (seen.has(f.tid)) continue;
      seen.add(f.tid);
      out.push(f);
    }
    if (!Array.isArray(raw) || raw.length < FILLS_PAGE || rows.length === 0) break;
    const last = Math.max(...rows.map((f) => f.time));
    if (last <= from) break;
    from = last;
  }
  return out.sort((a, b) => a.time - b.time || a.tid - b.tid);
}

/*
 * The tracker's window of fills, kept between passes.
 *
 * Every pass read the wallet's last seven days of fills, every twenty
 * seconds: for a wallet that trades a few times a day, tens of kilobytes of
 * the same fills, three times a minute, and the request the venue most often
 * refused with a 429. Fills do not change once made, so the window is kept,
 * and a pass asks only from a few minutes before the last one asked (a fill
 * that reached the venue's record late is still caught), merging by trade
 * id. The whole window is read again every few hours, and on a restart.
 * Only while the socket runs (production): without it, every pass reads
 * the whole window, as it always did.
 */
const FILL_OVERLAP_MS = 5 * 60_000;
const FILL_FULL_EVERY_MS = 6 * 60 * 60_000;
const FILL_WALLETS_MAX = 20;
const fillWindows = new Map<string, { from: number; fills: HlFill[]; askedAt: number; fullAt: number }>();
registerCache("fills", () => Array.from(fillWindows.values()).reduce((a, w) => a + w.fills.length, 0));

/** The wallet's fills from `startTime` on, the earliest first: read whole the first time, topped up after. */
export async function fetchFillsWindow(address: string, startTime: number, now = Date.now()): Promise<HlFill[]> {
  const key = address.toLowerCase();
  const had = fillWindows.get(key);
  const from = Math.max(0, Math.floor(startTime));
  let fills: HlFill[];
  let fullAt = now;
  // Kept only where the process runs live (its socket started): a test scripting a venue's past is read whole each time.
  if (!hlSocket()) return fetchUserFillsSince(address, from);
  if (had && had.from <= from && now - had.fullAt < FILL_FULL_EVERY_MS) {
    const fresh = await fetchUserFillsSince(address, Math.max(from, had.askedAt - FILL_OVERLAP_MS));
    const byTid = new Map<number, HlFill>();
    for (const f of had.fills) if (f.time >= from) byTid.set(f.tid, f);
    for (const f of fresh) byTid.set(f.tid, f);
    fills = Array.from(byTid.values()).sort((a, b) => a.time - b.time || a.tid - b.tid);
    fullAt = had.fullAt;
  } else {
    fills = await fetchUserFillsSince(address, from);
  }
  fillWindows.delete(key);
  fillWindows.set(key, { from, fills, askedAt: now, fullAt });
  while (fillWindows.size > FILL_WALLETS_MAX) {
    const oldest = fillWindows.keys().next().value;
    if (oldest == null) break;
    fillWindows.delete(oldest);
  }
  return fills.slice();
}

/** For tests: every kept window and pushed book, forgotten. */
export function forgetHlLive(): void {
  fillWindows.clear();
  for (const w of Array.from(wantedMids.values())) w.release();
  wantedMids.clear();
  pushedMids.clear();
}

/**
 * A builder book's coin in its qualified form. The venue names them "xyz:XYZ100"
 * in fills; a per-book answer is qualified the same way, but should one ever
 * come back bare, it is qualified here so it matches the fills it belongs to.
 */
function onBook(coin: string, dex?: string | null): string {
  return dex && !coin.includes(":") ? `${dex}:${coin}` : coin;
}

/**
 * The wallet's open positions now. Without `dex` the venue answers for its own
 * book only; a builder book (HIP-3) is asked for by name.
 */
export async function fetchClearinghouseState(address: string, dex?: string | null): Promise<HlPosition[]> {
  const rows = parseClearinghouseState(await info(dex ? { type: "clearinghouseState", user: address, dex } : { type: "clearinghouseState", user: address }));
  return dex ? rows.map((p) => ({ ...p, coin: onBook(p.coin, dex) })) : rows;
}

/** The last answer for each wallet and book, by when it came. */
const lastOrders = new Map<string, { at: number; rows: HlOpenOrder[] }>();
/** Counts what was sent to the exchange: an answer asked for before one was sent says nothing about after it. */
let changes = 0;
let changedAt = 0;
/** What the venue says of its orders can be this far behind what it has just accepted: an answer from within it is not kept. */
const SETTLES_MS = 2_000;
/** Something is about to be sent to the exchange, or was just answered: what was read of the orders until now no longer counts. */
export function ordersChanged(): void {
  changes++;
  changedAt = Date.now();
  lastOrders.clear();
}

/** The wallet's resting orders now, trigger prices included. A builder book is asked for by name, as above. */
export async function fetchFrontendOpenOrders(address: string, dex?: string | null): Promise<HlOpenOrder[]> {
  const asked = changes;
  const settled = Date.now() - changedAt >= SETTLES_MS;
  const read = parseFrontendOpenOrders(await info(dex ? { type: "frontendOpenOrders", user: address, dex } : { type: "frontendOpenOrders", user: address }));
  const rows = dex ? read.map((o) => ({ ...o, coin: onBook(o.coin, dex) })) : read;
  if (settled && asked === changes) lastOrders.set(`${address.toLowerCase()} ${dex ?? ""}`, { at: Date.now(), rows });
  return rows;
}

/**
 * The same for what a page shows and asks for again and again: the tracker reads these orders every twenty seconds
 * anyway, and each read is a fiftieth of the venue's minute. Never one from before something was sent from here.
 */
export async function shownOpenOrders(address: string, dex?: string | null, maxAgeMs = 20_000): Promise<HlOpenOrder[]> {
  const had = lastOrders.get(`${address.toLowerCase()} ${dex ?? ""}`);
  return had && Date.now() - had.at < maxAgeMs ? had.rows : fetchFrontendOpenOrders(address, dex);
}

/**
 * The wallet's order history, trigger orders included — for the venue's own
 * book when `dex` is not given, or for one builder-deployed book by name.
 */
export async function fetchHistoricalOrders(address: string, dex?: string, opts: AskOpts = {}): Promise<HlOrder[]> {
  return parseHistoricalOrders(
    await info(dex ? { type: "historicalOrders", user: address, dex } : { type: "historicalOrders", user: address }, 20_000, opts.lane ?? "now", opts.meter),
  );
}

/* ------------------------------- prices ------------------------------- */

const SNAPSHOT_CAP = 5000;

/**
 * Candles for a window, following the venue's paging to the end of it.
 *
 * One snapshot caps at five thousand bars, and a swing left parked for a
 * month is more one-minute bars than that. Stopping at the cap would scan
 * the first stretch of the window and report "pending" for a trade whose
 * target was hit later — the same trap the Binance reader guards against.
 */
export async function readHlCandles(
  coin: string,
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars = SNAPSHOT_CAP,
  lane: Lane | Turn = "now",
): Promise<CandleRead> {
  const out: Candle[] = [];
  let cursor = startMs;
  while (cursor < endMs && out.length < maxBars) {
    const page = parseCandleSnapshot(
      await info({
        type: "candleSnapshot",
        req: { coin, interval, startTime: Math.floor(cursor), endTime: Math.floor(endMs) },
      }, 12_000, lane),
    );
    if (page.length === 0) break;
    for (const k of page) if (k.t > cursor - 1 && k.t <= endMs) out.push(k);
    const last = page[page.length - 1].t;
    if (!Number.isFinite(last) || last < cursor) break;
    cursor = last + 1;
    if (page.length < SNAPSHOT_CAP) break;
  }
  const truncated = out.length >= maxBars;
  return {
    candles: out.slice(0, maxBars),
    coveredTo: truncated ? out[out.length - 1].t : endMs,
    source: "api",
  };
}

/** Funding settlements for a coin across a window, hourly, paged. */
export async function fetchHlFunding(
  coin: string,
  startMs: number,
  endMs: number,
): Promise<{ time: number; rate: number }[]> {
  const out: { time: number; rate: number }[] = [];
  let cursor = startMs;
  for (let page = 0; page < 20 && cursor < endMs; page++) {
    const batch = parseFundingHistory(
      await info({ type: "fundingHistory", coin, startTime: Math.floor(cursor), endTime: Math.floor(endMs) }),
    );
    if (batch.length === 0) break;
    out.push(...batch.filter((e) => e.time >= cursor && e.time <= endMs));
    const last = batch[batch.length - 1].time;
    if (last < cursor) break;
    cursor = last + 1;
    if (batch.length < 500) break;
  }
  return out;
}

/**
 * Every mid in a book, now. One request for every open trade at once.
 *
 * `dex` is the whole story for builder-deployed books. Every info endpoint
 * here is scoped to ONE perp DEX, and asking without naming one answers for
 * the venue's own universe — the coin perps — and nothing else. So the
 * fallback that was meant to find equity and commodity markets in the price
 * feed was reading a feed those markets are not in, found no qualified keys,
 * and added nothing. Twice.
 *
 * Shared. The tracker, the alert checker, the rule watch and every tab's
 * marks used to ask for this on their own clocks, each a fresh copy of every
 * mid on the venue. With the process's socket running (server/hl-socket.ts)
 * a book that is asked for is subscribed, the venue pushes it, and every
 * caller takes the latest push from memory; a book nobody has asked for in
 * ten minutes is let go. While the socket is down, or before the first push,
 * callers ask over HTTP, and callers asking at the same moment share one
 * request.
 */
export async function fetchAllMids(dex?: string): Promise<Record<string, number>> {
  const d = dex ?? "";
  const now = Date.now();
  sweepMids(now);
  const sock = hlSocket();
  if (sock) {
    const w = wantedMids.get(d);
    if (w) w.asked = now;
    else {
      const release = sock.want(midsSub(d), (data) => {
        const mids = parseAllMids(data?.mids);
        if (Object.keys(mids).length) pushedMids.set(d, { at: Date.now(), mids });
      });
      wantedMids.set(d, { asked: now, release });
    }
    const p = pushedMids.get(d);
    if (p && now - p.at < PUSH_FRESH_MS && sock.isLive(midsSub(d))) return { ...p.mids };
  }
  return fetchAllMidsNow(dex);
}

/** Straight from the venue, for a decision that cannot take a push a few seconds old (an order's price). Joined while in flight. */
export async function fetchAllMidsNow(dex?: string): Promise<Record<string, number>> {
  const d = dex ?? "";
  const flying = midsInFlight.get(d);
  if (flying) return { ...(await flying) };
  const run = (async () => parseAllMids(await info(dex ? { type: "allMids", dex } : { type: "allMids" }, 8_000)))();
  midsInFlight.set(d, run);
  try {
    return { ...(await run) };
  } finally {
    midsInFlight.delete(d);
  }
}

const midsSub = (dex: string): HlSub => (dex ? { type: "allMids", dex } : { type: "allMids" });
/** The venue pushes a book's mids every few seconds; older than this, the push is not trusted. */
const PUSH_FRESH_MS = 60_000;
/** A book nobody has asked for in this long is unsubscribed. */
const MIDS_IDLE_MS = 10 * 60_000;
const pushedMids = new Map<string, { at: number; mids: Record<string, number> }>();
const wantedMids = new Map<string, { asked: number; release: () => void }>();
const midsInFlight = new Map<string, Promise<Record<string, number>>>();
function sweepMids(now: number): void {
  for (const [d, w] of Array.from(wantedMids.entries())) {
    if (now - w.asked < MIDS_IDLE_MS) continue;
    w.release();
    wantedMids.delete(d);
    pushedMids.delete(d);
  }
}
registerCache("midsBooks", () => wantedMids.size);

/**
 * What the venue literally answers, for a human to read.
 *
 * Three rounds of this feature were spent guessing at request shapes that
 * could not be tried from where the code was being written, each guess
 * looking identical to the last from the outside: a zero. This asks each
 * question and hands back the raw beginning of each answer, so the next
 * wrong guess costs one look instead of a deploy.
 *
 * Truncated hard — a universe is hundreds of entries and nobody needs them
 * all to see whether the shape is right.
 */
export async function probeHyperliquid(): Promise<Record<string, unknown>> {
  const head = (v: unknown, n = 8): unknown => {
    if (Array.isArray(v)) return v.slice(0, n);
    if (v && typeof v === "object") {
      const keys = Object.keys(v as object);
      const out: Record<string, unknown> = {};
      for (const k of keys.slice(0, n)) out[k] = (v as any)[k];
      return { __keys: keys.length, ...out };
    }
    return v;
  };
  const ask = async (label: string, body: Record<string, unknown>) => {
    try {
      return { [label]: head(await info(body, 10_000)) };
    } catch (err: any) {
      return { [label]: `ERROR ${String(err?.message ?? err)}` };
    }
  };

  const out: Record<string, unknown> = { host: host() };
  Object.assign(out, await ask("perpDexs", { type: "perpDexs" }));
  Object.assign(out, await ask("allMids (no dex)", { type: "allMids" }));

  // And the same two questions aimed at the first book the venue named.
  let first: string | null = null;
  try {
    first = parsePerpDexs(await info({ type: "perpDexs" }, 10_000))[0] ?? null;
  } catch {
    /* already reported above */
  }
  out.firstBook = first;
  if (first) {
    Object.assign(out, await ask(`meta dex=${first}`, { type: "meta", dex: first }));
    Object.assign(out, await ask(`allMids dex=${first}`, { type: "allMids", dex: first }));
  }
  return out;
}

/** The cached universe, refreshed when missing or a day old. Never throws. */
/** The universe as last read, held for a minute between reads of the table. */
let universeMemo: { at: number; rows: HyperliquidPerp[] } | null = null;
let universeGeneration = 0;

/** An hour in memory: the list changes once a day, and a refresh clears the memo. */
const UNIVERSE_MEMO_MS = 60 * 60_000;

export async function ensureHyperliquid(force = false): Promise<HyperliquidPerp[]> {
  if (!force && universeMemo && Date.now() - universeMemo.at < UNIVERSE_MEMO_MS) return universeMemo.rows;
  const generation = universeGeneration;
  const last = await universe.lastFetchedAt();
  // One read of the list for everything below.
  let rows = await universe.list();
  const stale = force || !last || Date.now() - new Date(last).getTime() > TTL_MS;
  const triedRecently =
    status.lastTriedAt != null && Date.now() - new Date(status.lastTriedAt).getTime() < RETRY_MS;
  if (stale && (force || !triedRecently)) {
    const refresh = (async () => {
      try {
        const perps = await fetchHyperliquidPerps();
        if (perps.length) await universe.replace(withUnanswered(perps, rows, unanswered));
        universeMemo = null;
        universeGeneration += 1;
      } catch {
        // The cache, or nothing. The status endpoint carries the reason.
      }
    })();
    // A list that exists is served now and refreshed behind the answer; see ensureCatalogue.
    const have = last != null && rows.length > 0;
    if (force || !have) {
      await refresh;
      rows = await universe.list();
    }
  }
  if (generation === universeGeneration) universeMemo = { at: Date.now(), rows };
  return rows;
}
