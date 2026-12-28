/**
 * Hyperliquid, read without a network.
 *
 * Hyperliquid is the other venue these trades happen on, and it is a simpler
 * one to describe than Binance: there is no spot pair sharing a name with the
 * perp, no quote currency to choose, no quarterly to skip. The universe is a
 * flat list of coins, one perp each, and the coin IS the instrument.
 *
 * Everything here is pure: the venue's JSON in, the journal's shapes out. The
 * fetching lives in server/hyperliquid.ts. That split is the point — what a
 * fill MEANS for a trade, which order was the stop, how much funding a hold
 * cost: these are the readings that must be right, and they must be testable
 * against a saved answer while the venue itself is out of reach.
 *
 * Two things are kept exactly as the venue says them, on purpose.
 *
 *   The name. Hyperliquid writes a thousand-lot with a k — kPEPE is what the
 *   exchange calls a thousand PEPE, and it is what the trader saw on the
 *   order ticket. Rewriting it to 1000PEPE (Binance's spelling) would offer a
 *   name in the picker that appears on no screen they trade from.
 *
 *   The delisted flag. A delisted coin is not dropped, because an old trade
 *   on it still has to be recognised as a Hyperliquid perp; it is flagged, so
 *   the picker can leave it out of what it offers for a NEW trade.
 */
import { inVenueOrder } from "./fill-order";
import type { Candle } from "./binance";

export interface HyperliquidPerp {
  /** The coin as Hyperliquid names it: "BTC", "kPEPE". */
  name: string;
  maxLeverage: number | null;
  delisted: boolean;
  /**
   * Which perp DEX lists it. Null is the venue's own universe — the coin
   * perps — and a string is a builder-deployed one, which is where the
   * equity and commodity perps live.
   *
   * It has to be carried rather than flattened away, because two DEXs can
   * list the same ticker. A bare "GOLD" is not an asset; it is a ticker that
   * some book somewhere uses, and reading candles for the wrong one would
   * answer "did my stop get hit" against a market the order was never in.
   */
  dex?: string | null;
}

/**
 * How a coin is addressed once the DEX matters: "BTC" on the main universe,
 * "vntls:NVDA" on a builder-deployed one. This is the string that goes to the
 * venue for candles and comes back as a key in the mids.
 */
export function hlAsset(p: { name: string; dex?: string | null }): string {
  return p.dex ? `${p.dex}:${p.name}` : p.name;
}

/** The DEX and coin back out of a qualified name. */
export function splitHlAsset(asset: string): { dex: string | null; coin: string } {
  const i = asset.indexOf(":");
  if (i < 0) return { dex: null, coin: asset };
  return { dex: asset.slice(0, i), coin: asset.slice(i + 1) };
}

/**
 * Read the venue's `perpDexs` answer: the deployed perp DEXs, of which the
 * first entry is null — that is the venue's own universe, which is fetched
 * without a name and must not be requested as if it had one.
 *
 * Anything not shaped like a list means no builder DEXs, which is exactly
 * today's behaviour: the main universe alone. A guess here would be worse
 * than nothing, because it would send meta requests naming a DEX that does
 * not exist and the failures would look like the venue being down.
 */
export function parsePerpDexs(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of json) {
    if (d == null) continue; // the venue's own universe
    const name = typeof (d as any)?.name === "string" ? (d as any).name.trim() : "";
    // A colon in a DEX name would make a qualified asset ambiguous to split.
    if (!name || name.includes(":") || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Read the venue's `meta` answer: `{ universe: [{ name, maxLeverage, isDelisted? }] }`.
 *
 * Shaped wrong means nothing, not a partial list — a caller that stores what
 * this returns must not be handed half a universe because one field moved.
 * Within a well-shaped answer, an entry without a usable name is skipped and
 * the rest kept; one bad entry is not a reason to forget two hundred coins.
 */
export function parseHyperliquidMeta(json: unknown, dex: string | null = null): HyperliquidPerp[] {
  const universe = (json as { universe?: unknown } | null)?.universe;
  if (!Array.isArray(universe)) return [];
  const out: HyperliquidPerp[] = [];
  const seen = new Set<string>();
  const prefix = dex ? `${dex}:`.toLowerCase() : null;
  for (const u of universe as Array<Record<string, unknown>>) {
    let name = typeof u?.name === "string" ? u.name.trim() : "";
    /*
     * A builder book may name its assets either way.
     *
     * Some answer a dex-scoped meta with bare coins ("GOLD"), some with the
     * book already on the front ("xyz:GOLD"). Both mean the same asset, and
     * this stores the bare coin with the book in its own field — so a name
     * arriving qualified with the book we ASKED about has that prefix taken
     * off rather than being treated as a stranger.
     *
     * Getting this wrong is silent and total: the guard below dropped every
     * row of every builder book, and the journal reported ten books and no
     * perps without a word, because nothing had failed.
     */
    if (prefix && name.toLowerCase().startsWith(prefix)) name = name.slice(prefix.length).trim();
    // A colon that is NOT the book's own prefix leaves an asset that cannot
    // be told apart from a qualified one, so it is still dropped.
    if (!name || name.includes(":") || seen.has(name)) continue;
    seen.add(name);
    const lev = Number(u.maxLeverage);
    out.push({
      name,
      maxLeverage: Number.isFinite(lev) && lev > 0 ? lev : null,
      delisted: u.isDelisted === true,
      dex,
    });
  }
  return out;
}

/**
 * Builder-book assets read out of the venue's price feed.
 *
 * `allMids` quotes every market the venue runs, and a market in a builder-
 * deployed book is keyed with its book on the front — "xyz:GOLD". That makes
 * the price feed a second, independent census of what exists, and a far more
 * robust one than asking each book for its universe: it is one request, it
 * cannot half-fail across ten books, and a market that is quoted is a market
 * that is real whatever any catalogue says about it.
 *
 * Used to fill in what the per-book listings missed. No leverage comes back
 * this way — that is what the listings are for — but a ticker you can find
 * and chart beats a ticker that does not exist as far as the journal is
 * concerned.
 *
 * Keys without a colon are the venue's own coin perps, already known. Spot
 * markets are keyed "@1" and have no colon either, so they never arrive here.
 */
export function perpsFromMids(
  mids: Record<string, number>,
  /**
   * The book this feed was asked about, when it was asked about one.
   *
   * A feed scoped to a book may key its markets bare — the book is implied by
   * the question — or qualified. Given the book, both are readable; without
   * it, only a qualified key says which market it is and a bare one is just
   * one of the venue's own coins.
   */
  dex?: string,
): HyperliquidPerp[] {
  const out: HyperliquidPerp[] = [];
  const seen = new Set<string>();
  for (const key of Object.keys(mids)) {
    const i = key.indexOf(":");
    let book: string;
    let coin: string;
    if (i > 0) {
      book = key.slice(0, i).trim();
      coin = key.slice(i + 1).trim();
    } else {
      // Bare. Only meaningful when we know which book answered.
      if (!dex) continue;
      book = dex;
      coin = key.trim();
    }
    // Spot markets are keyed "@1" and are not perps in any book.
    if (!book || !coin || coin.includes(":") || coin.startsWith("@")) continue;
    const id = `${book}:${coin}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ name: coin, maxLeverage: null, delisted: false, dex: book });
  }
  return out;
}

/**
 * The coin to read candles for, given a ticker and everything the venue
 * lists — and null rather than a guess whenever the answer is not unique.
 *
 * The main universe wins outright: a journal entry saying "BTC" means the
 * coin perp, whatever some builder DEX has chosen to call its own market. A
 * ticker the main universe does NOT list resolves to a builder DEX only when
 * exactly one of them lists it. Two candidates is not a tie to be broken by
 * sort order; it is a question only the trader can answer, and the pair
 * picker is where they answer it.
 */
export function hlAssetFor(
  symbol: string | null | undefined,
  perps: { name: string; dex?: string | null; delisted?: boolean }[],
): string | null {
  const main = hlCoinFor(symbol, perps.filter((p) => !p.dex).map((p) => p.name));
  if (main) return main;

  const key = (symbol ?? "").trim().toUpperCase();
  if (!key) return null;
  const hits = perps.filter((p) => p.dex && p.name.toUpperCase() === key);

  /*
   * A market nobody can trade does not get a vote.
   *
   * Ambiguity here means "two live books use this ticker and only you know
   * which you traded". A book that has DELISTED its version is not a second
   * answer — it is a market that no longer exists — and letting it compete
   * turned a ticker with one obvious home into an unresolvable one.
   *
   * It cost a chart and said nothing: the picker filters delisted out, so the
   * client resolved the symbol and saw no problem, while the server counted
   * the dead listing, called it ambiguous, and returned no pair at all.
   *
   * Delisted ones still resolve when they are all there is, because an old
   * trade on a coin the venue has since dropped still deserves its chart.
   */
  const live = hits.filter((p) => !p.delisted);
  const pool = live.length > 0 ? live : hits;
  return pool.length === 1 ? hlAsset(pool[0]) : null;
}

/** Where a trade happens. Read off the account, which is where people write it. */
export type Venue = "binance" | "hyperliquid";

/**
 * Which venue an account name points at, or null when it does not say.
 *
 * Accounts here are free text — "Binance Futures", "Hyperliquid", "HL main"
 * — so this is a reading of the name, not a lookup. It ranks the picker and
 * chooses which venue's candles a trade is read against; a wrong read on the
 * picker costs a scroll, and on the candles it is caught by the coin not
 * existing on the venue the name pointed at.
 */
export function venueOfAccount(name: string | null | undefined): Venue | null {
  const n = (name ?? "").toLowerCase();
  if (!n) return null;
  if (/hyper|\bhl\b/.test(n)) return "hyperliquid";
  if (/binance|\bbn\b/.test(n)) return "binance";
  return null;
}

/** A wallet address as the venue writes one: 0x and forty hex characters. */
export const isWalletAddress = (s: string | null | undefined): boolean =>
  /^0x[0-9a-fA-F]{40}$/.test((s ?? "").trim());

/* ------------------------------- names ------------------------------- */

/**
 * The venue's spelling of a journal symbol, or null when it does not list it.
 *
 * "BTC" is "BTC"; "KPEPE" — which is how the journal stores it, upper-cased
 * like everything else — is "kPEPE"; and Binance's "1000PEPE" is the same
 * contract and finds "kPEPE" too. Anything the venue does not list is null,
 * not a guess: a trade on a coin Hyperliquid never had cannot be read
 * against Hyperliquid's candles, whatever the account name says.
 */
export function hlCoinFor(symbol: string | null | undefined, names: string[]): string | null {
  const key = (symbol ?? "").trim().toUpperCase();
  if (!key) return null;
  const byUpper = new Map(names.map((n) => [n.toUpperCase(), n] as const));
  const exact = byUpper.get(key);
  if (exact) return exact;
  if (/^1000[A-Z0-9]{2,}$/.test(key)) return byUpper.get(`K${key.slice(4)}`) ?? null;
  return null;
}

/* ------------------------------- fills ------------------------------- */

/** One fill as the venue reports it, numbers already read. */
/**
 * One fill, as the position reader wants it.
 *
 * Hyperliquid's own shape, and kept as the common one: Binance's userTrades
 * rows carry the same facts under other names and are mapped onto this, so
 * the reader below — which is where every position is reconstructed — exists
 * once. `startPosition` is the venue's ledger before the fill; Hyperliquid
 * reports it per fill, and for Binance it is a running sum checked against
 * the venue's open positions at the end (see shared/binance-account.ts).
 */
export interface HlFill {
  coin: string;
  px: number;
  sz: number;
  /** B is a buy, A a sell — the venue's letters. */
  side: "B" | "A";
  /** Epoch ms. */
  time: number;
  /** Signed position BEFORE this fill: negative is short. The venue's own record. */
  startPosition: number;
  /** "Open Long", "Close Short", "Long > Short"… descriptive, not relied on. */
  dir: string;
  closedPnl: number;
  fee: number;
  /** Trade id, unique per fill. */
  tid: number;
  oid: number;
  /**
   * The fill rested on the book (maker) rather than crossing it (taker).
   * Hyperliquid's `crossed`, inverted; Binance's `maker`. Null when the venue did not say.
   */
  maker?: boolean | null;
  /** The order went through another interface that takes its own fee on the fill (a builder code): the venue's `builderFee`. */
  viaBuilder?: boolean;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * Read `userFills`. Malformed entries are skipped, the rest sorted by time
 * then by trade id, which is the order the venue executed them in.
 */
export function parseUserFills(json: unknown): HlFill[] {
  if (!Array.isArray(json)) return [];
  const out: HlFill[] = [];
  for (const f of json as Array<Record<string, unknown>>) {
    const coin = typeof f?.coin === "string" ? f.coin.trim() : "";
    const px = num(f?.px);
    const sz = num(f?.sz);
    const time = num(f?.time);
    const tid = num(f?.tid);
    const start = num(f?.startPosition);
    if (!coin || px == null || sz == null || time == null || tid == null || start == null) continue;
    if (f.side !== "B" && f.side !== "A") continue;
    out.push({
      coin,
      px,
      sz,
      side: f.side,
      time,
      startPosition: start,
      dir: typeof f.dir === "string" ? f.dir : "",
      closedPnl: num(f.closedPnl) ?? 0,
      fee: num(f.fee) ?? 0,
      tid,
      oid: num(f.oid) ?? 0,
      // `crossed` is true when the fill took liquidity.
      maker: f.crossed === true ? false : f.crossed === false ? true : null,
      ...((num(f.builderFee) ?? 0) > 0 ? { viaBuilder: true } : {}),
    });
  }
  return out.sort((a, b) => a.time - b.time || a.tid - b.tid);
}

export interface HlLeg {
  px: number;
  sz: number;
  time: number;
  fee: number;
  tid: number;
  /** The order this fill belongs to, and whether it rested: what says how the trade was entered (shared/entry-type.ts). */
  oid?: number;
  maker?: boolean | null;
}

/** A position from open to flat, as the journal understands a trade. */
export interface HlTrade {
  coin: string;
  direction: "long" | "short";
  /** Base units opened, summed over every adding fill. */
  size: number;
  /** Size-weighted average of the opening fills. */
  entryPrice: number;
  entryTime: number;
  /** Size-weighted average of the closing fills; null while still open. */
  exitPrice: number | null;
  exitTime: number | null;
  status: "open" | "closed";
  /** Every fee the position paid, both ways. */
  fees: number;
  /** The venue's own realised P&L over the closing fills. */
  closedPnl: number;
  /** "hl:<coin>:<first opening fill id>" — stable across syncs. */
  externalId: string;
  opens: HlLeg[];
  closes: HlLeg[];
}

export interface FillsRead {
  trades: HlTrade[];
  /**
   * Positions that were already open when the fill history begins, so their
   * entry is not in the record and nothing honest can be written for them.
   * Said out loud rather than guessed at.
   */
  unreconstructed: { coin: string; fills: number }[];
}

const ZERO = 1e-9;
const sign = (x: number) => (x > ZERO ? 1 : x < -ZERO ? -1 : 0);
const wavg = (legs: HlLeg[]) => {
  const sz = legs.reduce((a, l) => a + l.sz, 0);
  return sz > 0 ? legs.reduce((a, l) => a + l.px * l.sz, 0) / sz : 0;
};

/**
 * Fills into trades.
 *
 * A trade is a position from flat to flat. The venue reports the position
 * BEFORE each fill, and that number is trusted over any running sum here:
 * it is the venue's own ledger, and if it ever disagrees with what these
 * fills add up to, fills are missing from the window and the trade being
 * built cannot be finished honestly — it is set aside, not patched.
 *
 * A fill that crosses zero — "Long > Short" — is two things at once: it
 * closes the old position and opens the new one, and it is split that way,
 * fees pro rata. A fill that merely shrinks the position is a partial close;
 * one that grows it is an add. Entry and exit are size-weighted over their
 * legs, which is what the account actually paid and received.
 */
export function tradesFromFills(
  fills: HlFill[],
  /**
   * The prefix on every external id — "hl" or "binance". The id is how a
   * re-sync finds what it wrote last time, so two venues that could ever
   * share a trade id must not share a prefix.
   */
  venue: string = "hl",
): FillsRead {
  const byCoin = new Map<string, HlFill[]>();
  for (const f of fills) {
    const list = byCoin.get(f.coin) ?? [];
    list.push(f);
    byCoin.set(f.coin, list);
  }

  const trades: HlTrade[] = [];
  const unreconstructed: { coin: string; fills: number }[] = [];

  for (const [coin, unordered] of Array.from(byCoin.entries())) {
    const list = inVenueOrder(unordered);
    let current: HlTrade | null = null;
    let expectedBefore: number | null = null;
    let lost = 0;

    const finish = (t: HlTrade, at: number) => {
      t.exitPrice = wavg(t.closes);
      t.exitTime = at;
      t.status = "closed";
      trades.push(t);
    };
    const open = (dir: 1 | -1, leg: HlLeg): HlTrade => ({
      coin,
      direction: dir > 0 ? "long" : "short",
      size: leg.sz,
      entryPrice: leg.px,
      entryTime: leg.time,
      exitPrice: null,
      exitTime: null,
      status: "open",
      fees: leg.fee,
      closedPnl: 0,
      externalId: `${venue}:${coin}:${leg.tid}`,
      opens: [leg],
      closes: [],
    });

    for (const f of list) {
      const before = f.startPosition;
      const delta = f.side === "B" ? f.sz : -f.sz;
      const after = before + delta;

      // The venue's ledger disagrees with ours: fills are missing. Whatever
      // was being built is not a trade any more.
      if (current && expectedBefore != null && Math.abs(expectedBefore - before) > Math.max(ZERO, Math.abs(before) * 1e-9)) {
        lost += current.opens.length + current.closes.length;
        current = null;
      }

      // Dust left by the subtraction is flat: judged against the size, which runs to millions of units on some coins.
      const dust = Math.max(ZERO, Math.abs(before) * 1e-9, Math.abs(delta) * 1e-9);
      const sb = Math.abs(before) <= dust ? 0 : sign(before);
      const sa = Math.abs(after) <= dust ? 0 : sign(after);
      const leg = (sz: number): HlLeg => ({
        px: f.px,
        sz,
        time: f.time,
        fee: f.sz > 0 ? (f.fee * sz) / f.sz : 0,
        tid: f.tid,
        oid: f.oid,
        maker: f.maker ?? null,
      });

      if (sb === 0) {
        // From flat. A zero-size fill opens nothing.
        if (sa !== 0) current = open(sa, leg(Math.abs(after)));
      } else if (!current) {
        // Open before the record starts: unreconstructable until it is flat.
        lost += 1;
        if (sa === 0) {
          unreconstructed.push({ coin, fills: lost });
          lost = 0;
        }
      } else if (sa === sb) {
        if (Math.abs(after) > Math.abs(before)) {
          const l = leg(Math.abs(after) - Math.abs(before));
          current.opens.push(l);
          current.size += l.sz;
          current.fees += l.fee;
          current.entryPrice = wavg(current.opens);
        } else {
          const l = leg(Math.abs(before) - Math.abs(after));
          current.closes.push(l);
          current.fees += l.fee;
          current.closedPnl += f.closedPnl;
        }
      } else if (sa === 0) {
        const l = leg(Math.abs(before));
        current.closes.push(l);
        current.fees += l.fee;
        current.closedPnl += f.closedPnl;
        finish(current, f.time);
        current = null;
      } else {
        // Crossed zero: close the old side in full, open the new side with the rest.
        const closing = leg(Math.abs(before));
        current.closes.push(closing);
        current.fees += closing.fee;
        current.closedPnl += f.closedPnl;
        finish(current, f.time);
        current = open(sa, leg(Math.abs(after)));
      }
      expectedBefore = after;
    }
    if (lost > 0) unreconstructed.push({ coin, fills: lost });
    if (current) trades.push(current);
  }

  return {
    trades: trades.sort((a, b) => a.entryTime - b.entryTime),
    unreconstructed,
  };
}

/**
 * One market as it appeared in a sync's fills — the census behind a report.
 *
 * A sync that writes nothing looks the same whether the venue sent nothing,
 * sent fills this reader could not finish, or sent fills for trades the
 * journal already had. Those are three different problems with three
 * different fixes, and "412 fills read" tells them apart not at all. This
 * does: which markets were in the answer, how many fills each, how many
 * trades came of them, and how many fills were set aside unread.
 */
export interface MarketSeen {
  /** The venue's own name for it — "xyz:WTIOIL", not the journal's symbol. */
  coin: string;
  fills: number;
  /** Positions from flat to flat the fills added up to. */
  trades: number;
  /** Fills set aside because the position they belong to began before the record. */
  unreconstructed: number;
  /** Epoch ms of the earliest and latest fill seen. */
  first: number;
  last: number;
}

/**
 * The markets in a batch of fills, most recently traded first.
 *
 * `extra` is for a venue that sets fills aside before this reader sees them
 * — Binance's reconciliation does — so those markets still appear, with the
 * fills they lost, rather than vanishing from the census as well.
 */
export function marketsSeen(
  fills: ReadonlyArray<Pick<HlFill, "coin" | "time">>,
  read: Pick<FillsRead, "trades" | "unreconstructed">,
  extra: ReadonlyArray<{ coin: string; fills: number }> = [],
): MarketSeen[] {
  const by = new Map<string, MarketSeen>();
  const at = (coin: string) => {
    let m = by.get(coin);
    if (!m) {
      m = { coin, fills: 0, trades: 0, unreconstructed: 0, first: Number.POSITIVE_INFINITY, last: 0 };
      by.set(coin, m);
    }
    return m;
  };
  for (const f of fills) {
    const m = at(f.coin);
    m.fills += 1;
    if (f.time < m.first) m.first = f.time;
    if (f.time > m.last) m.last = f.time;
  }
  for (const t of read.trades) at(t.coin).trades += 1;
  for (const u of [...read.unreconstructed, ...extra]) at(u.coin).unreconstructed += u.fills;
  return Array.from(by.values())
    .map((m) => (Number.isFinite(m.first) ? m : { ...m, first: 0 }))
    .sort((a, b) => b.last - a.last || a.coin.localeCompare(b.coin));
}

/* ------------------------------- orders ------------------------------- */

/** A trigger order as the venue's order history reports it. */
export interface HlOrder {
  coin: string;
  oid: number;
  side: "B" | "A";
  isTrigger: boolean;
  triggerPx: number | null;
  /** "Stop Market", "Take Profit Limit", "Limit"… the venue's words. */
  orderType: string;
  reduceOnly: boolean;
  isPositionTpsl: boolean;
  timestamp: number;
  status: string;
  /** The limit price; for a market or stop-market order, the venue's slippage bound. */
  limitPx?: number | null;
  /** The size the order was placed with. */
  origSz?: number | null;
  /** When `status` was reached. */
  statusTimestamp?: number | null;
  /** "Gtc", "Alo", "Ioc", "LiquidationMarket"… null on a trigger still waiting. */
  tif?: string | null;
  /**
   * Prices the order was modified to after it was placed, oldest first
   * (mergeOrderHistory). A modify keeps the order id, and the venue lists
   * only where an order started and where it ended, so a move is dated BY
   * when it was next seen, not when it was made. `triggerPx` (`limitPx` for
   * a plain limit) stays the price it was placed at.
   */
  moves?: { px: number; by: number }[];
}

/** Read `historicalOrders`: `[{ order: {…}, status, statusTimestamp }]`. */
export function parseHistoricalOrders(json: unknown): HlOrder[] {
  if (!Array.isArray(json)) return [];
  const out: HlOrder[] = [];
  for (const row of json as Array<Record<string, unknown>>) {
    const o = (row?.order ?? row) as Record<string, unknown>;
    const coin = typeof o?.coin === "string" ? o.coin.trim() : "";
    const ts = num(o?.timestamp);
    const oid = num(o?.oid);
    if (!coin || ts == null || oid == null) continue;
    if (o.side !== "B" && o.side !== "A") continue;
    out.push({
      coin,
      oid,
      side: o.side,
      isTrigger: o.isTrigger === true,
      // A fired trigger is listed again with a trigger price of 0: no price, not a price of nothing.
      triggerPx: num(o.triggerPx) || null,
      orderType: typeof o.orderType === "string" ? o.orderType : "",
      reduceOnly: o.reduceOnly === true,
      isPositionTpsl: o.isPositionTpsl === true,
      timestamp: ts,
      status: typeof row.status === "string" ? row.status : "",
      limitPx: num(o.limitPx),
      origSz: num(o.origSz),
      statusTimestamp: num(row.statusTimestamp),
      tif: typeof o.tif === "string" ? o.tif : null,
    });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * One record per order, out of the venue's several.
 *
 * `historicalOrders` lists an order once per status it reached: a stop that
 * fired is there as "open", as "triggered" (still a trigger, with its price)
 * and as "filled" — by then no longer a trigger, its trigger price 0 and its
 * placement time moved to the moment it fired. Keeping whichever row came
 * first could keep the last one and lose the stop. Merged: the trigger and
 * its price from any row that had them, placed at the earliest time seen,
 * and the status the order ended in.
 */
export function mergeOrderHistory(orders: HlOrder[]): HlOrder[] {
  // A status reached at the same moment as another is ranked by how final it is.
  const rank = (st: string) => (st === "open" ? 0 : st === "triggered" ? 1 : 2);
  const seen = (o: HlOrder) => o.statusTimestamp ?? o.timestamp;
  const byOid = new Map<number, HlOrder[]>();
  for (const o of orders) byOid.set(o.oid, [...(byOid.get(o.oid) ?? []), o]);
  const out: HlOrder[] = [];
  for (const rows of Array.from(byOid.values())) {
    rows.sort((x, y) => seen(x) - seen(y) || rank(x.status) - rank(y.status));
    const first = rows[0];
    const last = rows[rows.length - 1];
    const isTrigger = rows.some((r) => r.isTrigger);
    // The price the order works at in each listing: its trigger, or for a plain limit its limit.
    const priced = rows
      .map((r) => ({ px: isTrigger ? (r.isTrigger ? r.triggerPx : null) : r.limitPx ?? null, by: seen(r) }))
      .filter((r): r is { px: number; by: number } => r.px != null && r.px > 0);
    const moves: { px: number; by: number }[] = [];
    for (let i = 1; i < priced.length; i++) {
      const prev = moves.length ? moves[moves.length - 1].px : priced[0].px;
      if (Math.abs(priced[i].px - prev) > 1e-12) moves.push(priced[i]);
    }
    const placedPx = priced[0]?.px ?? null;
    out.push({
      ...first,
      isTrigger,
      triggerPx: isTrigger ? placedPx : null,
      limitPx: isTrigger ? (rows.find((r) => r.limitPx != null)?.limitPx ?? null) : (placedPx ?? first.limitPx ?? null),
      reduceOnly: rows.some((r) => r.reduceOnly),
      isPositionTpsl: rows.some((r) => r.isPositionTpsl),
      orderType: rows.find((r) => r.orderType)?.orderType ?? first.orderType,
      origSz: rows.find((r) => r.origSz)?.origSz ?? first.origSz,
      timestamp: Math.min(...rows.map((r) => r.timestamp)),
      status: last.status,
      statusTimestamp: seen(last),
      tif: [...rows].reverse().find((r) => r.tif)?.tif ?? null,
      ...(moves.length ? { moves } : {}),
    });
  }
  return out.sort((x, y) => x.timestamp - y.timestamp || x.oid - y.oid);
}

/**
 * The stop and target a trade was placed with, read off its trigger orders.
 *
 * Fills do not carry a stop; the order book did. A reduce-only trigger on
 * the same coin, placed once the position existed and before it was flat,
 * on the adverse side of the entry with "Stop" in its type is the stop; on
 * the favourable side with "Take Profit" in its type is the target. The
 * EARLIEST of each is the plan — later ones are the trade being managed,
 * which is a different fact this journal records separately.
 *
 * Nothing qualifies, nothing is written. A trade without a stop is a gap
 * the health panel will point at; a stop guessed from the wrong order is a
 * wrong R on every statistic the trade touches.
 */
/** A first stop placed this long after the entry came with the trade already on: its 1R was set late. */
export const LATE_MS = 5 * 60_000;
/**
 * A take-profit has longer: setting the stop first and the target a few
 * minutes later is the plan all the same. One placed past this is a way out
 * decided during the trade.
 */
export const LATE_TARGET_MS = 30 * 60_000;

/**
 * How late a take-profit came (ms after the entry), or null when it was part
 * of the plan: placed before the entry, or within LATE_TARGET_MS of a fill
 * in (the last rung of a ladder counts).
 */
export function targetLateBy(o: Pick<HlOrder, "timestamp">, t: Pick<HlTrade, "entryTime"> & { opens?: { time: number }[] }): number | null {
  if (o.timestamp <= t.entryTime + LATE_TARGET_MS) return null;
  const ins = [t.entryTime, ...(t.opens ?? []).map((f) => f.time)].filter((x) => x <= o.timestamp);
  const since = o.timestamp - Math.max(...ins);
  return since > LATE_TARGET_MS ? o.timestamp - t.entryTime : null;
}

export function levelsFromOrders(
  t: Pick<HlTrade, "coin" | "direction" | "entryPrice" | "entryTime" | "exitTime"> & { opens?: { time: number }[] },
  orders: HlOrder[],
): { initialStop: number | null; initialTarget: number | null } {
  const from = t.entryTime - 2 * 60 * 60 * 1000;
  const to = t.exitTime ?? Number.POSITIVE_INFINITY;
  const mine = orders.filter(
    (o) =>
      o.coin === t.coin &&
      o.timestamp >= from &&
      o.timestamp <= to &&
      // Gone before the position opened: an earlier position's, not this one's.
      (o.statusTimestamp == null || o.status === "open" || o.statusTimestamp >= t.entryTime),
  );
  // The earliest placed of each; two placed together, the nearer the entry.
  const long = t.direction === "long";
  // The plan's stop is on the losing side of the entry and its target on the winning side: a stop already past the entry is a trail, not the risk taken.
  const onSide = (o: HlOrder, role: "stop" | "target") => {
    const px = placedPrice(o)!;
    return (role === "stop") === (long ? px < t.entryPrice : px > t.entryPrice);
  };
  const first = (role: "stop" | "target") =>
    mine
      // A stop placed late is still the risk taken, and marked in the story; a late target was not the plan.
      .filter((o) => exitRole(o, t) === role && onSide(o, role) && (role === "stop" || targetLateBy(o, t) == null))
      .sort((a, b) => a.timestamp - b.timestamp || Math.abs(placedPrice(a)! - t.entryPrice) - Math.abs(placedPrice(b)! - t.entryPrice))[0];
  const stop = first("stop");
  const target = first("target");
  return { initialStop: stop ? placedPrice(stop) : null, initialTarget: target ? placedPrice(target) : null };
}

/**
 * Stops gone before this position opened: an earlier position's. Before
 * they were told apart, the sync took one of these as the trade's initial
 * stop; a stop stored at one of these prices is that mistake.
 */
export function staleStopsOf(
  t: Pick<HlTrade, "coin" | "direction" | "entryPrice" | "entryTime">,
  orders: HlOrder[],
): number[] {
  const from = t.entryTime - 2 * 60 * 60 * 1000;
  return orders
    .filter((o) => o.coin === t.coin && o.timestamp >= from && o.timestamp <= t.entryTime && o.status !== "open" && o.statusTimestamp != null && o.statusTimestamp < t.entryTime && exitRole(o, t) === "stop")
    .map((o) => placedPrice(o)!)
    .filter((px) => px != null);
}

/** The price an order was placed to work at: its trigger, else its limit. */
export const placedPrice = (o: HlOrder): number | null => (o.isTrigger ? o.triggerPx : o.limitPx ?? null) || null;

/** A limit that filled within this long of being placed was a way out, not a target that was waiting. */
export const RESTED_MS = 60_000;

/**
 * What an order was to a position: its stop, its take-profit, or neither.
 *
 * Only orders on the closing side count: reduce-only, a position TP/SL, or a
 * trigger on the opposite side. A trigger is a stop or a take-profit by its
 * type wherever it sits (a stop trailed past the entry is still the stop),
 * and by the side of the entry when the type does not say.
 * A plain limit is a take-profit when it is reduce-only, on the profit side,
 * and RESTED: one placed and filled within a minute was the trader getting
 * out at the market's price, not a target the market came to.
 */
export function exitRole(
  o: HlOrder,
  t: Pick<HlTrade, "direction" | "entryPrice">,
): "stop" | "target" | null {
  const px = placedPrice(o);
  if (px == null) return null;
  const long = t.direction === "long";
  const losing = long ? px < t.entryPrice : px > t.entryPrice;
  const type = o.orderType.toLowerCase();
  if (o.isTrigger) {
    if (!(o.reduceOnly || o.isPositionTpsl || (long ? o.side === "A" : o.side === "B"))) return null;
    // Named by its type wherever it sits: a stop trailed past the entry is still the stop.
    if (type.includes("take profit")) return "target";
    if (type.includes("stop")) return "stop";
    return losing ? "stop" : "target";
  }
  if (!type.includes("limit") || !(o.reduceOnly || o.isPositionTpsl) || losing) return null;
  const quick = o.status === "filled" && o.statusTimestamp != null && o.statusTimestamp - o.timestamp < RESTED_MS;
  return quick ? null : "target";
}

/* ------------------------------- prices ------------------------------- */

/** Read `candleSnapshot`: `[{ t, T, s, i, o, c, h, l, v, n }]`, prices as strings. */
export function parseCandleSnapshot(json: unknown): Candle[] {
  if (!Array.isArray(json)) return [];
  const out: Candle[] = [];
  for (const k of json as Array<Record<string, unknown>>) {
    const t = num(k?.t);
    const o = num(k?.o);
    const h = num(k?.h);
    const l = num(k?.l);
    const c = num(k?.c);
    if (t == null || o == null || h == null || l == null || c == null) continue;
    const v = num(k?.v);
    out.push(v == null ? { t, o, h, l, c } : { t, o, h, l, c, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Read `fundingHistory`: `[{ coin, fundingRate, premium, time }]`, hourly. */
export function parseFundingHistory(json: unknown): { time: number; rate: number }[] {
  if (!Array.isArray(json)) return [];
  const out: { time: number; rate: number }[] = [];
  for (const e of json as Array<Record<string, unknown>>) {
    const time = num(e?.time);
    const rate = num(e?.fundingRate);
    if (time == null || rate == null) continue;
    out.push({ time, rate });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Read `allMids`: `{ "BTC": "110000.5", … }` — the mid of every book, now. */
export function parseAllMids(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!json || typeof json !== "object" || Array.isArray(json)) return out;
  for (const [coin, v] of Object.entries(json as Record<string, unknown>)) {
    const p = num(v);
    if (p != null && p > 0) out[coin] = p;
  }
  return out;
}

/* ------------------------------ the live account ------------------------------ */

/** One open position, as `clearinghouseState` reports it. */
/** How far apart one leg of a basket may open from the next. */
export const BASKET_GAP_MS = 600_000;
/** How long before a basket a bare leg on the other side may have opened and still be its hedge. */
export const PAIR_LOOKBACK_MS = 24 * 3600_000;
/**
 * The held positions that belong to one pair trade, each with the pair's key ("pair:<first leg's opening time>").
 * A pair is positions on both sides, opened one after another (no more than ten minutes between two legs): the other
 * side is the hedge. Two legs count when both came through another interface (`pairLegs`). A basket placed by hand
 * counts from three legs without a stop, most of the basket, on cross margin (a market on a builder's own book is
 * isolated by rule and does not count against it); a bare leg on the other side opened in the day before such a
 * basket is its hedge. A long and a short that merely happen to be open without stops are not taken for one.
 */
export function pairGroups(held: { coin: string; szi: number; bare: boolean; cross?: boolean }[], fills: HlFill[]): Map<string, string> {
  const legs = held
    .flatMap((p) => {
      const mine = fills.filter((f) => f.coin === p.coin);
      for (let i = mine.length - 1; i >= 0; i--) {
        const f = mine[i];
        if (f.startPosition === 0 || Math.sign(f.startPosition) !== Math.sign(p.szi)) return [{ coin: p.coin, long: p.szi > 0, at: f.time, via: !!f.viaBuilder, bare: p.bare, cross: p.cross }];
      }
      return [];
    })
    .sort((a, b) => a.at - b.at);
  type Leg = (typeof legs)[number];
  const out = new Map<string, string>();
  const mark = (pair: Leg[]) => {
    const key = `pair:${Math.min(...pair.map((l) => l.at))}`;
    for (const l of pair) out.set(l.coin, key);
  };
  const margined = (l: Leg) => l.cross !== false || l.coin.includes(":");
  const basket = (run: Leg[]) => {
    const bare = run.filter((l) => l.bare).length;
    return bare >= 3 && bare * 2 > run.length && run.every(margined);
  };
  const runs: Leg[][] = [];
  for (const l of legs) {
    const run = runs[runs.length - 1];
    if (run && l.at - run[run.length - 1].at <= BASKET_GAP_MS) run.push(l);
    else runs.push([l]);
  }
  for (const run of runs) {
    const both = run.some((l) => l.long) && run.some((l) => !l.long);
    if (both && basket(run)) {
      mark(run);
      continue;
    }
    const built = run.filter((l) => l.via);
    if (built.some((l) => l.long) && built.some((l) => !l.long)) {
      mark(built);
      continue;
    }
    // A basket on one side, hedged by bare legs on the other opened in the day before it.
    if (!both && basket(run)) {
      const side = run[0].long;
      const hedge = legs.filter((l) => l.long !== side && l.bare && margined(l) && !out.has(l.coin) && l.at < run[0].at && run[0].at - l.at <= PAIR_LOOKBACK_MS);
      if (hedge.length) mark([...hedge, ...run]);
    }
  }
  return out;
}
export interface HlPosition {
  coin: string;
  /** Signed size: negative is short. */
  szi: number;
  entryPx: number;
  liquidationPx: number | null;
  unrealizedPnl: number;
  leverage: number;
  /** Cross margin (the account's whole balance behind it), as against isolated. Absent when the venue did not say. */
  cross?: boolean;
  /**
   * The mark the venue values the position at (its value over its size): the
   * price its stops trigger on. Null when the answer did not carry a value.
   */
  markPx?: number | null;
}

const markOf = (value: number | null, szi: number): number | null => (value != null && value > 0 && Math.abs(szi) > 0 ? value / Math.abs(szi) : null);

/** Read `clearinghouseState`: `{ assetPositions: [{ position: {…} }] }`. Flat positions are left out. */
export function parseClearinghouseState(json: unknown): HlPosition[] {
  const rows = (json as any)?.assetPositions;
  if (!Array.isArray(rows)) return [];
  const out: HlPosition[] = [];
  for (const row of rows) {
    const p = (row as any)?.position ?? row;
    const coin = typeof p?.coin === "string" ? p.coin.trim() : "";
    const szi = num(p?.szi);
    const entryPx = num(p?.entryPx);
    if (!coin || szi == null || entryPx == null || Math.abs(szi) < 1e-12) continue;
    out.push({
      coin,
      szi,
      entryPx,
      liquidationPx: num(p?.liquidationPx),
      unrealizedPnl: num(p?.unrealizedPnl) ?? 0,
      leverage: num(p?.leverage?.value) ?? num(p?.leverage) ?? 0,
      ...(typeof p?.leverage?.type === "string" ? { cross: p.leverage.type === "cross" } : {}),
      markPx: markOf(num(p?.positionValue), szi),
    });
  }
  return out;
}

/** One resting order, as `frontendOpenOrders` reports it: a limit, or a trigger with its price. */
export interface HlOpenOrder {
  coin: string;
  oid: number;
  side: "B" | "A";
  limitPx: number | null;
  sz: number;
  isTrigger: boolean;
  triggerPx: number | null;
  /** "Limit", "Stop Market", "Take Profit Market", "Take Profit Limit"… */
  orderType: string;
  reduceOnly: boolean;
  isPositionTpsl: boolean;
  timestamp: number;
  /** What it was sent with: its size then, and the sender's own name for it. */
  origSz?: number;
  cloid?: string;
  /** The stop and take-profit placed with an entry order, resting with it until it fills. */
  children?: HlOpenOrder[];
}

/**
 * The stops (or targets) that close a position: reduce-only triggers on its coin, on the side that closes it. A
 * stop left by a trade the other way is a buy where a long needs a sell, and Hyperliquid will not modify one into
 * the other ("Attempted to modify to invalid new order").
 */
export function exitTriggersFor(orders: HlOpenOrder[], coin: string, long: boolean, want: "sl" | "tp"): HlOpenOrder[] {
  return orders.filter((o) => o.coin === coin && o.side === (long ? "A" : "B") && o.isTrigger && o.reduceOnly && (want === "sl" ? /stop/i.test(o.orderType) : /take profit/i.test(o.orderType)));
}

/**
 * A position's take-profits split in two: the master, which takes whatever is left (a whole-position order, or
 * one at least the position's size), and the partials, each a part of it. A partial that fills shrinks the
 * position; the master still closes the rest, since a reduce-only order never takes more than is there.
 */
export function splitTakeProfits(orders: HlOpenOrder[], coin: string, long: boolean, positionSize: number): { master: HlOpenOrder[]; partials: HlOpenOrder[] } {
  const tps = exitTriggersFor(orders, coin, long, "tp");
  const isMaster = (o: HlOpenOrder) => o.isPositionTpsl || !(o.sz > 0) || o.sz >= positionSize * (1 - 1e-6);
  return { master: tps.filter(isMaster), partials: tps.filter((o) => !isMaster(o)).sort((a, b) => ((a.triggerPx ?? 0) - (b.triggerPx ?? 0)) * (long ? 1 : -1)) };
}

/**
 * A position's stops split the same way: the master protects whatever is left, and each partial stop closes a
 * share of it (half kept tight while the other half trails). Moving the stop moves the master only.
 */
export function splitStops(orders: HlOpenOrder[], coin: string, long: boolean, positionSize: number): { master: HlOpenOrder[]; partials: HlOpenOrder[] } {
  const sls = exitTriggersFor(orders, coin, long, "sl");
  const isMaster = (o: HlOpenOrder) => o.isPositionTpsl || !(o.sz > 0) || o.sz >= positionSize * (1 - 1e-6);
  return { master: sls.filter(isMaster), partials: sls.filter((o) => !isMaster(o)).sort((a, b) => ((b.triggerPx ?? 0) - (a.triggerPx ?? 0)) * (long ? 1 : -1)) };
}

export function parseFrontendOpenOrders(json: unknown): HlOpenOrder[] {
  if (!Array.isArray(json)) return [];
  const out: HlOpenOrder[] = [];
  for (const o of json as Array<Record<string, unknown>>) {
    const coin = typeof o?.coin === "string" ? o.coin.trim() : "";
    const oid = num(o?.oid);
    const ts = num(o?.timestamp);
    if (!coin || oid == null || ts == null) continue;
    if (o.side !== "B" && o.side !== "A") continue;
    out.push({
      coin,
      oid,
      side: o.side,
      limitPx: num(o.limitPx),
      sz: num(o.sz) ?? 0,
      isTrigger: o.isTrigger === true,
      triggerPx: num(o.triggerPx),
      orderType: typeof o.orderType === "string" ? o.orderType : "",
      reduceOnly: o.reduceOnly === true,
      isPositionTpsl: o.isPositionTpsl === true,
      timestamp: ts,
      ...(num(o.origSz) == null ? {} : { origSz: num(o.origSz)! }),
      ...(typeof o.cloid === "string" ? { cloid: o.cloid } : {}),
      ...(Array.isArray(o.children) && o.children.length ? { children: parseFrontendOpenOrders(o.children) } : {}),
    });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}


/** An entry order resting on the book: a limit (or a stop entry) that opens a position, not one that closes it. */
export interface HlPendingEntry {
  coin: string;
  oid: number;
  side: "long" | "short";
  price: number;
  size: number;
  stop: number | null;
  targets: number[];
  placedAt: number;
  /** "limit", or "stop" for an entry that triggers. */
  kind: "limit" | "stop";
}
/**
 * The resting orders that would open a trade: not reduce-only, not a stop or target on a position.
 * On a coin where something is held, a bare order adds to that position or closes it, and that
 * position's trade already follows it; one placed with its own stop or target is a trade of its own
 * (a short planned above a running long) and is listed too. The stop and targets are those placed
 * with the order.
 */
export function hlPendingEntries(orders: HlOpenOrder[], held: Pick<HlPosition, "coin" | "szi">[]): HlPendingEntry[] {
  const out: HlPendingEntry[] = [];
  for (const o of orders) {
    if (o.reduceOnly || o.isPositionTpsl) continue;
    if (!o.children?.length && held.some((p) => p.coin === o.coin && p.szi !== 0)) continue;
    const type = o.orderType.toLowerCase();
    if (type.includes("take profit")) continue;
    const price = o.isTrigger ? (o.triggerPx ?? o.limitPx) : o.limitPx;
    if (price == null || !(price > 0) || !(o.sz > 0)) continue;
    const kids = o.children ?? [];
    const stop = kids.find((c) => c.isTrigger && c.orderType.toLowerCase().includes("stop"))?.triggerPx ?? null;
    const long = o.side === "B";
    const targets = kids
      .filter((c) => c.orderType.toLowerCase().includes("take profit") || (!c.isTrigger && c.reduceOnly))
      .map((c) => (c.isTrigger ? c.triggerPx : c.limitPx))
      .filter((x): x is number => x != null && x > 0)
      .sort((a, b) => (long ? a - b : b - a));
    out.push({ coin: o.coin, oid: o.oid, side: long ? "long" : "short", price, size: o.sz, stop, targets, placedAt: o.timestamp, kind: o.isTrigger ? "stop" : "limit" });
  }
  return out;
}
/** What a pending trade is remembered by: the account and the venue's order id. */
export const hlPendingKey = (account: string, oid: number): string => `hl-order:${account}:${oid}`;

/**
 * A set's position keeps one stop and one target (limits placed together are one trade). Each limit carries its
 * own, so each fill leaves one more: they become one whole-position order. Its price: the whole-position order's
 * when there is one (the one moved by hand), else the nearest to price (the tightest stop, the first target).
 * Null when there is nothing to merge.
 */
export function oneExitFor(exits: HlOpenOrder[], long: boolean, want: "sl" | "tp"): { px: number; keep: number | null; cancel: number[] } | null {
  const priced = exits.filter((o) => o.triggerPx != null && Number.isFinite(o.triggerPx));
  if (priced.length < 2) return null;
  const whole = priced.filter((o) => o.isPositionTpsl);
  const kept = whole.length ? whole[whole.length - 1] : null;
  const pxs = priced.map((o) => o.triggerPx!);
  const high = want === "sl" ? long : !long;
  const px = kept ? kept.triggerPx! : high ? Math.max(...pxs) : Math.min(...pxs);
  return { px, keep: kept?.oid ?? null, cancel: priced.filter((o) => o.oid !== kept?.oid).map((o) => o.oid) };
}

/** How far apart the two legs of a pair may open. */
export const PAIR_WINDOW_MS = 120_000;
/**
 * The held positions that are legs of a pair trade: a long and a short on two markets, opened within two minutes
 * of each other, both through another interface (a builder code on the opening fill), as a pair-trading front end
 * places them. Such a leg is hedged by the other and carries no stop of its own. A position whose opening fill is
 * not among `fills` is not called a leg.
 */
export function pairLegs(held: { coin: string; szi: number }[], fills: HlFill[]): Set<string> {
  const opened = held.flatMap((p) => {
    // The fill that began the position held now: the last one that started from flat or from the other side.
    const mine = fills.filter((f) => f.coin === p.coin);
    for (let i = mine.length - 1; i >= 0; i--) {
      const f = mine[i];
      if (f.startPosition === 0 || Math.sign(f.startPosition) !== Math.sign(p.szi)) return f.viaBuilder ? [{ coin: p.coin, long: p.szi > 0, at: f.time }] : [];
    }
    return [];
  });
  const out = new Set<string>();
  for (const a of opened) for (const b of opened) if (a.coin !== b.coin && a.long !== b.long && Math.abs(a.at - b.at) <= PAIR_WINDOW_MS) out.add(a.coin);
  return out;
}
