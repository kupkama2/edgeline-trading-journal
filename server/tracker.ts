/**
 * The tracker: the journal follows what an account does on its venue.
 *
 * A trade sent from the terminal is known from the first second. A trade
 * made anywhere else — the venue's own app, another terminal — is known
 * only to the venue, and the venue will say, to anyone with the key or the
 * address: the positions it holds, the orders resting against them, the
 * fills that made them. So every account somebody asked the journal to
 * watch is read each pass, and:
 *
 *   - a position with no trade behind it becomes one, from the fills that
 *     opened it where the window holds them, from the position itself where
 *     it does not; the stop and the target resting against it are its idea;
 *   - a tracked trade is read back like a sent one (server/terminal.ts):
 *     opening fills are adds, closing fills takes or the exit, a stop or a
 *     target at a new price is a move, with the mark and the R at the time;
 *   - a position that is gone closes the trade, and the plan watch and the
 *     review follow as for any trade.
 *
 * Reading needs no more than a Binance key with reading on, or a Hyperliquid
 * wallet address. The one thing a pass sends is the stop guard's stop
 * (server/stop-guard.ts), for a Hyperliquid account with an API key saved.
 */
import { entryTypeOf, type EntryType } from "@shared/entry-type";
import type { AccountSettings, TradeWithTags } from "@shared/schema";
import { exitTriggersFor, pairGroups, pairLegs, hlPendingEntries, hlPendingKey, splitHlAsset, tradesFromFills, type HlFill, type HlOpenOrder, type HlPendingEntry, type HlPosition, type HlTrade } from "@shared/hyperliquid";
import { formatPricePair } from "@shared/price-pair";
import { addNote, cutAtVenueFlat, formatTerminalRef, parseTerminalRef, partialNote, stopIsRisk, type Brackets, type TerminalMove, type TerminalRef, type VenueSnapshot } from "@shared/terminal";
import { USD_COMMISSION, type BinanceUserTrade } from "@shared/binance-account";
import { setTrackedThrough, storageFor, trackedAccountsEverywhere, type DatabaseStorage } from "./storage";
import { open } from "./secrets";
import { credsFor, fetchClosedSymbols, futuresBase, type BinanceEnv, type Creds } from "./binance-account";
import { relayConnected } from "./relay";
import { fillsSince, positions, rulesFor, type Venue } from "./binance-trade";
import { fetchAllMids, fetchClearinghouseState, fetchFillsWindow, fetchFrontendOpenOrders } from "./hyperliquid";
import { asInsert, oneAtATime } from "./venue-sync";
import { guardStops } from "./stop-guard";
import { alertProgress } from "./progress-alert";
import { currentStop } from "@shared/stops";
import { findClaim } from "@shared/claim";
import { applySnapshot, newTag, noteFullRead, reconcileOne, refOf, restingOnStream, type PassMode } from "./terminal";
import { said as saidIn } from "./words";

/** How far back the fills are read to find a position's opening. Binance serves seven days of userTrades. */
const WINDOW_MS = 7 * 24 * 60 * 60_000;
const ZERO = 1e-9;

export interface TrackSummary {
  account: string;
  venue: "binance" | "hyperliquid";
  opened: number[];
  read: number;
  /** Round trips that opened and closed while nothing was watching, written whole on this pass. */
  caughtUp: number[];
  error?: string;
}

/**
 * How often a Hyperliquid account's "read through" mark is written when
 * nothing has happened on it. The pass runs every twenty seconds and used to
 * write the mark every time: some four thousand writes a day for a wallet
 * that had not traded. The mark only has to be recent enough that the next
 * pass's look back (it starts two minutes before the mark) is short, and an
 * older mark only makes that look back longer, never shorter: nothing is
 * missed by writing it less.
 */
const TRACKED_THROUGH_EVERY_MS = 5 * 60_000;

/** How far back a pass looks for fills before its own start, so a round trip that straddles it is read whole. */
const CATCHUP_SLACK_MS = 6 * 60 * 60_000;

const said = (err: unknown) => saidIn(err, 300);

/** One person's watched accounts, read under the same lock as their terminal pass. */
export async function trackUser(userId: number): Promise<TrackSummary[]> {
  const s = storageFor(userId);
  const accounts = (await s.listAccountSettings()).filter((a) => a.track);
  if (accounts.length === 0) return [];
  return oneAtATime(`terminal:${userId}`, async () => {
    const out: TrackSummary[] = [];
    for (const a of accounts) out.push(await trackAccount(s, a));
    return out;
  });
}

/** The last thing said about each account, so a venue that is down is logged once, not every pass. */
const lastSaid = new Map<string, string>();

/**
 * Every watched account of everyone, for the server's watch. A light pass
 * leaves a Binance account alone while its user-data stream is open and a
 * full read is recent — the stream says when something happens, and the
 * read it triggers is full. Hyperliquid has no stream here and is read each
 * time; its public API has no ban to spend.
 */
export async function trackEverywhere(mode: PassMode = "full"): Promise<void> {
  const byUser = new Map<number, AccountSettings[]>();
  for (const a of await trackedAccountsEverywhere()) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), a]);
  for (const [userId, accounts] of Array.from(byUser.entries())) {
    const s = storageFor(userId);
    await oneAtATime(`terminal:${userId}`, async () => {
      for (const a of accounts) {
        if (mode === "light" && !a.wallet && restingOnStream(userId, a, "tracker")) continue;
        const r = await trackAccount(s, a);
        const key = `${userId}:${a.name}`;
        if (r.error) {
          if (lastSaid.get(key) !== r.error) console.error(`[tracker] ${a.name}: ${r.error}`);
          lastSaid.set(key, r.error);
        } else if (lastSaid.has(key)) {
          console.error(`[tracker] ${a.name}: reading again`);
          lastSaid.delete(key);
        }
      }
    });
  }
}

/** One account, one pass: new positions adopted, tracked trades read back. */
export async function trackAccount(s: DatabaseStorage, acct: AccountSettings): Promise<TrackSummary> {
  if (acct.wallet) return trackHyperliquid(s, acct).catch((err) => ({ account: acct.name, venue: "hyperliquid" as const, opened: [], read: 0, caughtUp: [], error: said(err) }));
  if (acct.relayToken || (acct.binanceKey && acct.binanceSecret)) return trackBinance(s, acct).catch((err) => ({ account: acct.name, venue: "binance" as const, opened: [], read: 0, caughtUp: [], error: said(err) }));
  return { account: acct.name, venue: "binance", opened: [], read: 0, caughtUp: [], error: "No key, relay or wallet on the account." };
}

/** This account's tracked trades still on. */
async function trackedOpen(s: DatabaseStorage, account: string): Promise<{ t: TradeWithTags; ref: TerminalRef }[]> {
  return (await s.listTerminalOpen())
    .map((t) => ({ t, ref: parseTerminalRef(t.terminal)! }))
    .filter((x) => x.ref?.tracked && x.ref.account === account && x.t.status === "open");
}

/* ------------------------------- the opening ------------------------------- */

interface Opening {
  venue: "binance" | "hyperliquid";
  env: "live" | "testnet";
  account: string;
  /** The venue's symbol ("BTCUSDT", "kPEPE") and the journal's ("BTC", "KPEPE"). */
  symbol: string;
  journalSymbol: string;
  /** The book, when the symbol alone cannot say: a Hyperliquid builder coin ("hyperliquid:xyz:XYZ100"). */
  pricePair?: string | null;
  positionSide: "LONG" | "SHORT";
  size: number;
  entryPrice: number;
  entryTime: number;
  entryOrderId: number | null;
  addOrderIds: number[];
  /** Whether the entry order rested or crossed, from its fills; null when they do not say. */
  entryType?: EntryType | null;
  leverage: number;
  externalId: string | null;
  brackets: Brackets;
  /**
   * The stop and target the position had first, read off the venue's order
   * history when the tracker meets a position after they were moved: the
   * idea is the first stop, and the change to the one resting now goes on
   * the record as a move dated by the venue.
   */
  first?: FirstBrackets | null;
  paper: boolean;
}

export interface FirstBrackets {
  stop: number | null;
  stopAt: number | null;
  targets: number[];
  targetsAt: number | null;
  /** When the stop resting now was placed — the date of the move, if it is a move. */
  stopNowAt: number | null;
  targetNowAt: number | null;
}

/**
 * The first stop and target a position had, from every close-side
 * conditional order on the symbol since just before the entry: the
 * earliest stop placed, and the targets placed in the same breath as the
 * earliest target. The order resting now carries the time it was placed,
 * which dates the move. A history that has no earlier order than the
 * resting ones says nothing new.
 */
export function firstBrackets(
  history: { orderId: number; side: string; positionSide: string; type: string; stopPrice: number | null; price: number | null; time: number; status: string }[],
  side: "LONG" | "SHORT",
  entryTime: number,
  now: Brackets,
): FirstBrackets | null {
  const closeSide = side === "LONG" ? "SELL" : "BUY";
  const since = entryTime - 5 * 60_000;
  const mine = history
    .filter((o) => (o.positionSide === side || o.positionSide === "BOTH") && o.side === closeSide && o.time >= since && !/REJECTED|EXPIRED/.test(o.status))
    .sort((a, b) => a.time - b.time);
  const stops = mine.filter((o) => /STOP/.test(o.type) && !/TAKE_PROFIT/.test(o.type) && o.stopPrice != null);
  const targets = mine.filter((o) => (/TAKE_PROFIT/.test(o.type) && o.stopPrice != null) || (o.type === "LIMIT" && o.price != null));
  // The earliest order being the one resting now: nothing to learn — the idea is what rests.
  const firstStop = stops[0] && stops[0].orderId !== now.stopId ? stops[0] : null;
  const firstTarget = targets[0] && !now.targetIds.includes(targets[0].orderId) ? targets[0] : null;
  const batch = firstTarget ? targets.filter((o) => Math.abs(o.time - firstTarget.time) <= 10_000) : [];
  const prices = batch.map((o) => (o.stopPrice ?? o.price)!).sort((a, b) => (side === "LONG" ? a - b : b - a));
  const stopNow = now.stopId != null ? stops.find((o) => o.orderId === now.stopId) ?? null : null;
  const targetNow = now.targetIds.length ? targets.find((o) => o.orderId === now.targetIds[0]) ?? null : null;
  if (!firstStop && !firstTarget) return null;
  return {
    stop: firstStop?.stopPrice ?? null,
    stopAt: firstStop?.time ?? null,
    targets: prices,
    targetsAt: firstTarget?.time ?? null,
    stopNowAt: stopNow?.time ?? null,
    targetNowAt: targetNow?.time ?? null,
  };
}

/**
 * The idea as the first brackets say it, and the moves from there to what
 * rests now — what a trade met after its stop was moved carries.
 */
function ideaFromFirst(o: Opening): { stop: number | null; targets: number[]; moves: TerminalMove[] } {
  const f = o.first;
  const near = (a: number | null, b: number | null) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= Math.abs(b) * 1e-9);
  if (!f) return { stop: o.brackets.stopPrice, targets: o.brackets.targetPrices, moves: [] };
  const stop = f.stop ?? o.brackets.stopPrice;
  const targets = f.targets.length ? f.targets : o.brackets.targetPrices;
  const moves: TerminalMove[] = [];
  if (f.stop != null && !near(stop, o.brackets.stopPrice)) moves.push({ at: new Date(f.stopNowAt ?? Date.now()).toISOString(), kind: "stop", from: stop, to: o.brackets.stopPrice, mark: null, r: null });
  const t0 = targets[0] ?? null;
  const t1 = o.brackets.targetPrices[0] ?? null;
  if (f.targets.length && !near(t0, t1)) moves.push({ at: new Date(f.targetNowAt ?? Date.now()).toISOString(), kind: "target", from: t0, to: t1, mark: null, r: null });
  moves.sort((a, b) => a.at.localeCompare(b.at));
  return { stop, targets, moves };
}

/** A trade written for a position the journal did not have, as the tracker first sees it. */
async function openTracked(s: DatabaseStorage, o: Opening): Promise<TradeWithTags> {
  const at = new Date(o.entryTime).toISOString();
  const read = ideaFromFirst(o);
  /*
   * A stop already through the entry when the position is first met (moved
   * to breakeven and beyond before anything was watching) is not the risk
   * the trade was taken with: as the 1R it made a trade stopped there read
   * as +20R. It is seen and followed, and the trade's risk stays unknown.
   */
  const first = stopIsRisk(o.positionSide === "LONG" ? "long" : "short", o.entryPrice, read.stop) ? read : { ...read, stop: null, moves: read.moves.filter((m) => m.kind !== "stop") };
  const ref: TerminalRef = {
    venue: o.venue,
    env: o.env,
    account: o.account,
    symbol: o.symbol,
    positionSide: o.positionSide,
    tag: newTag().replace(/^edg-/, "trk-"),
    leverage: o.leverage || 1,
    qty: o.size,
    entryOrderId: o.entryOrderId,
    stopOrderId: o.brackets.stopId,
    targetOrderIds: o.brackets.targetIds,
    closeOrderIds: [],
    addOrderIds: o.addOrderIds,
    tracked: true,
    unprotected: o.brackets.stopId == null,
    idea: {
      entry: o.entryPrice,
      stop: first.stop,
      targets: first.targets,
      qty: o.size,
      riskDollars: first.stop != null ? Math.abs(o.entryPrice - first.stop) * o.size : null,
      at,
    },
    seen: { stop: o.brackets.stopPrice, targets: o.brackets.targetPrices },
    ...(first.moves.length ? { moves: first.moves } : {}),
    ...(o.first ? { historyChecked: true } : {}),
  };
  const trade = await s.createTrade({
    symbol: o.journalSymbol,
    pricePair: o.pricePair ?? null,
    direction: o.positionSide === "LONG" ? "long" : "short",
    size: o.size,
    sizeUnit: "base",
    pointValue: 1,
    entryPrice: o.entryPrice,
    initialStop: first.stop,
    initialTarget: first.targets[0] ?? null,
    extraTargets: first.targets.length > 1 ? JSON.stringify(first.targets.slice(1)) : null,
    entryTime: at,
    status: "open",
    account: o.account,
    riskAmount: ref.idea!.riskDollars,
    externalId: o.externalId,
    entryType: o.entryType ?? null,
    terminal: formatTerminalRef(ref),
    paper: o.paper,
  } as any);
  await s.logTerminal({
    at: new Date().toISOString(),
    account: o.account,
    action: "track-open",
    tradeId: trade.id,
    request: JSON.stringify({ venue: o.venue, symbol: o.symbol, positionSide: o.positionSide, size: o.size, entryPrice: o.entryPrice, from: o.externalId ? "fills" : "position" }),
    response: JSON.stringify({ tradeId: trade.id, stop: o.brackets.stopPrice, targets: o.brackets.targetPrices }),
    ok: true,
  });
  return trade;
}

/**
 * The trade a person logged by hand for this position, if there is one.
 *
 * Logged on the entry card before the tracker saw the position, it has no
 * venue id, so looking it up by id found nothing and a second trade was
 * written beside it: the tracked one followed the venue and closed, the hand
 * one stayed open for good, and the day counted the loss twice. It is found
 * the way the sync finds one (shared/claim.ts): same symbol and direction,
 * entered within two hours, the price or the size agreeing. On this account,
 * or on none, since the entry card does not always say which.
 */
async function handLogged(s: DatabaseStorage, o: Opening, heldSize: number): Promise<TradeWithTags | null> {
  const candidates = (await s.listTrades()).filter(
    (t) => t.status === "open" && !t.externalId && !parseTerminalRef(t.terminal) && (!t.account || t.account === o.account),
  );
  if (!candidates.length) return null;
  return findClaim(
    {
      symbol: o.journalSymbol,
      direction: o.positionSide === "LONG" ? "long" : "short",
      entryTime: o.entryTime,
      entryPrice: o.entryPrice,
      size: heldSize,
      status: "open",
      exitTime: null,
      closedPnl: 0,
    },
    candidates,
    (x) => x.toUpperCase(),
  );
}

/** The trade for this position: one already written by the sync or by hand, taken under watch, or a new one. */
async function trackPosition(s: DatabaseStorage, o: Opening, heldSize: number): Promise<TradeWithTags> {
  const existing = o.externalId ? await s.tradeByExternalId(o.externalId) : undefined;
  if (existing) return parseTerminalRef(existing.terminal) ? existing : adoptExisting(s, existing, o);
  const hand = await handLogged(s, o, heldSize);
  if (hand) {
    // Claimed as the sync claims: the venue's id on it, and the account and book where it said none.
    const stamped =
      (await s.updateTrade(hand.id, {
        externalId: o.externalId,
        claimedAt: new Date().toISOString(),
        /*
         * The time it filled, where the fills say it: a person logs when they
         * get to it, and the read-back takes the fills from the entry on, so
         * an entry typed a minute late hid the opening fill and the trade
         * never saw itself go flat.
         */
        ...(o.externalId ? { entryTime: new Date(o.entryTime).toISOString() } : {}),
        ...(hand.account ? {} : { account: o.account }),
        ...(!hand.pricePair && o.pricePair ? { pricePair: o.pricePair } : {}),
      } as any)) ?? hand;
    return adoptExisting(s, stamped, o);
  }
  return openTracked(s, o);
}

/** A sync-written or hand-logged trade for the same position, taken under watch instead of written twice. */
async function adoptExisting(s: DatabaseStorage, tIn: TradeWithTags, o: Opening): Promise<TradeWithTags> {
  /*
   * A trade logged in dollars ("$5,000 of BTC") is put in coins before it is
   * followed: the venue speaks in coins, and its sizes written into a trade
   * still marked as dollars made 0.05 BTC read as five cents' worth.
   */
  let t = tIn;
  if (t.sizeUnit === "quote" && t.entryPrice > 0) {
    await s.sizeInCoins(t.id);
    t = (await s.getTrade(t.id)) ?? t;
  }
  const first = ideaFromFirst(o);
  const ref: TerminalRef = {
    venue: o.venue,
    env: o.env,
    account: o.account,
    symbol: o.symbol,
    positionSide: o.positionSide,
    tag: newTag().replace(/^edg-/, "trk-"),
    leverage: o.leverage || 1,
    qty: t.size,
    entryOrderId: o.entryOrderId,
    stopOrderId: o.brackets.stopId,
    targetOrderIds: o.brackets.targetIds,
    closeOrderIds: [],
    addOrderIds: o.addOrderIds,
    tracked: true,
    unprotected: o.brackets.stopId == null,
    idea: { entry: t.entryPrice, stop: t.initialStop ?? first.stop, targets: t.initialTarget != null ? [t.initialTarget] : first.targets, qty: t.size, riskDollars: t.riskAmount ?? null, at: t.entryTime },
    seen: { stop: o.brackets.stopPrice, targets: o.brackets.targetPrices },
    ...(t.initialStop == null && first.moves.length ? { moves: first.moves } : {}),
    ...(o.first ? { historyChecked: true } : {}),
  };
  // The brackets the position first had stand in for a stop and a target the trade never had.
  const levels: Record<string, unknown> = {};
  if (t.initialStop == null && first.stop != null) {
    levels.initialStop = first.stop;
    if (t.riskAmount == null) levels.riskAmount = Math.abs(t.entryPrice - first.stop) * t.size;
  }
  if (t.initialTarget == null && first.targets.length) levels.initialTarget = first.targets[0];
  const after = await s.updateTrade(t.id, { ...levels, terminal: formatTerminalRef(ref), status: "open", exitPrice: null, exitTime: null } as any);
  await s.logTerminal({ at: new Date().toISOString(), account: o.account, action: "track-adopt", tradeId: t.id, request: JSON.stringify({ venue: o.venue, symbol: o.symbol }), response: null, ok: true });
  return after ?? t;
}

/* -------------------------------- Binance -------------------------------- */

/**
 * A trade tracked before the order history was read: the stop it had
 * first is looked up once. When the history names an earlier stop than the
 * idea has and nothing on the record says the stop ever moved, the idea
 * takes the first stop and the change to the one seen now goes on the
 * record as a move. A trade whose moves already tell the story is left as
 * it is. Either way the flag goes on, so this is one read per trade.
 */
async function repairFirst(s: DatabaseStorage, v: Venue, have: { t: TradeWithTags; ref: TerminalRef }, side: "LONG" | "SHORT"): Promise<void> {
  const { orderHistory } = await import("./binance-trade");
  const { t, ref } = have;
  const entryTime = new Date(t.entryTime).getTime();
  const seen: Brackets = { stopId: ref.stopOrderId, stopPrice: ref.seen?.stop ?? t.initialStop ?? null, targetIds: ref.targetOrderIds, targetPrices: ref.seen?.targets ?? [] };
  let first: FirstBrackets | null;
  try {
    first = firstBrackets(await orderHistory(v, ref.symbol, entryTime - 5 * 60_000), side, entryTime, seen);
  } catch {
    return; // asked again next pass
  }
  const near = (a: number | null, b: number | null) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= Math.abs(b) * 1e-9);
  const moves = ref.moves ?? [];
  const next: TerminalRef = { ...ref, historyChecked: true };
  const patch: Record<string, unknown> = {};
  const idea = ref.idea ? { ...ref.idea } : null;
  if (idea && first?.stop != null && !near(first.stop, idea.stop) && !moves.some((m) => m.kind === "stop")) {
    const move: TerminalMove = { at: new Date(first.stopNowAt ?? Date.now()).toISOString(), kind: "stop", from: first.stop, to: seen.stopPrice, mark: null, r: null };
    next.moves = [...moves, move].sort((a, b) => a.at.localeCompare(b.at));
    idea.stop = first.stop;
    idea.riskDollars = Math.abs(t.entryPrice - first.stop) * t.size;
    patch.initialStop = first.stop;
    patch.riskAmount = idea.riskDollars;
  }
  if (idea && first && first.targets.length && !near(first.targets[0], idea.targets[0] ?? null) && !(next.moves ?? moves).some((m) => m.kind === "target")) {
    const move: TerminalMove = { at: new Date(first.targetNowAt ?? Date.now()).toISOString(), kind: "target", from: first.targets[0], to: seen.targetPrices[0] ?? null, mark: null, r: null };
    next.moves = [...(next.moves ?? moves), move].sort((a, b) => a.at.localeCompare(b.at));
    idea.targets = first.targets;
    patch.initialTarget = first.targets[0];
    patch.extraTargets = first.targets.length > 1 ? JSON.stringify(first.targets.slice(1)) : null;
  }
  if (idea) next.idea = idea;
  const after = await s.updateTrade(t.id, { ...patch, terminal: formatTerminalRef(next) } as any);
  if (after) {
    have.t = after;
    have.ref = next;
  }
}

const readCreds = (a: AccountSettings): { creds: Creds; env: BinanceEnv } | null => {
  const creds = credsFor(a, open);
  if (!creds) return null;
  return { creds, env: a.binanceEnv === "testnet" ? "testnet" : "live" };
};

/**
 * A position side's fills, as the position reader wants them: opening fills
 * add, closing fills take away, the running size before each one noted.
 * Only trusted when the running size lands on what the venue holds now —
 * otherwise the position began before the window, and its entry is not in
 * the record.
 */
function sideFills(rows: BinanceUserTrade[], symbol: string, side: "LONG" | "SHORT", heldNow: number): HlFill[] | null {
  const openSide = side === "LONG" ? "BUY" : "SELL";
  const mine = rows
    .filter((r) => r.symbol === symbol && (r.positionSide === side || r.positionSide === "BOTH"))
    .sort((a, b) => a.time - b.time || a.id - b.id);
  let pos = 0;
  const out: HlFill[] = [];
  for (const r of mine) {
    const sign = side === "LONG" ? 1 : -1;
    out.push({
      coin: symbol,
      px: r.price,
      sz: r.qty,
      side: r.side === "BUY" ? "B" : "A",
      time: r.time,
      startPosition: pos * sign,
      dir: "",
      closedPnl: r.realizedPnl,
      fee: USD_COMMISSION.has(r.commissionAsset) ? r.commission : Number.NaN,
      tid: r.id,
      oid: r.orderId,
      maker: r.maker ?? null,
    });
    pos += r.side === openSide ? r.qty : -r.qty;
  }
  return Math.abs(pos - heldNow) <= Math.max(ZERO, heldNow * 1e-6) ? out : null;
}

/**
 * The entry as the opening fills say it: every leg of the entry ORDER — a
 * market order sweeping two levels fills twice under one id — summed and
 * averaged, and the opening orders beyond it as adds. Without the fills,
 * the position itself.
 */
function entryOf(
  open: HlTrade | null,
  orderOf: (tid: number) => number | null,
  fallback: { size: number; price: number; time: number },
): { size: number; entryPrice: number; entryTime: number; entryOrderId: number | null; addOrderIds: number[]; entryType: EntryType | null } {
  if (!open || open.opens.length === 0) return { size: fallback.size, entryPrice: fallback.price, entryTime: fallback.time, entryOrderId: null, addOrderIds: [], entryType: null };
  const entryOrderId = orderOf(open.opens[0].tid);
  const legs = entryOrderId != null ? open.opens.filter((l) => orderOf(l.tid) === entryOrderId) : [open.opens[0]];
  const size = legs.reduce((s, l) => s + l.sz, 0);
  const entryPrice = legs.reduce((s, l) => s + l.px * l.sz, 0) / size;
  const addOrderIds = Array.from(new Set(open.opens.map((l) => orderOf(l.tid)).filter((x): x is number => x != null && x !== entryOrderId)));
  // Whether the entry order rested or crossed, from its own fills.
  return { size, entryPrice, entryTime: open.entryTime, entryOrderId, addOrderIds, entryType: entryTypeOf(legs.map((l) => ({ sz: l.sz, maker: l.maker }))) };
}

/**
 * A round trip that opened and closed while nothing was watching, written
 * whole: the entry, the takes and adds as the fills say them, the exit. No
 * moves — nothing saw the stop move — and the reason is "other", as a
 * synced trade's is. Found by external id, so a pass that reads the same
 * fills twice writes it once.
 */
async function catchUp(
  s: DatabaseStorage,
  acct: AccountSettings,
  venue: "binance" | "hyperliquid",
  env: "live" | "testnet",
  round: HlTrade,
  symbol: string,
  journalSymbol: string,
  pricePair: string | null = null,
): Promise<number | null> {
  if (round.status !== "closed" || !round.externalId) return null;
  if (await s.tradeByExternalId(round.externalId)) return null;
  const ref: TerminalRef = {
    venue,
    env,
    account: acct.name,
    symbol,
    positionSide: round.direction === "short" ? "SHORT" : "LONG",
    tag: newTag().replace(/^edg-/, "trk-"),
    leverage: 1,
    qty: round.size,
    entryOrderId: null,
    stopOrderId: null,
    targetOrderIds: [],
    closeOrderIds: [],
    addOrderIds: [],
    tracked: true,
    idea: { entry: round.entryPrice, stop: null, targets: [], qty: round.size, riskDollars: null, at: new Date(round.entryTime).toISOString() },
  };
  // As the live read-back writes a trade: the takes before the last in the ledger, the exit the last leg out.
  const last = round.closes[round.closes.length - 1];
  const trade = await s.createTrade({
    ...asInsert(round, acct.name, { initialStop: null, initialTarget: null }, journalSymbol, pricePair),
    ...(last ? { exitPrice: last.px, exitTime: new Date(last.time).toISOString() } : {}),
    // The first leg in is the entry and the rest are adds in the ledger below: the round's whole size here as well counted every add twice.
    ...(round.opens[0] ? { size: round.opens[0].sz, entryPrice: round.opens[0].px } : {}),
    terminal: formatTerminalRef(ref),
    paper: env === "testnet",
  } as any);
  // The legs beyond the first in and the last out, in the ledger.
  for (const leg of round.opens.slice(1)) await s.addFill(trade.id, { kind: "add", price: leg.px, size: leg.sz, time: new Date(leg.time).toISOString(), note: addNote(leg.tid) });
  for (const leg of round.closes.slice(0, -1)) await s.addFill(trade.id, { kind: "partial", price: leg.px, size: leg.sz, time: new Date(leg.time).toISOString(), note: partialNote(leg.tid) });
  await s.logTerminal({
    at: new Date().toISOString(),
    account: acct.name,
    action: "track-catchup",
    tradeId: trade.id,
    request: JSON.stringify({ venue, symbol, size: round.size, entryTime: round.entryTime, exitTime: round.exitTime }),
    response: JSON.stringify({ tradeId: trade.id }),
    ok: true,
  });
  return trade.id;
}

/** The open position from a side's fills, when the window reaches its opening. */
function openFrom(fills: HlFill[] | null, venue: string): HlTrade | null {
  if (!fills || fills.length === 0) return null;
  return tradesFromFills(fills, venue).trades.find((t) => t.status === "open") ?? null;
}

function bracketsOnBinance(
  orders: { orderId: number; side: string; positionSide: string; type: string; stopPrice: number | null; price: number | null; time: number }[],
  side: "LONG" | "SHORT",
): Brackets {
  const closeSide = side === "LONG" ? "SELL" : "BUY";
  const mine = orders.filter((o) => (o.positionSide === side || o.positionSide === "BOTH") && o.side === closeSide);
  const stop = mine.filter((o) => /STOP/.test(o.type) && o.stopPrice != null).sort((a, b) => b.time - a.time)[0] ?? null;
  const targets = mine
    .filter((o) => (/TAKE_PROFIT/.test(o.type) && o.stopPrice != null) || (o.type === "LIMIT" && o.price != null))
    .map((o) => ({ id: o.orderId, price: (o.stopPrice ?? o.price)! }))
    .sort((a, b) => (side === "LONG" ? a.price - b.price : b.price - a.price));
  return { stopId: stop?.orderId ?? null, stopPrice: stop?.stopPrice ?? null, targetIds: targets.map((x) => x.id), targetPrices: targets.map((x) => x.price) };
}

async function trackBinance(s: DatabaseStorage, acct: AccountSettings): Promise<TrackSummary> {
  const out: TrackSummary = { account: acct.name, venue: "binance", opened: [], read: 0, caughtUp: [] };
  if (acct.relayToken && !relayConnected(acct.userId, acct.name)) return { ...out, error: "The relay is not connected. Start it on your machine." };
  const rc = readCreds(acct);
  if (!rc) return { ...out, error: "The stored key could not be opened — the server's SESSION_SECRET has changed since it was saved (a new server, say). Enter the key again in Settings." };
  const v: Venue = { creds: rc.creds, env: rc.env };
  const { openOrders, orderHistory } = await import("./binance-trade");
  const held = (await positions(v)).filter((p) => p.positionSide === "LONG" || p.positionSide === "SHORT" || p.positionSide === "BOTH");
  const tracked = await trackedOpen(s, acct.name);
  const now = Date.now();

  for (const p of held) {
    const side: "LONG" | "SHORT" = p.positionSide === "BOTH" ? (p.amt > 0 ? "LONG" : "SHORT") : p.positionSide;
    const have = tracked.find((x) => x.ref.symbol === p.symbol && x.ref.positionSide === side);
    if (have) {
      if (!have.ref.historyChecked && (have.ref.stopOrderId != null || have.ref.targetOrderIds.length)) await repairFirst(s, v, have, side);
      continue;
    }
    const rows = await fillsSince(v, p.symbol, now - WINDOW_MS);
    const fromFills = openFrom(sideFills(rows, p.symbol, side, Math.abs(p.amt)), "binance");
    const resting = await openOrders(v, p.symbol);
    const brackets = bracketsOnBinance(resting, side);
    const rules = await rulesFor(v.env, p.symbol).catch(() => null);
    const entry = entryOf(fromFills, (tid) => rows.find((r) => r.id === tid)?.orderId ?? null, { size: Math.abs(p.amt), price: p.entryPrice, time: now });
    // The stop it had first, if the one resting is not it: the venue's order history since the entry.
    const first =
      brackets.stopId != null || brackets.targetIds.length
        ? await orderHistory(v, p.symbol, entry.entryTime - 5 * 60_000)
            .then((h) => firstBrackets(h, side, entry.entryTime, brackets))
            .catch(() => null)
        : null;
    const opening: Opening = {
      venue: "binance",
      env: v.env,
      account: acct.name,
      symbol: p.symbol,
      journalSymbol: rules?.baseAsset ?? p.symbol.replace(/USDT$|USDC$|BUSD$|FDUSD$/, ""),
      positionSide: side,
      ...entry,
      leverage: p.leverage,
      externalId: fromFills ? fromFills.externalId : null,
      brackets,
      first,
      paper: v.env === "testnet",
    };
    // The same position already written by the sync or by hand: taken under watch, not written twice.
    const made = await trackPosition(s, opening, Math.abs(p.amt));
    out.opened.push(made.id);
    tracked.push({ t: made, ref: refOf(made) });
  }

  /*
   * What closed while nothing was watching. From where the last pass left
   * off — never from before tracking was turned on — the symbols with
   * realised P&L since then are read side by side, and a round trip that
   * is not in the journal is written whole. A symbol with a tracked trade
   * on is left to the read-back above, which owns its closes.
   */
  if (acct.trackedThrough) {
    const since = new Date(acct.trackedThrough).getTime() - 2 * 60_000;
    const symbols = await fetchClosedSymbols(rc.creds, since, now, futuresBase(v.env)).catch(() => [] as string[]);
    for (const symbol of symbols) {
      if (tracked.some((x) => x.ref.symbol === symbol)) continue;
      const rows = await fillsSince(v, symbol, since - CATCHUP_SLACK_MS).catch(() => [] as BinanceUserTrade[]);
      if (rows.length === 0) continue;
      const rules = await rulesFor(v.env, symbol).catch(() => null);
      const journalSymbol = rules?.baseAsset ?? symbol.replace(/USDT$|USDC$|BUSD$|FDUSD$/, "");
      for (const side of ["LONG", "SHORT"] as const) {
        const heldNow = Math.abs(held.find((p) => p.symbol === symbol && (p.positionSide === side || (p.positionSide === "BOTH" && (p.amt > 0) === (side === "LONG"))))?.amt ?? 0);
        const fills = sideFills(rows, symbol, side, heldNow);
        if (!fills) continue;
        for (const round of tradesFromFills(fills, "binance").trades) {
          if (round.exitTime == null || round.exitTime < since) continue;
          const id = await catchUp(s, acct, "binance", v.env, round, symbol, journalSymbol);
          if (id != null) out.caughtUp.push(id);
        }
      }
    }
  }

  for (const { t } of tracked) {
    await reconcileOne(s, t, { venue: v, acct });
    out.read += 1;
  }
  noteFullRead(acct.userId, acct.name, "tracker");
  await setTrackedThrough(acct.id, new Date(now).toISOString());
  return out;
}

/* ------------------------------ Hyperliquid ------------------------------ */

const isHlStop = (o: HlOpenOrder) => o.isTrigger && o.triggerPx != null && o.orderType.toLowerCase().includes("stop");
const isWhole = (o: HlOpenOrder, size: number) => o.isPositionTpsl || !(o.sz > 0) || o.sz >= size * (1 - 1e-6);

/** What of a position its resting stops close: all of it, by one order or by several that add up, a part, or nothing. */
export function stopCover(orders: HlOpenOrder[], coin: string, long: boolean, size: number): "whole" | "part" | "none" {
  const stops = orders.filter((o) => o.coin === coin && o.side === (long ? "A" : "B") && isHlStop(o));
  if (!stops.length) return "none";
  return stops.some((o) => isWhole(o, size)) || stops.reduce((sum, o) => sum + o.sz, 0) >= size * (1 - 1e-6) ? "whole" : "part";
}

function bracketsOnHl(orders: HlOpenOrder[], coin: string, long: boolean, size?: number): Brackets {
  const closeSide = long ? "A" : "B";
  const mine = orders.filter((o) => o.coin === coin && o.side === closeSide);
  const type = (o: HlOpenOrder) => o.orderType.toLowerCase();
  // The stop on the whole position, newest first; a partial stop (a share kept tight while the rest trails) is not the trade's stop.
  const whole = (o: HlOpenOrder) => size == null || isWhole(o, size);
  const stops = mine.filter(isHlStop).sort((a, b) => Number(whole(b)) - Number(whole(a)) || b.timestamp - a.timestamp);
  const stop = stops[0] ?? null;
  const targets = mine
    .filter((o) => (o.isTrigger && o.triggerPx != null && type(o).includes("take profit")) || (!o.isTrigger && o.reduceOnly && o.limitPx != null))
    .map((o) => ({ id: o.oid, price: (o.isTrigger ? o.triggerPx : o.limitPx)! }))
    .sort((a, b) => (long ? a.price - b.price : b.price - a.price));
  return { stopId: stop?.oid ?? null, stopPrice: stop?.triggerPx ?? null, targetIds: targets.map((x) => x.id), targetPrices: targets.map((x) => x.price) };
}

/**
 * A Hyperliquid coin as the journal writes it: a builder-book coin
 * ("xyz:XYZ100") under its own name, with the book it trades on as the price
 * pair — as the Hyperliquid sync writes it, so the two find the same trade.
 */
function hlNames(coin: string): { journalSymbol: string; pricePair: string | null } {
  const { dex, coin: name } = splitHlAsset(coin);
  return {
    journalSymbol: name.toUpperCase(),
    pricePair: dex ? formatPricePair({ venue: "hyperliquid", market: "futures", symbol: coin }) : null,
  };
}

/**
 * A trade the tracker met as a position, before the venue had its opening
 * fills on record, and the fills have since arrived.
 *
 * It was written from the position: the size held, the time it was seen, no
 * entry order. Read back like that, the opening fill counted as an add on top
 * of a size that already held it, so the trade stood at twice the position,
 * its P&L doubled, and the close took off half and left it open; or, the
 * opening being before the time it was seen, the close was read as nothing at
 * all. So once the fills hold the round trip the position belongs to, the
 * entry is taken from them: the entry order and its legs, the adds beyond it,
 * the time and price it filled, the venue's id. What the read-back already
 * wrote into the ledger from those fills comes out, and the pass rewrites it
 * on the right footing.
 */
async function learnEntry(
  s: DatabaseStorage,
  t: TradeWithTags,
  ref: TerminalRef,
  fills: HlFill[],
): Promise<{ t: TradeWithTags; ref: TerminalRef } | null> {
  const seenAt = new Date(t.entryTime).getTime();
  const dir = ref.positionSide === "LONG" ? "long" : "short";
  const coinFills = fills.filter((f) => f.coin === ref.symbol);
  const round = tradesFromFills(coinFills, "hl")
    .trades.filter((r) => r.direction === dir && r.entryTime <= seenAt + 5_000 && (r.exitTime == null || r.exitTime >= seenAt - 5_000))
    .pop();
  if (!round) return null;
  const entry = entryOf(round, (tid) => coinFills.find((f) => f.tid === tid)?.oid || null, { size: t.size, price: t.entryPrice, time: seenAt });
  if (entry.entryOrderId == null) return null;
  const mine = new Set([...round.opens, ...round.closes].map((l) => l.tid));
  for (const f of t.fills ?? []) {
    const m = /^terminal · (fill|add) (\d+)$/.exec(f.note ?? "");
    if (m && mine.has(Number(m[2]))) await s.deleteFill(f.id);
  }
  const nextRef: TerminalRef = {
    ...ref,
    entryOrderId: entry.entryOrderId,
    addOrderIds: Array.from(new Set([...(ref.addOrderIds ?? []), ...entry.addOrderIds])),
    qty: entry.size,
    ...(ref.idea ? { idea: { ...ref.idea, entry: entry.entryPrice, qty: entry.size, at: new Date(entry.entryTime).toISOString() } } : {}),
  };
  const idFree = !t.externalId && round.externalId && !(await s.tradeByExternalId(round.externalId));
  const after = await s.updateTrade(t.id, {
    entryTime: new Date(entry.entryTime).toISOString(),
    entryPrice: entry.entryPrice,
    size: entry.size,
    ...(idFree ? { externalId: round.externalId } : {}),
    ...(t.entryType == null && entry.entryType ? { entryType: entry.entryType } : {}),
    terminal: formatTerminalRef(nextRef),
  } as any);
  const fresh = (await s.getTrade(t.id)) ?? after ?? t;
  return { t: fresh as TradeWithTags, ref: nextRef };
}

/**
 * A price for every coin the pass needs one for: what is held, and what is
 * tracked. A held position carries its mark (the price its stops trigger
 * on), so a pass that holds what it tracks asks nothing more; only a coin
 * without a position — a tracked trade whose position just went — is priced
 * from the venue's mids, which are shared with every other reader
 * (fetchAllMids). The pass used to read every mid on the venue, and every
 * builder book's, three times a minute.
 */
export async function passMids(held: Pick<HlPosition, "coin" | "markPx">[], trackedCoins: string[]): Promise<Record<string, number>> {
  const mids: Record<string, number> = {};
  for (const p of held) if (p.markPx != null && Number.isFinite(p.markPx) && p.markPx > 0) mids[p.coin] = p.markPx;
  const missing = Array.from(new Set([...held.map((p) => p.coin), ...trackedCoins])).filter((c) => !(c in mids));
  for (const dex of Array.from(new Set(missing.map((c) => splitHlAsset(c).dex ?? "")))) {
    const book = await fetchAllMids(dex || undefined).catch(() => ({}) as Record<string, number>);
    for (const c of missing) if (Number.isFinite(book[c]) && !(c in mids)) mids[c] = book[c];
  }
  return mids;
}

async function trackHyperliquid(s: DatabaseStorage, acct: AccountSettings): Promise<TrackSummary> {
  const out: TrackSummary = { account: acct.name, venue: "hyperliquid", opened: [], read: 0, caughtUp: [] };
  const address = acct.wallet!;
  const now = Date.now();
  const [mainHeld, mainOrders, fills, tracked] = await Promise.all([
    fetchClearinghouseState(address),
    fetchFrontendOpenOrders(address),
    // Read whole once, then only what is new since the last pass (see fetchFillsWindow).
    fetchFillsWindow(address, now - WINDOW_MS, now),
    trackedOpen(s, acct.name),
  ]);
  /*
   * The builder books (HIP-3: "xyz" and the like). The venue answers for its
   * own book unless one is named, so a position held on a builder book, and
   * the stop resting on it, were invisible to the tracker: nothing was
   * adopted, and a tracked one would have read as closed. Every book the
   * wallet has traded on lately, or holds a tracked trade on, is asked for.
   * A book whose read fails is left alone this pass: its tracked trades are
   * not read back, since an empty answer would close them.
   */
  const books = Array.from(
    new Set(
      [...fills.map((f) => f.coin), ...tracked.filter((x) => x.ref.venue === "hyperliquid").map((x) => x.ref.symbol)]
        .map((c) => splitHlAsset(c).dex)
        .filter((d): d is string => !!d),
    ),
  );
  const unread = new Set<string>();
  const perBook = await Promise.all(
    books.map(async (dex) => {
      try {
        const [h, o] = await Promise.all([fetchClearinghouseState(address, dex), fetchFrontendOpenOrders(address, dex)]);
        // Only this book's coins: should the venue ever answer with the main book too, it is not counted twice.
        const mine = (c: string) => splitHlAsset(c).dex === dex;
        return { h: h.filter((p) => mine(p.coin)), o: o.filter((x) => mine(x.coin)) };
      } catch {
        unread.add(dex);
        return { h: [] as HlPosition[], o: [] as HlOpenOrder[] };
      }
    }),
  );
  const held = [...mainHeld, ...perBook.flatMap((b) => b.h)];
  const orders = [...mainOrders, ...perBook.flatMap((b) => b.o)];
  const mids = await passMids(held, tracked.filter((x) => x.ref.venue === "hyperliquid").map((x) => x.ref.symbol));

  // Entry orders resting on the book, written as trades waiting for a fill (see `syncPending` below).
  const waiting = await s.listPendingByExternal(`hl-order:${acct.name}:`);
  // Every order id on the book: a waiting trade whose order is among them has not filled, whatever else is held.
  const onBook = new Set(orders.map((o) => o.oid));
  const converted = new Set<number>();

  for (const p of held) {
    const long = p.szi > 0;
    const side: "LONG" | "SHORT" = long ? "LONG" : "SHORT";
    if (tracked.some((x) => x.ref.symbol === p.coin && x.ref.positionSide === side)) continue;
    const coinFills = fills.filter((f) => f.coin === p.coin);
    const fromFills = openFrom(coinFills.length ? coinFills : null, "hl");
    const brackets = bracketsOnHl(orders, p.coin, long, Math.abs(p.szi));
    const opening: Opening = {
      venue: "hyperliquid",
      env: "live",
      account: acct.name,
      symbol: p.coin,
      ...hlNames(p.coin),
      positionSide: side,
      ...entryOf(fromFills, (tid) => coinFills.find((f) => f.tid === tid)?.oid || null, { size: Math.abs(p.szi), price: p.entryPx, time: now }),
      leverage: p.leverage,
      externalId: fromFills ? fromFills.externalId : null,
      brackets,
      paper: false,
    };
    // A limit that was waiting here filled: that trade turns open, rather than a second one being written.
    const filled = waiting.find(
      (w) =>
        !converted.has(w.id) &&
        (opening.entryOrderId != null
          ? w.externalId === hlPendingKey(acct.name, opening.entryOrderId)
          : // No fill names the order: one still resting on the book is not what filled.
            !onBook.has(pendingOid(w)) && w.symbol === opening.journalSymbol && w.direction === (long ? "long" : "short") && (w.pricePair ?? null) === (opening.pricePair ?? null)),
    );
    const made = filled ? await fillPending(s, filled, opening) : await trackPosition(s, opening, Math.abs(p.szi));
    if (filled) converted.add(filled.id);
    out.opened.push(made.id);
    tracked.push({ t: made, ref: refOf(made) });
  }

  // No position is left without a stop: one bare past a short grace gets the journal's stop, and the owner is told.
  const legs = pairLegs(held, fills);
  // A pair's legs are marked as one trade in the journal, and stay marked after their opening fills are out of reach.
  const bareOf = (p: HlPosition) => stopCover(orders, p.coin, p.szi > 0, Math.abs(p.szi)) !== "whole";
  const groups = pairGroups(held.map((p) => ({ coin: p.coin, szi: p.szi, bare: bareOf(p), cross: p.cross })), fills);
  const trackedFor = (p: HlPosition) => tracked.find((x) => x.ref.symbol === p.coin && x.ref.positionSide === (p.szi > 0 ? "LONG" : "SHORT"))?.t ?? null;
  for (const p of held) {
    const key = groups.get(p.coin);
    const t = trackedFor(p);
    if (!key || !t || (t as any).pairId) continue;
    const saved = await s.updateTrade(t.id, { pairId: key } as any).catch(() => null);
    if (saved) (t as any).pairId = key;
  }
  // A leg is hedged only while the pair still holds the other side.
  const keyOf = (p: HlPosition) => ((trackedFor(p) as any)?.pairId as string | undefined) ?? groups.get(p.coin) ?? null;
  const hedged = (p: HlPosition) => {
    const key = keyOf(p);
    return key != null && held.some((q) => q.szi > 0 !== p.szi > 0 && keyOf(q) === key);
  };
  await guardStops(
    s,
    acct,
    acct.userId,
    held
      .filter((p) => !unread.has(splitHlAsset(p.coin).dex ?? ""))
      .map((p) => {
        const long = p.szi > 0;
        const t = tracked.find((x) => x.ref.symbol === p.coin && x.ref.positionSide === (long ? "LONG" : "SHORT"))?.t ?? null;
        const inSet = !!(t as any)?.setId;
        const cover = stopCover(orders, p.coin, long, Math.abs(p.szi));
        return {
          coin: p.coin,
          long,
          size: Math.abs(p.szi),
          hasStop: cover === "whole",
          partStop: cover === "part",
          stop: t ? currentStop(t) : null,
          tradeId: t?.id ?? null,
          paired: legs.has(p.coin) || hedged(p),
          ...(inSet ? { inSet, stops: exitTriggersFor(orders, p.coin, long, "sl"), targets: exitTriggersFor(orders, p.coin, long, "tp") } : {}),
        };
      }),
    mids,
    now,
  ).catch((err) => console.error("[stop-guard]", said(err)));

  // An open trade that is working: the owner hears once at 1R and once at 90% of the way to its target.
  await alertProgress(
    s,
    acct.name,
    acct.userId,
    held.flatMap((p) => {
      const long = p.szi > 0;
      const t = tracked.find((x) => x.ref.symbol === p.coin && x.ref.positionSide === (long ? "LONG" : "SHORT"))?.t;
      return t && !t.paper ? [{ tradeId: t.id, coin: p.coin, long, entry: t.entryPrice, initialStop: t.initialStop ?? null, target: t.initialTarget ?? null }] : [];
    }),
    mids,
    now,
  ).catch((err) => console.error("[progress-alert]", said(err)));

  // A book that could not be read says nothing about its orders: the waiting trades are left as they are this pass.
  if (!unread.size) await syncPending(s, acct.name, hlPendingEntries(orders, held), waiting.filter((w) => !converted.has(w.id)), fills, onBook);

  /*
   * Where each tracked trade sits on its coin's timeline, as read this pass:
   * from its entry to where it went flat, or on to now while it is still on.
   * A round trip caught up below must not overlap one of these — it would be
   * the same trade written twice. And a trade cut this pass frees what comes
   * after its flat: round trips there were being read as its adds and takes.
   */
  const spans = new Map<string, { from: number; to: number }[]>();
  const freed = new Map<string, number>();
  const span = (coin: string, from: number, to: number) => spans.set(coin, [...(spans.get(coin) ?? []), { from, to }]);

  for (const { t: tWas, ref: refWas } of tracked) {
    const book = splitHlAsset(refWas.symbol).dex;
    if (book && unread.has(book)) continue;
    // Met as a position before its fills were on record: the entry is learned from them once they are.
    const learned = refWas.entryOrderId == null ? await learnEntry(s, tWas, refWas, fills) : null;
    const tIn = learned?.t ?? tWas;
    const ref = learned?.ref ?? refWas;
    const long = ref.positionSide === "LONG";
    const p = held.find((x) => x.coin === ref.symbol && (x.szi > 0) === long) ?? null;
    const entryAt = new Date(tIn.entryTime).getTime();
    const openSide = long ? "B" : "A";
    // This trade's fills: from the entry, up to where the position first went flat, by the venue's own count.
    const since = fills.filter((f) => f.coin === ref.symbol && f.time >= entryAt - 5_000);
    // Held past the window: the entry's fills have aged out of it, so the first fill left starts from a position already on.
    const entryGone = ref.entryOrderId == null || !since.some((f) => f.oid === ref.entryOrderId);
    const own = cutAtVenueFlat(since.map((f) => ({ ...f, qty: f.sz })), long, entryGone);
    /*
     * A fill that takes the position through zero is two things: the end of
     * one trade and the start of the next. Only the part on this trade's
     * side is its own: read whole, a short opened by selling three against
     * a long of one was written at three and could never be covered.
     */
    const dirSign = long ? 1 : -1;
    const coinFills = own.fills.map((f) => {
      const after = f.startPosition + (f.side === "B" ? f.sz : -f.sz);
      const mine = f.startPosition * dirSign < 0 && after * dirSign > 0 ? Math.abs(after) : f.startPosition * dirSign > 0 && after * dirSign < 0 ? Math.abs(f.startPosition) : f.sz;
      if (mine === f.sz || !(f.sz > 0)) return f;
      const opens = f.startPosition * dirSign < 0;
      return { ...f, sz: mine, qty: mine, fee: Number.isFinite(f.fee) ? (f.fee * mine) / f.sz : f.fee, closedPnl: opens ? 0 : f.closedPnl };
    });
    const cutAt = own.cut && coinFills.length ? coinFills[coinFills.length - 1].time : null;
    span(ref.symbol, entryAt - 5_000, cutAt ?? Infinity);
    /*
     * Takes and adds on the record from after the flat belong to later round
     * trips, read into this trade while its flat went unseen. They come off,
     * so the trade closes where it went flat, and those round trips are
     * written as their own below.
     */
    let t = tIn;
    if (cutAt != null) {
      const keep = new Set(coinFills.map((f) => f.tid));
      const stale = (tIn.fills ?? []).filter((f) => {
        const m = /^terminal · (fill|add) (\d+)$/.exec(f.note ?? "");
        return m && !keep.has(Number(m[2])) && new Date(f.time).getTime() > cutAt;
      });
      for (const f of stale) await s.deleteFill(f.id);
      if (stale.length) t = { ...tIn, fills: (tIn.fills ?? []).filter((f) => !stale.includes(f)) };
      freed.set(ref.symbol, Math.min(freed.get(ref.symbol) ?? Infinity, cutAt));
    }
    // Opening fills beyond the entry are adds; the ids are learned from the fills.
    const addIds = new Set(ref.addOrderIds ?? []);
    for (const f of coinFills) if (f.side === openSide && f.oid !== ref.entryOrderId && f.oid !== 0) addIds.add(f.oid);
    const entryFills = coinFills.filter((f) => f.oid === ref.entryOrderId && ref.entryOrderId != null);
    const snap: VenueSnapshot = {
      entry:
        ref.entryOrderId != null && entryFills.length
          ? {
              status: "FILLED",
              avgPrice: entryFills.reduce((a, f) => a + f.px * f.sz, 0) / entryFills.reduce((a, f) => a + f.sz, 0),
              executedQty: entryFills.reduce((a, f) => a + f.sz, 0),
              updateTime: entryFills[entryFills.length - 1].time,
            }
          : null,
      fills: coinFills.map((f) => ({
        tid: f.tid,
        orderId: f.oid,
        side: f.side === "B" ? "BUY" : "SELL",
        price: f.px,
        qty: f.sz,
        time: f.time,
        commission: Number.isFinite(f.fee) ? f.fee : 0,
        commissionUsd: Number.isFinite(f.fee),
        realizedPnl: f.closedPnl,
        foreign: false,
      })),
      positionAmt: own.cut ? 0 : p ? Math.abs(p.szi) : 0,
      openOrderIds: orders.filter((o) => o.coin === ref.symbol).map((o) => o.oid),
    };
    const brackets = bracketsOnHl(orders, ref.symbol, long, p ? Math.abs(p.szi) : undefined);
    await applySnapshot(s, t, { ...ref, addOrderIds: Array.from(addIds) }, snap, { brackets, mark: mids[ref.symbol] ?? null });
    out.read += 1;
  }

  /*
   * Round trips that opened and closed while nothing was watching: since the
   * last pass, or since a tracked trade's flat freed them — on any coin, a
   * tracked one included, as long as they do not overlap a tracked trade.
   */
  if (acct.trackedThrough) {
    const since = new Date(acct.trackedThrough).getTime() - 2 * 60_000;
    const coins = Array.from(new Set([...fills.filter((f) => f.time >= since).map((f) => f.coin), ...Array.from(freed.keys())]));
    for (const coin of coins) {
      const after = freed.get(coin);
      for (const round of tradesFromFills(fills.filter((f) => f.coin === coin), "hl").trades) {
        if (round.exitTime == null) continue;
        if (round.exitTime < since && !(after != null && round.entryTime > after)) continue;
        if ((spans.get(coin) ?? []).some((x) => round.entryTime <= x.to && round.exitTime! >= x.from)) continue;
        const { journalSymbol, pricePair } = hlNames(coin);
        const id = await catchUp(s, acct, "hyperliquid", "live", round, coin, journalSymbol, pricePair);
        if (id != null) out.caughtUp.push(id);
      }
    }
  }
  // The mark moves when there was something to read past, on the first pass, and otherwise every few minutes.
  const through = acct.trackedThrough ? new Date(acct.trackedThrough).getTime() : null;
  if (through == null || now - through >= TRACKED_THROUGH_EVERY_MS || fills.some((f) => f.time >= through - 2 * 60_000)) {
    await setTrackedThrough(acct.id, new Date(now).toISOString());
  }
  return out;
}


/* ----------------------------- resting entries ----------------------------- */

/**
 * A limit placed on the venue is a trade waiting for a fill from the moment it rests: it counts towards the
 * risk on the table and the number of trades on. Written once per order (by its id), kept in step when the
 * order is moved, cancelled when it leaves the book unfilled. A fill turns it open (`fillPending`).
 */
/** The venue's order id a waiting trade was written for ("hl-order:<account>:<oid>"). */
const pendingOid = (w: TradeWithTags): number => Number((w.externalId ?? "").split(":").pop());

async function syncPending(s: DatabaseStorage, account: string, entries: HlPendingEntry[], waiting: TradeWithTags[], fills: HlFill[], onBook: Set<number>): Promise<void> {
  const resting = new Set<string>();
  for (const e of entries) {
    const key = hlPendingKey(account, e.oid);
    resting.add(key);
    const { journalSymbol, pricePair } = hlNames(e.coin);
    const levels = {
      size: e.size,
      entryPrice: e.price,
      initialStop: e.stop,
      initialTarget: e.targets[0] ?? null,
      extraTargets: e.targets.length > 1 ? JSON.stringify(e.targets.slice(1)) : null,
      riskAmount: e.stop != null ? Math.abs(e.price - e.stop) * e.size : null,
    };
    const have = waiting.find((w) => w.externalId === key);
    if (!have) {
      await s.createTrade({
        symbol: journalSymbol,
        pricePair,
        direction: e.side,
        sizeUnit: "base",
        pointValue: 1,
        ...levels,
        entryTime: new Date(e.placedAt).toISOString(),
        status: "pending",
        account,
        externalId: key,
        entryType: e.kind === "limit" ? "limit" : null,
        paper: false,
      } as any);
      continue;
    }
    const moved = (Object.keys(levels) as (keyof typeof levels)[]).some((k) => (have as any)[k] !== levels[k]);
    if (moved) await s.updateTrade(have.id, levels as any);
  }
  for (const w of waiting) {
    if (resting.has(w.externalId ?? "")) continue;
    // Taken off the book on purpose from the Terminal: still a waiting trade, until it is put back or cancelled there.
    if ((w as any).pausedAt) continue;
    const oid = pendingOid(w);
    // Still resting, though not listed as an entry (it sits beside a position on its coin): still waiting.
    if (onBook.has(oid)) continue;
    // Filled and closed between two passes: the round trip is written from the fills, so this one goes.
    if (fills.some((f) => f.oid === oid)) await s.deleteTrade(w.id);
    else await s.updateTrade(w.id, { status: "cancelled" } as any);
  }
}

/** A waiting trade whose order filled: open from the fill, then followed like any tracked position. */
async function fillPending(s: DatabaseStorage, w: TradeWithTags, o: Opening): Promise<TradeWithTags> {
  const stop = w.initialStop ?? null;
  await splitIfDone(s, w);
  const opened =
    (await s.updateTrade(w.id, {
      status: "open",
      entryPrice: o.entryPrice,
      size: o.size,
      entryTime: new Date(o.entryTime).toISOString(),
      externalId: o.externalId,
      ...(o.entryType ? { entryType: o.entryType } : {}),
      riskAmount: stop != null ? Math.abs(o.entryPrice - stop) * o.size : w.riskAmount,
    } as any)) ?? w;
  return adoptExisting(s, opened, o);
}

/**
 * A limit of a set fills after the set's trade was already closed (stopped before this one filled): it starts a
 * new trade. It, and the set's limits still waiting, become a set of their own.
 */
export async function splitIfDone(s: DatabaseStorage, w: { id: number; setId?: string | null }): Promise<string | null> {
  const old = w.setId ?? null;
  if (!old) return null;
  const all = await s.listTrades();
  if (!all.some((t) => t.id !== w.id && (t as any).setId === old && t.status === "closed")) return null;
  const next = `${old.split("~")[0]}~${Date.now().toString(36)}`;
  for (const t of all) if (t.id === w.id || ((t as any).setId === old && t.status === "pending")) await s.updateTrade(t.id, { setId: next } as any);
  return next;
}
