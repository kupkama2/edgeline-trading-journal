/**
 * The Astekz portfolio as calls: what the public page shows bought becomes a trade on the Call Sheet like any
 * coach's, a part sold is profit taken on it, and all of it sold closes it. The paper pilot and the senders then take
 * it or leave it by their own rules.
 *
 * The page lists amounts, not orders, so each read is held against the buys already written down (`AstekzLots`), not
 * against the read before: one that failed, or whose trades could not be saved, is caught up with by the next. That
 * record is its own: a trade the owner deleted, or one closed at its stop here while the page still holds the coin,
 * is not written a second time.
 *
 * Nothing is done on one odd read. A change counts once cash moved by about as much the other way, or once a second
 * read shows the same amount.
 */
import type { AstekzHolding, AstekzSnapshot } from "./astekz";
import type { CallWrite } from "./call-sheet";
import { initialStop, tradeEvents } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";

export const ASTEKZ_SOURCE = "astekz";
/** The page gives no stops. This far under what was paid: a swing's room, past the fall of about 20% one of its positions was held through. */
export const ASTEKZ_STOP = 0.25;
/** Amounts nearer than this are the same: the page rounds. */
const SAME = 0.01;
/** How far cash may be from what the buys and sales come to, as a share of them. */
const CASH_OFF = 0.1;
/** What an addition cost is read off the page's total cost, unless that is this far from the price: then the price. */
const COST_OFF = 0.3;

/** One buy: how much, how much of it is still held, and what it cost. `id` is its trade. */
export interface AstekzLot {
  id: string;
  ticker: string;
  qty: number;
  left: number;
  costUsd: number;
}
export interface AstekzLots {
  lots: AstekzLot[];
}

const near = (a: number, b: number) => Math.abs(a - b) <= SAME * Math.max(a, b);
const six = (x: number) => Number(x.toPrecision(6));
const held = (s: AstekzSnapshot | null, ticker: string): AstekzHolding | null => s?.holdings.find((h) => !h.cash && h.ticker === ticker) ?? null;
const cashOf = (s: AstekzSnapshot) => s.holdings.filter((h) => h.cash).reduce((t, h) => t + h.qty, 0);
const tickersOf = (s: AstekzSnapshot | null) => (s?.holdings ?? []).filter((h) => !h.cash).map((h) => h.ticker);

/** Whether cash moved between two reads by about what the coins bought and sold between them come to. */
function cashAgrees(prev: AstekzSnapshot | null, next: AstekzSnapshot): boolean {
  if (!prev) return false;
  let net = 0;
  let gross = 0;
  for (const k of Array.from(new Set([...tickersOf(prev), ...tickersOf(next)]))) {
    const [a, b] = [held(prev, k), held(next, k)];
    const d = (b?.qty ?? 0) - (a?.qty ?? 0);
    if (near(a?.qty ?? 0, b?.qty ?? 0)) continue;
    const usd = d * (b ?? a)!.priceUsd;
    net += usd;
    gross += Math.abs(usd);
  }
  return gross > 0 && Math.abs(cashOf(next) - cashOf(prev) + net) <= CASH_OFF * gross;
}

/** When the page first showed this amount: the oldest of the unbroken run of reads that do, up to now. */
function since(history: AstekzSnapshot[], ticker: string, qty: number, now: string): string {
  let at = now;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = held(history[i], ticker);
    if (!h || !near(h.qty, qty)) break;
    at = history[i].at;
  }
  return at;
}

/** What a trade made in R: each part at the price it went at, the rest at `exit`. */
function resultOf(t: CoachTrade, exit: number): number | null {
  const stop = initialStop(t);
  if (typeof t.entry !== "number" || stop == null || !(t.entry > stop)) return null;
  let left = 100;
  let sum = 0;
  for (const e of tradeEvents(t)) {
    if (e.kind !== "tp" || e.price == null || e.pct == null) continue;
    const pct = Math.min(left, e.pct);
    sum += pct * (e.price - t.entry);
    left -= pct;
  }
  return Math.round((sum + left * (exit - t.entry)) / (t.entry - stop)) / 100;
}

/**
 * What a read of the page changes: the trades to write, and the record of buys after it. `prev` is the read before,
 * `history` the reads kept until then, oldest first, `trades` the calls there are, by id.
 */
export function astekzCalls(was: AstekzLots, prev: AstekzSnapshot | null, next: AstekzSnapshot, history: AstekzSnapshot[], trades: ReadonlyMap<string, CoachTrade>, link: string): { lots: AstekzLots; writes: CallWrite[] } {
  const lots = was.lots.map((l) => ({ ...l }));
  const writes: CallWrite[] = [];
  const paid = cashAgrees(prev, next);
  const at = next.at;
  for (const ticker of Array.from(new Set([...lots.filter((l) => l.left > 0).map((l) => l.ticker), ...tickersOf(next)]))) {
    const h = held(next, ticker);
    const qty = h?.qty ?? 0;
    const on = lots.filter((l) => l.ticker === ticker && l.left > 0);
    const had = on.reduce((x, l) => x + l.left, 0);
    if (near(qty, had) || !(paid || (prev && near(held(prev, ticker)?.qty ?? 0, qty)))) continue;

    if (qty > had) {
      const instrument = ticker.toUpperCase();
      // Not a name anything here could price or trade.
      if (!h || !/^[A-Z0-9]{1,12}$/.test(instrument)) continue;
      const more = qty - had;
      const cost = h.costUsd - on.reduce((x, l) => x + l.costUsd, 0);
      const said = cost > 0 && (!on.length || Math.abs(cost / more / h.priceUsd - 1) <= COST_OFF);
      const entry = six(said ? cost / more : h.priceUsd);
      const opened = since(history, ticker, qty, at);
      const stem = `${opened.slice(0, 10)}-${ASTEKZ_SOURCE}-${instrument.toLowerCase()}`;
      let n = 1;
      while (lots.some((l) => l.id === `${stem}-${n}`)) n++;
      const id = `${stem}-${n}`;
      lots.push({ id, ticker, qty: more, left: more, costUsd: more * entry });
      const stop = six(entry * (1 - ASTEKZ_STOP));
      writes.push({
        op: "set",
        collection: "trades",
        id,
        data: {
          date: opened.slice(0, 10), source: ASTEKZ_SOURCE, instrument, side: "long", status: "open", tf: "1d", horizon: "swing",
          entry, stop, stopInitial: stop, openedAt: opened, postedAt: opened,
          inferred: ["stop", "openedAt", ...(said ? [] : ["entry"])],
          headline: `${on.length ? "Added" : "Long"} ${instrument} at ${entry}`,
          note: `Spot, ${on.length ? "added" : "bought"} in the public portfolio.`,
          link, events: [],
        },
      });
      continue;
    }

    // Sold, some or all: the same share of every buy still held.
    const px = six((h ?? held(prev, ticker))?.priceUsd ?? 0);
    const keep = qty / had;
    for (const l of on) {
      const cut = l.left * (1 - keep);
      l.left = qty > 0 ? l.left - cut : 0;
      l.costUsd *= keep;
      const t = trades.get(l.id);
      // Deleted by the owner, or over here already (its stop was reached): only the record moves on.
      if (!t || t.status !== "open") continue;
      const exit = px > 0 ? px : null;
      const events = Array.isArray(t.events) ? t.events : [];
      if (qty > 0) {
        const pct = Math.round((cut / l.qty) * 10_000) / 100;
        writes.push({ op: "update", collection: "trades", id: l.id, data: { events: [...events, { at, kind: "tp", pct, ...(exit ? { price: exit } : {}), text: `sold ${Math.round((1 - keep) * 100)}% of what was held`, link }] } });
        continue;
      }
      const r = exit ? resultOf(t, exit) : null;
      writes.push({
        op: "update",
        collection: "trades",
        id: l.id,
        data: { status: r == null || r === 0 ? "closed" : r > 0 ? "win" : "loss", closedAt: at, resolvedBy: "portfolio", ...(exit ? { exit } : {}), ...(r == null ? {} : { r }), events: [...events, { at, kind: "close", ...(exit ? { price: exit } : {}), text: "sold all", link }] },
      });
    }
  }
  // Sold ones go, but for the names they used: a day's second buy of the same coin is a trade of its own.
  return { lots: { lots: [...lots.filter((l) => l.left > 0), ...lots.filter((l) => !(l.left > 0)).slice(-100)] }, writes };
}
