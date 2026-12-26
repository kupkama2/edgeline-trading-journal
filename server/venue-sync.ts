/**
 * Writing what a venue says into the journal — the part both venues share.
 *
 * Hyperliquid and Binance read their accounts differently and arrive at the
 * same thing: a list of positions from flat to flat, each with the id the
 * venue gave its first fill. From there the work is identical, and it is the
 * work that decides whether the record is true, so it lives once:
 *
 *   1. The id. A trade this sync wrote before is found by it and, if the
 *      position has since closed or grown, brought up to date — and only in
 *      the fields a person could not have typed.
 *
 *   2. The claim. A trade a PERSON wrote for the same position — entry
 *      rounded, time approximate, exit perhaps never logged — is found by
 *      resemblance (shared/claim.ts), stamped with the venue's id so it is
 *      found by name next time, and filled in where it was blank. Nothing
 *      they wrote is overwritten. Without this step the first sync after a
 *      month of hand-logging doubles the month.
 *
 *   3. Otherwise it is new, and it is written as a fact: a trade the venue
 *      created is a trade, not a draft to confirm.
 */
import { findClaim, type VenueTrade } from "@shared/claim";
import { parseTerminalRef } from "@shared/terminal";
import { entryTypeOf } from "@shared/entry-type";
import type { HlTrade, MarketSeen } from "@shared/hyperliquid";
import type { InsertTrade, TradeWithTags } from "@shared/schema";
import { finished, lastWords } from "./last-words";
import type { storageFor } from "./storage";
import { exitReasonOf, extraTargetsOf, formatOrderStory, stopMovesOf, type OrderStory } from "@shared/order-story";
import { formatStopMoves } from "@shared/stops";

/** What the orders add to a trade written from them: the story, and what it proves. */
function storyFields(t: HlTrade, levels: Levels, initialStop = levels.initialStop, initialTarget = levels.initialTarget) {
  const story = levels.story;
  if (!story) return null;
  const extra = extraTargetsOf(story, t.entryPrice, initialTarget);
  return {
    orderStory: formatOrderStory(story),
    stopMoves: formatStopMoves(stopMovesOf(story)),
    extraTargets: extra.length ? JSON.stringify(extra) : null,
    exitReason: t.status === "closed" ? exitReasonOf(story, t.entryPrice, initialStop) : null,
  };
}

export type Levels = {
  initialStop: number | null;
  initialTarget: number | null;
  /** Stops an earlier position left, gone before this one opened: a stored stop at one of these was the sync's mistake. */
  staleStops?: number[];
  /**
   * How the orders say the trade was managed, where the venue keeps them
   * (Hyperliquid): written onto the trade as its order story, its stop
   * moves, its extra targets and, where a stop or a take-profit took it
   * out, its exit reason.
   */
  story?: OrderStory | null;
};
type Store = ReturnType<typeof storageFor>;

/**
 * One trade the sync wrote or changed, enough to read it back in a list and
 * open it. Counts say the sync did something; this says WHAT, which is the
 * part worth looking at afterwards — in particular which hand-logged trades
 * it decided were the venue's, because that is the one decision in here that
 * is a judgement rather than a fact.
 */
export interface WrittenTrade {
  id: number;
  symbol: string;
  direction: "long" | "short";
  status: "open" | "closed";
  entryPrice: number;
  exitPrice: number | null;
  entryTime: string;
  how: "created" | "claimed" | "updated";
}

export interface AccountSync {
  account: string;
  fills: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Hand-logged trades recognised as the venue's and stamped, not duplicated. */
  claimed: number;
  /** Positions open before the fill history begins — not written. */
  unreconstructed: number;
  /** Every trade touched, in the order they were met. */
  written: WrittenTrade[];
  /**
   * What was asked, shortened: "0x1234…abcd" for a wallet, "…abcd" for a key.
   * The first question when a trade is missing is whether the right account
   * was asked, and this answers it without a trip to the settings.
   */
  source: string | null;
  /**
   * Every market the venue's answer contained, with what became of its fills.
   * A trade that is missing from the journal is either missing from this
   * list — the venue did not send it for this address — or in it with fills
   * that were set aside, and those are different problems.
   */
  markets: MarketSeen[];
  error?: string;
}

export const emptySync = (account: string): AccountSync => ({
  account,
  fills: 0,
  updated: 0,
  created: 0,
  unchanged: 0,
  claimed: 0,
  unreconstructed: 0,
  written: [],
  source: null,
  markets: [],
});

const note = (row: AccountSync, t: TradeWithTags, how: WrittenTrade["how"]) =>
  row.written.push({
    id: t.id,
    symbol: t.symbol,
    direction: t.direction === "short" ? "short" : "long",
    status: t.status === "closed" ? "closed" : "open",
    entryPrice: t.entryPrice,
    exitPrice: t.exitPrice,
    entryTime: t.entryTime,
    how,
  });

export interface SyncSummary {
  accounts: AccountSync[];
  /** When no account is set up for the venue, this says so instead of a silent nothing. */
  message?: string;
}

/**
 * The fees a venue trade paid, or null when any of them was paid in a coin
 * rather than dollars — a known-wrong figure is worse than a blank.
 */
export const feesOf = (t: HlTrade): number | null => (Number.isFinite(t.fees) ? t.fees : null);

/**
 * One sync at a time per person.
 *
 * Writing is read-then-insert — find the trade by its venue id, else
 * create it — so two syncs in flight together (two tabs, or a retry after
 * a slow one) both found nothing and both inserted: two rows for one
 * position. This server is a single process, so a queue per user is the
 * whole lock; the second sync waits for the first and then finds
 * everything it wrote.
 */
const running = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = running.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(fn);
  const tail = mine.catch(() => {});
  running.set(key, tail);
  // Forget the key once nothing is queued behind this one.
  void tail.then(() => {
    if (running.get(key) === tail) running.delete(key);
  });
  return mine;
}
// A server on its way out finishes these first: a terminal order cut off halfway is an entry without its stop, or one
// the journal never hears of.
lastWords.push(() => finished(running.values()));

function storyOnInsert(t: HlTrade, levels: Levels): Record<string, unknown> {
  const f = storyFields(t, levels);
  if (!f) return {};
  const out: Record<string, unknown> = { orderStory: f.orderStory, stopMoves: f.stopMoves, extraTargets: f.extraTargets };
  if (f.exitReason) out.exitReason = f.exitReason;
  return out;
}

/**
 * The story on a trade found again: always the venue's latest (nobody types
 * it), and from it the stop moves, extra targets and exit reason — each only
 * where the trade has none of its own.
 */
/**
 * A stop the sync itself once took from an earlier position's order: put
 * right. Only on a trade the sync wrote (never a claimed, hand-logged one,
 * whose stop may be typed), and only when the stored price is exactly one of
 * those stale orders and not the stop the orders now show.
 */
function tookStaleStop(existing: TradeWithTags, levels: Levels): boolean {
  const s = existing.initialStop;
  if (s == null || !existing.externalId || existing.claimedAt || !levels.staleStops?.length) return false;
  const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;
  if (levels.initialStop != null && same(s, levels.initialStop)) return false;
  return levels.staleStops.some((p) => same(s, p));
}

/**
 * The trade's own target: a default 1R one (targetSource "default") is a
 * stand-in nobody placed, so the venue's real one replaces it.
 */
const targetOf = (t: Pick<TradeWithTags, "initialTarget"> & { targetSource?: string | null }): number | null =>
  t.targetSource === "default" ? null : t.initialTarget;

function storyPatch(existing: TradeWithTags, t: HlTrade, levels: Levels): Record<string, unknown> {
  const own = targetOf(existing);
  const stop = levels.initialStop != null && tookStaleStop(existing, levels) ? levels.initialStop : existing.initialStop ?? levels.initialStop;
  const f = storyFields(t, levels, stop, own ?? levels.initialTarget);
  if (!f) return {};
  const patch: Record<string, unknown> = {};
  if (f.orderStory && f.orderStory !== (existing as any).orderStory) patch.orderStory = f.orderStory;
  if (!existing.stopMoves && f.stopMoves) patch.stopMoves = f.stopMoves;
  // Extra targets counted against a default target counted the real first one as extra: counted again.
  const againstDefault = own == null && existing.targetSource === "default" && levels.initialTarget != null;
  if (!existing.extraTargets && f.extraTargets) patch.extraTargets = f.extraTargets;
  else if (againstDefault && !existing.claimedAt && f.extraTargets !== existing.extraTargets) patch.extraTargets = f.extraTargets;
  // "other" is the form's default, but on a trade you claimed it is still what you saved.
  const reasonUnset = existing.exitReason == null || (existing.exitReason === "other" && !existing.claimedAt);
  if (f.exitReason && reasonUnset && (existing.status === "closed" || t.status === "closed")) patch.exitReason = f.exitReason;
  return patch;
}

/** What a venue-written trade looks like in the journal's own terms. */
export function asInsert(
  t: HlTrade,
  account: string,
  levels: Levels,
  symbol: string = t.coin.toUpperCase(),
  /**
   * The book the trade was in, when the symbol alone cannot say. A coin on a
   * Hyperliquid builder DEX — "xyz:WTIOIL" — is written as WTIOIL, and the
   * book it trades on goes here, where the chart and the mark look first.
   */
  pricePair: string | null = null,
): InsertTrade {
  return {
    symbol,
    pricePair,
    direction: t.direction,
    size: t.size,
    sizeUnit: "base",
    pointValue: 1,
    entryPrice: t.entryPrice,
    entryTime: new Date(t.entryTime).toISOString(),
    initialStop: levels.initialStop,
    initialTarget: levels.initialTarget,
    status: t.status,
    exitPrice: t.exitPrice,
    exitTime: t.exitTime != null ? new Date(t.exitTime).toISOString() : null,
    // How it closed is not in the fills. "other" is the honest reading, and
    // the health panel lists it as an exit reason still to be given.
    exitReason: t.status === "closed" ? "other" : null,
    fees: feesOf(t),
    account,
    externalId: t.externalId,
    entryType: entryTypeOf(t.opens),
    ...storyOnInsert(t, levels),
  } as InsertTrade;
}

/**
 * What a re-sync may change on a trade it wrote before: the exit, when the
 * position has closed since; a stop or target the orders now reveal, when
 * the trade still has none. Never a field a person could have edited.
 */
export function closingPatch(existing: TradeWithTags, t: HlTrade, levels: Levels): Partial<InsertTrade> | null {
  const patch: Record<string, unknown> = {};
  /*
   * A trade the person logged and the sync later claimed keeps THEIR entry
   * and size — they are what the claim matched on, and the entry is half of
   * 1R. Only a trade the sync created follows the fills.
   */
  /*
   * A trade with its own ledger (takes and adds logged by hand) settles the
   * takes there and only what is left at the exit. Its exit is then the
   * last leg out, not the average of every leg, and its size stays the
   * entry's: the average and the venue's total on top of the ledger counted
   * the takes and the adds twice.
   */
  const hasLedger = (existing.fills?.length ?? 0) > 0;
  const lastOut = t.closes[t.closes.length - 1];
  const followsFills = !existing.claimedAt && !hasLedger;
  if (existing.status === "open" && t.status === "closed") {
    patch.status = "closed";
    patch.exitPrice = hasLedger && lastOut ? lastOut.px : t.exitPrice;
    patch.exitTime = t.exitTime != null ? new Date(t.exitTime).toISOString() : null;
    patch.exitReason = existing.exitReason ?? "other";
    if (followsFills || existing.fees == null) patch.fees = feesOf(t);
    // An add while open moves the average entry; the record follows the fills.
    if (followsFills) {
      patch.size = t.size;
      patch.entryPrice = t.entryPrice;
    }
  } else if (existing.status === "open" && t.status === "open" && followsFills) {
    if (Math.abs(existing.size - t.size) > 1e-9) {
      patch.size = t.size;
      patch.entryPrice = t.entryPrice;
      patch.fees = feesOf(t);
    }
  }
  if (existing.initialStop == null && levels.initialStop != null) patch.initialStop = levels.initialStop;
  else if (levels.initialStop != null && tookStaleStop(existing, levels)) patch.initialStop = levels.initialStop;
  if (targetOf(existing) == null && levels.initialTarget != null) patch.initialTarget = levels.initialTarget;
  // How it was entered, where nothing says yet: the trades written before the fills were read for it get it on the next sync.
  const entryType = existing.entryType == null ? entryTypeOf(t.opens) : null;
  if (entryType) patch.entryType = entryType;
  Object.assign(patch, storyPatch(existing, t, levels));
  return Object.keys(patch).length ? (patch as Partial<InsertTrade>) : null;
}

/**
 * What a claim writes onto a hand-logged trade: the id, and the blanks.
 *
 * The person's entry, size and time stand — they are the reason the claim
 * matched. What they could not have known precisely, or did not log at all,
 * is taken from the venue: the fees if none were typed, the exit if the
 * trade was left open, a stop or target the orders show if they left those
 * blank. The exit reason, if the venue supplies one, is "other": the venue
 * knows the price and not the decision.
 */
export function claimPatch(
  existing: TradeWithTags,
  t: HlTrade,
  levels: Levels,
  pricePair: string | null = null,
): Partial<InsertTrade> {
  const patch: Record<string, unknown> = { externalId: t.externalId, claimedAt: new Date().toISOString() };
  if (existing.fees == null) patch.fees = feesOf(t);
  // A hand-logged WTIOIL had no way of saying which book it was on; the
  // venue just said. Only where nothing was chosen by hand already.
  if (!existing.pricePair && pricePair) patch.pricePair = pricePair;
  if (existing.status === "open" && t.status === "closed") {
    const lastOut = t.closes[t.closes.length - 1];
    patch.status = "closed";
    // With takes logged by hand, the exit is the last leg out: see closingPatch.
    patch.exitPrice = (existing.fills?.length ?? 0) > 0 && lastOut ? lastOut.px : t.exitPrice;
    patch.exitTime = t.exitTime != null ? new Date(t.exitTime).toISOString() : null;
    patch.exitReason = existing.exitReason ?? "other";
  }
  if (existing.initialStop == null && levels.initialStop != null) patch.initialStop = levels.initialStop;
  if (targetOf(existing) == null && levels.initialTarget != null) patch.initialTarget = levels.initialTarget;
  // Not something a person types often; the venue knows it exactly. Theirs stands if they gave one.
  const entryType = existing.entryType == null ? entryTypeOf(t.opens) : null;
  if (entryType) patch.entryType = entryType;
  Object.assign(patch, storyPatch({ ...existing, ...(patch as any) }, t, levels));
  return patch as Partial<InsertTrade>;
}

/**
 * A symbol this sync itself once wrote under an older spelling, put right.
 *
 * Before builder-book coins were understood, a fill on "xyz:WTIOIL" was
 * written as the symbol "XYZ:WTIOIL" — and a trade found by its id on the
 * next sync is otherwise left exactly as a person may have edited it. But
 * nobody types a colon into a symbol: a symbol that is precisely the old
 * spelling of this coin is the sync's own mistake, and the one field on a
 * found trade it is free to correct. The book goes in the price pair at the
 * same time, where nothing was chosen by hand.
 */
export function renamePatch(
  existing: TradeWithTags,
  t: HlTrade,
  symbol: string,
  pricePair: string | null,
): Partial<InsertTrade> {
  const patch: Record<string, unknown> = {};
  if (existing.symbol !== symbol && existing.symbol === t.coin.toUpperCase()) {
    patch.symbol = symbol;
    if (!existing.pricePair && pricePair) patch.pricePair = pricePair;
  }
  return patch as Partial<InsertTrade>;
}

const asVenueTrade = (t: HlTrade, symbol: string): VenueTrade => ({
  symbol,
  direction: t.direction,
  entryTime: t.entryTime,
  entryPrice: t.entryPrice,
  size: t.size,
  status: t.status,
  exitTime: t.exitTime,
  closedPnl: t.closedPnl,
});

/**
 * Write one account's venue trades. `symbolOf` turns the venue's name for a
 * market into the journal's — Hyperliquid's "BTC" is already that, Binance's
 * "BTCUSDT" is not — and `levelsFor` reads the stop and target off whatever
 * order record the venue keeps.
 */
export async function writeVenueTrades(
  store: Store,
  row: AccountSync,
  trades: HlTrade[],
  opts: {
    symbolOf: (venueSymbol: string) => string;
    levelsFor: (t: HlTrade) => Levels;
    /** The stored price pair for a venue trade, where the symbol alone cannot name the book. */
    pairFor?: (t: HlTrade) => string | null;
  },
): Promise<void> {
  // The hand-logged trades on this account, fetched once: candidates for a
  // claim are every unstamped trade here, and a sync of forty positions must
  // not read the journal forty times to find them.
  // A trade the tracker or the terminal follows is theirs: never a candidate here.
  // Nor is a paper trade: those are read only to be found by their id below.
  const journal = await store.listTrades(true);
  const candidates = journal.filter(
    (t) => !t.paper && (t.account ?? "") === row.account && !t.externalId && !parseTerminalRef(t.terminal),
  );
  const claimedIds = new Set<number>();
  // The same read by venue id: asking the database for each known trade was five trips apiece.
  // A cancelled trade may share its id with a live one, and the live one is the record.
  const known = new Map<string, TradeWithTags>();
  for (const t of journal) {
    if (!t.externalId) continue;
    const have = known.get(t.externalId);
    if (!have || (have.status === "cancelled" && t.status !== "cancelled")) known.set(t.externalId, t);
  }

  for (const t of trades) {
    const symbol = opts.symbolOf(t.coin);
    const levels = opts.levelsFor(t);
    const pair = opts.pairFor?.(t) ?? null;

    // Not in that read: the tracker may have written it since, and a second row under one id is refused.
    let existing = known.get(t.externalId) ?? (await store.tradeByExternalId(t.externalId));
    const patchFor = (e: TradeWithTags) => ({ ...closingPatch(e, t, levels), ...renamePatch(e, t, symbol, pair) });
    // About to write: judged again on the row as it is now, which may have been closed, taken over or deleted since.
    if (existing && !parseTerminalRef(existing.terminal) && Object.keys(patchFor(existing)).length) {
      existing = await store.getTrade(existing.id);
      if (!existing) continue;
    }
    /*
     * Followed live by the tracker or sent from the terminal: the read-back
     * owns it. Its adds and takes are rows in the ledger, so the sync writing
     * the venue's total size on top counted every add twice, doubling the
     * P&L, and left more on than the closing fills could take off, so it
     * never closed.
     */
    if (existing && parseTerminalRef(existing.terminal)) {
      row.unchanged += 1;
      continue;
    }
    if (existing) {
      const patch = patchFor(existing);
      if (Object.keys(patch).length) {
        const after = await store.updateTrade(existing.id, patch);
        if (after) known.set(t.externalId, after);
        row.updated += 1;
        note(row, after ?? existing, "updated");
      } else {
        row.unchanged += 1;
      }
      continue;
    }

    const mine = findClaim(
      asVenueTrade(t, symbol),
      candidates.filter((c) => !claimedIds.has(c.id)),
      opts.symbolOf,
    );
    if (mine) {
      claimedIds.add(mine.id);
      const after = await store.updateTrade(mine.id, claimPatch(mine, t, levels, pair));
      if (after) known.set(t.externalId, after);
      row.claimed += 1;
      note(row, after ?? mine, "claimed");
      continue;
    }

    const made = await store.createTrade(asInsert(t, row.account, levels, symbol, pair));
    known.set(t.externalId, made);
    row.created += 1;
    note(row, made, "created");
  }
}
