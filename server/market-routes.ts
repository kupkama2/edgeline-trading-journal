/** Prices and venues: candles and marks for the charts, outcome checks, the symbol lists and the venue syncs. */
import type { Express } from "express";
import { loggableError } from "./errors";
import { meterReport } from "./meter";
import { adminOnly } from "./admin";
import { forgetBars } from "./bar-store";
import { store } from "./request-store";
import { CHECK_FIELDS, checkOutcomes, ensureCatalogue } from "./outcomes";
import {
  feedStatus,
  fetchCandles,
  fetchPerpPrices,
  fetchSpotPrices,
  forgetRefusals,
  BAR_MS,
} from "./binance";
import {
  ensureHyperliquid,
  fetchAllMids,
  hyperliquidFetchedAt,
  hyperliquidAssets,
  hyperliquidStatus,
  probeHyperliquid,
} from "./hyperliquid";
import { forgetCandles, pairForTradeAt, readCandlesAt } from "./candles";
import { chartWindow } from "./chart-window";
import { Turn } from "./read-turn";
import { syncHyperliquid } from "./hl-sync";
import { oneAtATime } from "./venue-sync";
import { syncBinance } from "./binance-account";
import { trackUser } from "./tracker";
import { hlAsset, splitHlAsset, venueOfAccount } from "@shared/hyperliquid";
import {
  binanceSymbolForTrade,
  type Candle,
  type PairRef,
} from "@shared/binance";

/**
 * How far back a rescue mark may reach, and how many trades may ask for one.
 *
 * When a venue will not quote a host at all, the last close the journal can
 * read is better than a dash — but only while it is recent enough to mean
 * something, and only as a rescue. Five days is the outer edge of useful for
 * a perpetual; past that the number says less than the silence would. The
 * count is a cap on round trips, not a policy: a book that answers prices
 * never gets here, so anything more than a handful is a venue that is down,
 * and hammering it eight more times will not change that.
 */
const STALE_MARK_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;
const MAX_STALE_MARKS = 8;
/** Open trades whose high and low since entry are read per call (cached per bar). */
const MAX_EXCURSION_READS = 12;
/**
 * Each trade's high and low since entry, held for a few minutes — a failed read too — because the journal asks for
 * marks every minute and a window of candles per trade is far dearer than one quote for everything.
 */
const EXCURSION_TTL_MS = 5 * 60 * 1000;
type Excursion = { at: number; hi: number | null; lo: number | null };
const excursionHeld = new Map<string, Excursion>();
const excursionReads = new Map<string, Promise<void>>();
/** How long the prices wait for those highs and lows. A read still queued at the venue goes on, and is there for the next ask. */
const EXCURSION_WAIT_MS = 500;

/** The high and low since `from`, read again behind the charts on screen and the orders. One read at a time per trade. */
function readExcursion(key: string, pair: PairRef, from: number, at: number): Promise<void> {
  const flying = excursionReads.get(key);
  if (flying) return flying;
  const run: Promise<void> = (async () => {
    const age = at - from;
    const interval = age <= 2 * 86_400_000 ? "15m" : age <= 30 * 86_400_000 ? "1h" : "4h";
    const old = excursionHeld.get(key);
    let held: Excursion = { at, hi: old?.hi ?? null, lo: old?.lo ?? null };
    try {
      const read = await readCandlesAt(pair, interval, from, at, 1500, true, false, new Turn("beside"));
      const bars = read.candles.filter((c) => c.t + BAR_MS[interval] > from);
      if (bars.length) held = { at, hi: Math.max(...bars.map((c) => c.h)), lo: Math.min(...bars.map((c) => c.l)) };
    } catch {
      // No history to read: the bar shows where price is, not where it went.
    }
    return held;
  })().then((held) => {
    // Everything was asked for again meanwhile: this read is of before that.
    if (excursionReads.get(key) !== run) return;
    if (excursionHeld.size > 500) excursionHeld.clear();
    excursionHeld.set(key, held);
    excursionReads.delete(key);
  });
  excursionReads.set(key, run);
  return run;
}

function forgetExcursions(): void {
  excursionHeld.clear();
  excursionReads.clear();
}

/**
 * The last close each stranded pair could be read at, held for a few minutes.
 *
 * Without this the rescue is far more expensive than the thing it rescues. A
 * live quote is one call for every symbol at once; a rescue is a window of
 * candles PER pair, and on the host that needs it those candles come from the
 * archive — zip files, fetched and unzipped, several per pair. The journal
 * asks for marks every minute while it is open, so eight stranded positions
 * would mean a few dozen archive files a minute, for ever, against a venue
 * that has already refused to talk.
 *
 * What is cached is the bar, not the verdict on it: whether that bar is still
 * forming is worked out fresh each time, so a cached read never claims to be
 * live for longer than it is. A miss is remembered too — a pair with no live
 * quote AND no readable history will still have neither in four minutes, and
 * retrying it every minute is the same waste with nothing to show.
 *
 * Module-level and shared across accounts on purpose, and safe to be: the key
 * is a public market and the value is its public price. Nothing here came
 * from anybody's journal, so there is nothing here to leak between them.
 */
const STALE_MARK_TTL_MS = 4 * 60 * 1000;
/** Every distinct market anybody has open at once, with room to spare. */
const STALE_MARK_KEYS = 256;
const lastReadable = new Map<string, { at: number; bar: { t: number; c: number } | null }>();

/**
 * Re-inserted rather than overwritten, so a Map's insertion order is recency
 * order and the first key really is the stalest one to drop.
 */
function holdReadable(key: string, held: { at: number; bar: { t: number; c: number } | null }) {
  lastReadable.delete(key);
  if (lastReadable.size >= STALE_MARK_KEYS) {
    lastReadable.delete(lastReadable.keys().next().value as string);
  }
  lastReadable.set(key, held);
}

export function registerMarketRoutes(app: Express): void {
  /*
   * The one question a hand-closed trade cannot answer for itself, answered
   * by the market. Crypto only, and only where the pair is unambiguous — see
   * server/outcomes.ts for why every uncertainty ends as "leave it parked".
   */
  /*
   * One trade, asked for by name.
   *
   * The sweep is throttled to hourly per trade and capped per run, both of
   * which are right for something nobody is watching. Neither is right when
   * the trader has the trade open and can see the gap: the archive publishes
   * a day at a time, so "closed yesterday, no path yet" becomes "closed
   * yesterday, the file is up now" without anything on screen changing.
   */
  app.post("/api/trades/:id/check", async (req, res) => {
    const id = Number(req.params.id);
    const trade = await store(req).getTrade(id);
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    res.json(
      await checkOutcomes((req as any).userId, id, {
        remeasure: req.body?.remeasure === true,
        preview: req.body?.preview === true,
      }),
    );
  });

  /*
   * A preview, applied as shown. Only the fields the market check itself
   * writes are taken, and they go straight to storage — not through the
   * trade route, whose rules about a trade's own fields have nothing to say
   * here and are not what the person agreed to.
   */
  app.post("/api/trades/:id/check/apply", async (req, res) => {
    const id = Number(req.params.id);
    const trade = await store(req).getTrade(id);
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    const body = req.body?.patch && typeof req.body.patch === "object" ? req.body.patch : {};
    const patch: Record<string, unknown> = {};
    for (const f of CHECK_FIELDS) {
      if (!(f in body)) continue;
      const v = body[f];
      const ok = v === null || typeof v === "number" ? Number.isFinite(v ?? 0) : typeof v === "string" && v.length < 64;
      if (!ok) return res.status(400).json({ message: `Bad value for ${f}` });
      patch[f] = v;
    }
    if (!Object.keys(patch).length) return res.json(trade);
    res.json(await store(req).updateTrade(id, patch as any));
  });

  app.post("/api/outcomes/check", async (req, res) => {
    // Same guard store() applies. Passing an absent id into storageFor would
    // scope the query to nobody, which is one typo away from scoping it to
    // everybody — and this endpoint WRITES.
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    try {
      res.json(await checkOutcomes(userId));
    } catch (err: any) {
      // A price feed being unreachable is not a broken journal. Report it as
      // a result, so the client can mention it once and carry on.
      res.json({ checked: 0, resolved: [], pending: 0, unmatched: 0, error: String(err?.message ?? err) });
    }
  });

  /** The pair list, for the symbol picker. Cached in the database. */
  app.get("/api/binance/symbols", async (_req, res) => {
    try {
      // Futures first: the picker keeps the first row it sees per coin, and
      // the perp is the book these trades actually happen in.
      // Sorted, because the table has no order of its own: a row rewritten by
      // the census moves in storage, and the list reshuffled with it.
      const cat = (await ensureCatalogue())
        .filter((s) => s.status === "TRADING")
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
      res.json([
        ...cat.filter((s) => s.market === "futures"),
        ...cat.filter((s) => s.market !== "futures"),
      ]);
    } catch {
      res.json([]);
    }
  });

  /**
   * Pull a wallet's fills into the journal.
   *
   * Every account that names a wallet, or just the one asked for. What
   * comes back is a count per account of what was written, updated, left
   * alone, or could not be reconstructed — the last of which is said out
   * loud rather than guessed at.
   */
  /** The same, for an account that holds a Binance key. */
  app.post("/api/binance/sync", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    const only = typeof req.body?.account === "string" ? req.body.account : undefined;
    try {
      // Under the tracker's lock too: both write trades by external id, and two writers would write one position twice.
      res.json(await oneAtATime(`terminal:${userId}`, () => oneAtATime(`sync:${userId}`, () => syncBinance(userId, only))));
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  app.post("/api/hyperliquid/sync", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    const only = typeof req.body?.account === "string" ? req.body.account : undefined;
    try {
      res.json(await oneAtATime(`terminal:${userId}`, () => oneAtATime(`sync:${userId}`, () => syncHyperliquid(userId, only))));
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  /*
   * One tracking pass now, for every account the person asked the journal
   * to watch: positions the journal does not have become trades, tracked
   * trades are read back (server/tracker.ts). The server does the same on
   * its own every few seconds; this is for "did it see it?".
   */
  app.post("/api/tracking/run", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    try {
      res.json({ accounts: await trackUser(userId) });
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  /**
   * Where every open crypto trade's market is right now.
   *
   * One price per trade, from the venue the trade's account names:
   * Hyperliquid's mids come in a single call; Binance's come from the spot
   * mirror, which answers from anywhere — and is labelled spot, because
   * for a perp it is within basis of the truth rather than the truth.
   * The standing against the plan is worked out on the client from this.
   */
  app.get("/api/marks", async (req, res) => {
    // Waiting orders too: how far price is from each entry is read off the same marks.
    const open = (await store(req).listOnOrWaiting()).filter((t) => !t.contract?.trim());
    if (open.length === 0) return res.json({});
    const cat = await ensureCatalogue().catch(() => []);
    const hlNames = open.some((t) => venueOfAccount(t.account) === "hyperliquid")
      ? await hyperliquidAssets().catch(() => [])
      : [];
    const at = Date.now();
    const out: Record<
      number,
      {
        price: number;
        at: number;
        venue: "binance" | "hyperliquid";
        book: "perp" | "spot";
        stale?: boolean;
        perp?: string;
        hi?: number;
        lo?: number;
      }
    > = {};

    const wanted = open.map((t) => ({ t, pair: pairForTradeAt(t, cat, hlNames) }));
    if (wanted.some((w) => w.pair?.venue === "hyperliquid")) {
      /*
       * A price feed per book, because the feed is scoped to one.
       *
       * This asked allMids without naming a book and then looked up
       * "xyz:GOLD" in the answer — a key the unnamed feed does not carry,
       * because it quotes the coin universe and nothing else. So a trade on a
       * builder book got no mark: no live P&L, no live R, two dashes beside a
       * chart drawn from the very prices that would have filled them in.
       *
       * The books actually needed, and only those: an open trade on one book
       * does not make the other nine worth a round trip.
       */
      const books = new Set<string>();
      for (const { pair } of wanted) {
        if (pair?.venue !== "hyperliquid") continue;
        const { dex } = splitHlAsset(pair.symbol);
        if (dex) books.add(dex);
      }
      const feeds = new Map<string, Record<string, number>>();
      feeds.set("", await fetchAllMids().catch(() => ({}) as Record<string, number>));
      for (const dex of Array.from(books)) {
        feeds.set(dex, await fetchAllMids(dex).catch(() => ({}) as Record<string, number>));
      }

      for (const { t, pair } of wanted) {
        if (pair?.venue !== "hyperliquid") continue;
        const { dex, coin } = splitHlAsset(pair.symbol);
        const feed = feeds.get(dex ?? "") ?? {};
        // A scoped feed may key its markets bare or qualified; try both, and
        // fall back to the unnamed feed for the venue's own coins.
        const p =
          feed[coin] ?? feed[pair.symbol] ?? (dex ? undefined : feeds.get("")?.[pair.symbol]);
        if (p) out[t.id] = { price: p, at, venue: "hyperliquid", book: "perp" };
      }
    }
    /*
     * The book the order was actually resting in, first.
     *
     * Every Binance trade used to be marked from SPOT, whatever it was. For
     * most coins that is close enough to be misleading and for some it is
     * nothing at all: a coin Binance lists as a perpetual and not as a spot
     * pair had no mark, so an open position showed no live P&L while its own
     * book was quoting it happily. Spot is still the fallback — within basis,
     * and labelled, which is better than a dash — but it is no longer the
     * only thing asked.
     */
    const perpOf = new Map<number, string>();
    const spotOf = new Map<number, string>();
    for (const { t, pair } of wanted) {
      if (!pair || pair.venue === "hyperliquid") continue;
      if (pair.market === "futures") perpOf.set(t.id, pair.symbol);
      const spot = binanceSymbolForTrade(t, cat.filter((s) => s.market === "spot"));
      if (spot) spotOf.set(t.id, spot.symbol);
    }
    if (perpOf.size > 0) {
      const prices = await fetchPerpPrices(Array.from(new Set(perpOf.values()))).catch(
        () => ({}) as Record<string, number>,
      );
      for (const [id, sym] of Array.from(perpOf.entries())) {
        const p = prices[sym];
        if (p) out[id] = { price: p, at, venue: "binance", book: "perp" };
      }
    }
    if (spotOf.size > 0) {
      const prices = await fetchSpotPrices(Array.from(new Set(spotOf.values()))).catch(
        () => ({}) as Record<string, number>,
      );
      for (const [id, sym] of Array.from(spotOf.entries())) {
        // Only where the perp could not answer: a mark from the wrong book is
        // a last resort, not a preference.
        if (out[id]) continue;
        const p = prices[sym];
        if (p) out[id] = { price: p, at, venue: "binance", book: "spot" };
      }
    }
    /*
     * And for anything still unpriced: the last close the journal can read.
     *
     * Binance's perpetual API refuses some hosts outright and, unlike spot,
     * has no open mirror — so a perp trade on such a host has no live quote
     * at all while its candle ARCHIVE answers happily, which is why the chart
     * draws and the P&L does not. Reading the last bar from the same source
     * the chart uses turns two dashes into a number with a date on it.
     *
     * Bounded: only trades still without a mark, and only a few. They come in
     * the order the journal lists them — newest entry first — so what falls
     * off the end is the oldest position, not an arbitrary one. It is a
     * rescue, not a second pricing strategy.
     */
    const stranded = wanted.filter((w) => w.pair && !out[w.t.id]).slice(0, MAX_STALE_MARKS);
    for (const { t, pair } of stranded) {
      const key = `${pair!.venue}:${pair!.market}:${pair!.symbol}`;
      let held = lastReadable.get(key);
      if (!held || at - held.at >= STALE_MARK_TTL_MS) {
        try {
          const read = await readCandlesAt(
            pair!,
            "1h",
            at - STALE_MARK_WINDOW_MS,
            at,
            200,
            true,
          );
          const last = read.candles[read.candles.length - 1];
          held = { at, bar: last && last.c > 0 ? { t: last.t, c: last.c } : null };
        } catch {
          // No live price and no readable history. The dash is honest here.
          held = { at, bar: null };
        }
        holdReadable(key, held);
      }
      if (!held.bar) continue;
      /*
       * A bar that has not closed yet is not history: its close IS the last
       * trade, which is what the ticker would have said. So the mark only
       * carries the stale flag once the bar it came from is over — and then
       * it is timed to that bar's close rather than to now, because that is
       * the last moment anybody can say the price was true.
       */
      const over = held.bar.t + BAR_MS["1h"];
      const forming = over > at;
      out[t.id] = {
        price: held.bar.c,
        at: forming ? at : over,
        venue: pair!.venue === "hyperliquid" ? "hyperliquid" : "binance",
        book: pair!.market === "futures" ? "perp" : "spot",
        stale: !forming,
      };
    }

    /*
     * A perp this server could not price live names its book, so the browser
     * can ask for it. fapi refuses some hosts (a 451 to a US address) and not
     * others, and the trader's own connection is very often one it answers.
     */
    for (const [id, sym] of Array.from(perpOf.entries())) {
      const m = out[id];
      if (m && (m.book !== "perp" || m.stale)) m.perp = sym;
    }

    /*
     * How far each open trade has gone either way since its entry (and each waiting order since it was placed):
     * the high and low of the venue's candles to now, with the live price in. Bars as fine as the age allows;
     * the reads are cached. The prices do not wait for a slow one: what was read last, or nothing, goes with them.
     */
    const excursions = wanted
      // A trade priced from an old close is on a venue that would not quote it: not one to ask for history.
      // Waiting orders too, from when they were placed: how near price came to the entry, and how far it ran off.
      .filter((w) => w.pair && (w.t.status === "open" || w.t.status === "pending") && w.t.entryTime && out[w.t.id] && !out[w.t.id].stale)
      .slice(0, MAX_EXCURSION_READS)
      .map(({ t, pair }) => ({ id: t.id, pair: pair!, from: new Date(t.entryTime as unknown as string).getTime() }))
      .filter(({ from }) => Number.isFinite(from) && from < at)
      .map((w) => ({ ...w, key: `${w.id}:${w.from}:${w.pair.venue}:${w.pair.symbol}` }));
    const due = excursions.filter(({ key }) => at - (excursionHeld.get(key)?.at ?? 0) >= EXCURSION_TTL_MS);
    if (due.length) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((done) => (timer = setTimeout(done, EXCURSION_WAIT_MS)));
      await Promise.race([Promise.all(due.map((w) => readExcursion(w.key, w.pair, w.from, at))), late]);
      clearTimeout(timer);
    }
    for (const { id, key } of excursions) {
      const held = excursionHeld.get(key);
      const m = out[id];
      if (held?.hi != null) m.hi = Math.max(m.price, held.hi);
      if (held?.lo != null) m.lo = Math.min(m.price, held.lo);
    }

    res.json(out);
  });

  /**
   * Re-read both catalogues now, rather than when the day's cache expires.
   *
   * The lists refresh once a day, which is right for a venue that lists a coin
   * every few weeks and wrong for every moment somebody is looking at an empty
   * picker wondering why. It also means a deploy that teaches the journal to
   * fetch MORE — another venue, another book — is handed yesterday's rows and
   * cannot show what it learned until tomorrow.
   *
   * The owner's only: what it clears is held for every account at once, and
   * the reads that follow are spent from the one allowance the venues give
   * this server.
   */
  app.post("/api/markets/refresh", adminOnly, async (_req, res) => {
    // "Ask again" has to mean everything, or a refresh pressed because the
    // prices looked wrong hands back the same held prices.
    forgetRefusals();
    lastReadable.clear();
    forgetExcursions();
    // The live series too: a price read again from the venue, not cut from what is held (server/bar-store.ts).
    forgetBars();
    const [cat, hl] = await Promise.all([
      ensureCatalogue(true).catch(() => []),
      ensureHyperliquid(true).catch(() => []),
    ]);
    res.json({
      pairs: cat.length,
      hyperliquid: hl.length,
      ...hyperliquidStatus(),
    });
  });

  /**
   * What Hyperliquid actually says, verbatim and truncated.
   *
   * For when a count reads zero and the question is no longer "is it broken"
   * but "in which of five ways". Costs four requests and is only asked for by
   * hand, by the owner.
   */
  app.get("/api/hyperliquid/probe", adminOnly, async (_req, res) => {
    res.json(await probeHyperliquid());
  });

  /** What this process has fetched from the outside since it started, and the memory it holds (server/meter.ts). The owner's only. */
  app.get("/api/meter", (req, res) => {
    if (!req.account?.isOwner) return res.status(404).json({ message: "Not found" });
    res.json(meterReport());
  });

  /** Hyperliquid's perps, for the picker. Cached in the database. */
  app.get("/api/hyperliquid/symbols", async (_req, res) => {
    try {
      const perps = await ensureHyperliquid();
      // Qualified where a builder book lists it, so the picker offers
      // "vntls:NVDA" and stores something that can only mean one market.
      res.json(
        perps
          .filter((p) => !p.delisted)
          .map((p) => ({ name: hlAsset(p), maxLeverage: p.maxLeverage, dex: p.dex ?? null })),
      );
    } catch {
      res.json([]);
    }
  });

  /**
   * Candles around one trade, for its chart.
   *
   * Padded either side of the trade so the levels have context rather than
   * sitting at the very edge, and extended past the exit because what happened
   * next is half of what the chart is for.
   */
  app.get("/api/trades/:id/candles", async (req, res) => {
    const trade = await store(req).getTrade(Number(req.params.id));
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    let known: { pair: string; market: string; venue: string; interval: string; window: { from: number; to: number } } | null = null;
    try {
      const cat = await ensureCatalogue();
      /*
       * The same resolution the settling path uses, and for the same reason.
       *
       * This route used to call binanceSymbolForTrade directly, which answers
       * from the catalogue it is handed — so with fapi returning 451 from a US
       * host the catalogue came back spot-only and every perp trade drew its
       * SPOT chart. Nothing looked broken; the chart just quietly showed a
       * different instrument from the one that had been traded, and said
       * "spot" in the corner where nobody reads it.
       *
       * Worse, it disagreed with the numbers beside it: the settler had
       * already grown this fallback, so a trade could be settled against the
       * perp while the chart under it drew spot. One shared rule now, so the
       * two cannot drift apart again.
       */
      // The venue's coin list is only worth asking for when the account
      // points there: asking on every Binance chart would let an unreachable
      // Hyperliquid cost a Binance trade a timeout.
      const hlNames =
        venueOfAccount(trade.account) === "hyperliquid"
          ? await hyperliquidAssets().catch(() => [])
          : [];
      const pair = pairForTradeAt(trade, cat, hlNames);
      if (!pair) {
        /*
         * No pair is two very different situations and the chart has to be
         * able to tell them apart. A futures trade or an unlisted ticker is
         * nothing to report. An EMPTY catalogue means the venue never
         * answered, and rendering nothing there is how a broken price feed
         * stays invisible for a week.
         */
        return res.json({
          pair: null,
          candles: [],
          feed: cat.length === 0 ? feedStatus() : null,
        });
      }

      /*
       * Which book is in play, from the catalogue actually being used rather
       * than from the last fetch — a process that started with a warm cache
       * never fetched at all, and reporting "no perps" there would invent a
       * refusal that never happened.
       */
      const books = {
        futures: cat.filter((s) => s.market === "futures").length,
        spot: cat.filter((s) => s.market !== "futures").length,
        /*
         * Whether THIS chart came from the written-down perp list rather than
         * the venue's own catalogue. The pair says "futures" either way, and
         * the difference is worth surfacing: it means the live book refused
         * and these bars came out of the archive.
         */
        fallback:
          pair.venue !== "hyperliquid" &&
          pair.market === "futures" &&
          cat.every((s) => s.market !== "futures"),
      };

      // The timeframe and the window, the same way the warmer computes them (server/chart-window.ts).
      const askedBefore = Number(req.query.before);
      const { interval, paging, ...win } = chartWindow(trade, String(req.query.interval ?? ""), Number.isFinite(askedBefore) && askedBefore > 0 ? askedBefore : undefined);
      // What was asked for, and of which book: enough for the browser to ask the venue itself when this server cannot.
      known = { pair: pair.symbol, market: pair.market, venue: pair.venue ?? "binance", interval, window: { from: win.from, to: win.to } };

      /*
       * Ask for the perp; settle for spot rather than for nothing.
       *
       * Preferring the perp is the point — it is the instrument that was
       * actually traded, and the archive can serve it when the live book
       * refuses. But the archive has no file for today, and a chart that
       * answers a refusal with a blank rectangle is worse than one that draws
       * spot and says so: the two books sit within a fraction of a percent of
       * each other nearly all of the time, and a labelled approximation is
       * still a chart.
       *
       * Only the CHART gets this licence. Settling a stop against the wrong
       * book is a wrong answer at exactly the price that decides the result,
       * so outcomes.ts refuses instead — see the comment there.
       */
      let used = pair;
      /*
       * The first failure is kept rather than swallowed. If nothing can be
       * drawn in the end it is rethrown, because "451 from fapi.binance.com"
       * is a diagnosis and an empty candle array is a mystery — and a feed
       * that breaks silently stays broken for a week.
       */
      let firstErr: unknown = null;
      let candles: Candle[] = [];
      let source: "api" | "archive" = "api";
      let coveredTo = win.to;
      try {
        /*
         * The chart may begin later than it was asked to.
         *
         * A window runs from the entry back through whatever context fits,
         * and on a coin listed a few weeks ago that reaches past the listing
         * — where the archive has nothing, correctly. Refusing the whole read
         * over it meant a newly listed coin got "the price feed did not
         * answer" next to a P&L that had just been read from the same files.
         * Only the chart gets this: see the prefix rule in binance-archive.
         */
        // Its own window drawn at once from the last read while a fresh one runs (the warmer keeps that close); a page of history is read as asked.
        const read = await readCandlesAt(pair, interval, win.from, win.to, 1200, true, !paging);
        candles = read.candles;
        source = read.source;
        coveredTo = read.coveredTo;
      } catch (e) {
        firstErr = e;
      }
      /*
       * The spot book, for this coin: the catalogue with its perps removed,
       * so the plain resolver cannot hand back the pair that just refused.
       * Null for a perp-only coin — 1000PEPE has no spot pair, and PEPE's is
       * a thousand times cheaper, which is not an approximation but a wrong
       * chart.
       */
      // Hyperliquid has no spot book to settle for, and its live API answers
      // to the present — neither fallback below applies to it.
      const spotPair =
        pair.venue !== "hyperliquid" && pair.market === "futures"
          ? binanceSymbolForTrade(trade, cat.filter((s) => s.market === "spot"))
          : null;
      if (candles.length === 0 && spotPair) {
        const asSpot = await fetchCandles(spotPair, interval, win.from, win.to, 1200).catch(() => []);
        if (asSpot.length > 0) {
          used = spotPair;
          candles = asSpot;
          source = "api";
          coveredTo = win.to;
        }
      }

      if (candles.length === 0 && firstErr) throw firstErr;

      /*
       * The archive's missing day, filled from spot.
       *
       * The day-files stop a day or so short of now, so a chart drawn from
       * them ends yesterday however many times you reload it — and for a
       * trade closed today, ends before its own exit. The spot book answers
       * live from a host that refuses nobody, and for the stretch AFTER the
       * archive stopped its bars are appended and labelled as such. Only the
       * chart gets this licence; settling a stop against the wrong book is a
       * wrong answer at exactly the price that decides it.
       */
      const archiveShort = source === "archive" && win.to - coveredTo > BAR_MS[interval];
      let tail: { market: "spot"; from: number; bars: number } | null = null;
      if (archiveShort && !paging && spotPair && used.market === "futures") {
        const more = await fetchCandles(spotPair, interval, coveredTo + 1, win.to, 1200).catch(() => []);
        const fresh = more.filter((c) => c.t > coveredTo);
        if (fresh.length > 0) {
          candles = [...candles, ...fresh];
          tail = { market: "spot", from: coveredTo, bars: fresh.length };
        }
      }

      res.json({
        pair: used.symbol,
        market: used.market,
        interval,
        books: { ...books, fallback: books.fallback && used.market === "futures" },
        venue: used.venue ?? "binance",
        source,
        coveredTo,
        archiveShort,
        tail,
        candles,
        asked: known,
      });
    } catch (err: any) {
      // The pair and the window are still worth saying: the browser can ask the venue for them itself.
      res.json({ pair: known?.pair ?? null, market: known?.market, venue: known?.venue, interval: known?.interval, asked: known, candles: [], error: String(err?.message ?? err), feed: feedStatus() });
    }
  });

  /** Why the price feed is or is not working. For diagnosing it from outside. */
  app.get("/api/binance/status", async (req, res) => {
    /*
     * `?refresh=1` asks the venue again rather than reading the cache.
     *
     * The whole reason to look at this endpoint is that something changed —
     * a region moved, a block lifted — and the cached answer is precisely the
     * thing that cannot tell you. Without a way to force the question you are
     * waiting on a TTL to find out whether you fixed it.
     */
    const force = req.query.refresh === "1" || req.query.refresh === "true";
    // A forced refresh asks even the hosts that answered 451 last time —
    // that they might not any more is the whole reason someone is here.
    if (force) {
      forgetRefusals();
      forgetCandles();
      lastReadable.clear();
      forgetExcursions();
    }
    const cat = await ensureCatalogue(force).catch(() => []);
    const hl = await ensureHyperliquid(force).catch(() => []);
    const status = feedStatus();
    res.json({
      pairs: cat.length,
      futures: cat.filter((s) => s.market === "futures").length,
      spot: cat.filter((s) => s.market === "spot").length,
      delisted: cat.filter((s) => s.status === "DELISTED").length,
      // Which list is actually in play. Without this a healthy-looking count
      // would hide the fact that every one of them came from a hardcoded
      // fallback and no price will resolve.
      source: status.lastOkAt ? "binance" : "seed",
      ...status,
      hyperliquid: {
        ...hyperliquidStatus(),
        // What the picker can offer right now, from the cache, delisted left out.
        listed: hl.filter((p) => !p.delisted).length,
        delisted: hl.filter((p) => p.delisted).length,
        /*
         * Counted from the STORED catalogue, overriding the fetch counters
         * above — which live in this process's memory and are therefore zero
         * on every restart until something happens to refetch.
         *
         * That is how this card came to say "this venue lists no builder-
         * deployed books" about a venue that had listed ten of them an hour
         * earlier: a deploy restarted the process, the day-old cache was not
         * stale, no fetch ran, and two zeroes got read as an answer. The
         * catalogue survives restarts and is the thing the picker actually
         * searches, so it is what the card should be describing.
         */
        dexes: new Set(hl.filter((p) => p.dex).map((p) => p.dex)).size,
        builderPerps: hl.filter((p) => p.dex).length,
        /** When the stored list was written — also not per-process. */
        catalogueAt: await hyperliquidFetchedAt(),
      },
    });
  });
}
