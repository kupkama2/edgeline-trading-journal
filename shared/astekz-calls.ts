/**
 * The Astekz portfolio as calls: what the public page shows bought becomes a trade on the Call Sheet like any
 * coach's, a part sold is profit taken on it, and all of it sold closes it. The paper pilot and the senders then take
 * it or leave it by their own rules.
 *
 * The page lists amounts, not orders, so each read is held against the buys already written down (`AstekzLots`), not
 * against the read before: one that failed is caught up with by the next. That record is its own: a trade the owner
 * deleted, or one closed at its stop here while the page still holds the coin, is not written a second time.
 *
 * A change counts once two reads in a row, minutes apart, show the same amount: an old copy of the page, or a row missing from it for
 * a moment, buys and sells nothing. `unsettled` asks for that second read soon.
 */
import type { AstekzSnapshot } from "./astekz";
import type { CallWrite } from "./call-sheet";
import { initialStop, tradeEvents, type TradeEvent } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";

export const ASTEKZ_SOURCE = "astekz";
/** The page gives no stops. This far under what was paid: a swing's room, past the fall of about 20% one of its positions was held through. */
export const ASTEKZ_STOP = 0.25;
/** Amounts nearer than this are the same: the page rounds. */
const SAME = 0.01;
/** Reads nearer in time than this are one look at the page: two servers during a deploy, or the button pressed twice. */
const APART_MS = 5 * 60_000;
/** What an addition cost is read off the page's total cost, unless that is this far from the price (its cost may not shrink with a sale): then the price. */
const COST_OFF = 0.1;

/** One buy: how much, how much of it is still held, and what that cost. `id` is its trade. */
export interface AstekzLot {
  id: string;
  ticker: string;
  qty: number;
  left: number;
  costUsd: number;
  /** Of `qty` and of `left`, the share its trade was written for, where small additions grew it since (absent: all of it). */
  own?: number;
  /** When what is held of the coin last changed here. */
  at?: string;
  /** The coin's price at the last read that still showed it, noted when one first does not: by the second, that day's row no longer has it. */
  px?: number;
}
/** What a read does to one trade: a new one (`set`), or `data` and one more event on one there is. Done twice, it is done once (`astekzWrite`). */
export type AstekzStep = { id: string; set: Record<string, unknown> } | { id: string; data: Record<string, unknown>; event: TradeEvent };
export interface AstekzLots {
  lots: AstekzLot[];
  /** Of the last change, what is still to be written on the sheet. Saved with the record in one go, and done before anything else. */
  todo?: AstekzStep[];
}

const near = (a: number, b: number) => Math.abs(a - b) <= SAME * Math.max(a, b);
const six = (x: number) => Number(x.toPrecision(6));
interface Held { qty: number; costUsd: number; priceUsd: number }
/** What a read holds of each coin, by its ticker in capitals; a coin listed in two rows is one holding. */
function heldIn(s: AstekzSnapshot | null): Map<string, Held> {
  const out = new Map<string, Held>();
  for (const h of s?.holdings ?? []) {
    if (h.cash || !(h.qty > 0)) continue;
    const k = h.ticker.toUpperCase();
    const x = out.get(k);
    out.set(k, x ? { ...x, qty: x.qty + h.qty, costUsd: x.costUsd + h.costUsd } : { qty: h.qty, costUsd: h.costUsd, priceUsd: h.priceUsd });
  }
  return out;
}

/** An addition under this share of what is held is no trade of its own: sent, it would risk as much as a whole buy. Several add up until they are one. */
const ADD_MIN = 0.1;

/** When the page first showed this amount, or any at all where `qty` is null: the oldest of the unbroken run of reads that do, up to now.
 * Never as far back as `after`, the last change written down: one read is kept of each day, so a coin sold and bought back within one shows no gap. */
function since(history: AstekzSnapshot[], ticker: string, qty: number | null, now: string, after: string): string {
  let at = now;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = heldIn(history[i]).get(ticker);
    if (!h || history[i].at <= after || (qty != null && !near(h.qty, qty))) break;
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
 * What a read of the page changes: the record of buys after it, with what to write on the sheet in `todo`. `history`
 * are the reads kept until then, oldest first, `trades` the calls there are, by id.
 */
export function astekzCalls(was: AstekzLots, next: AstekzSnapshot, history: AstekzSnapshot[], trades: ReadonlyMap<string, CoachTrade>, link: string): { lots: AstekzLots; unsettled: boolean } {
  const lots = was.lots.map((l) => ({ ...l }));
  const todo: AstekzStep[] = [];
  const at = next.at;
  const first = history[history.length - 1];
  const [before, now] = [heldIn(first ?? null), heldIn(next)];
  const second = !!first && Date.parse(at) - Date.parse(first.at) >= APART_MS;
  let unsettled = false;
  for (const ticker of Array.from(new Set([...lots.filter((l) => l.left > 0).map((l) => l.ticker), ...Array.from(now.keys())]))) {
    // Not a name anything here could price or trade.
    if (!/^[A-Z0-9]{1,12}$/.test(ticker)) continue;
    const h = now.get(ticker);
    const qty = h?.qty ?? 0;
    const on = lots.filter((l) => l.ticker === ticker && l.left > 0);
    const had = on.reduce((x, l) => x + l.left, 0);
    if (near(qty, had)) continue;
    if (!second || !near(before.get(ticker)?.qty ?? 0, qty)) {
      unsettled = true;
      const seen = before.get(ticker);
      if (!h && seen) for (const l of on) l.px = seen.priceUsd;
      continue;
    }

    if (h && qty > had) {
      const traded = on.reduce((x, l) => x + l.left * (l.own ?? 1), 0);
      const more = qty - traded;
      const small = on.length > 0 && more < ADD_MIN * traded;
      const after = lots.reduce((x, l) => (l.ticker === ticker && l.at && l.at > x ? l.at : x), "");
      // Too small for a trade: the buys held grow by it. Otherwise they go back to what they were bought as, and all since is the new one.
      for (const l of on) {
        const by = small ? qty / had : (l.own ?? 1);
        Object.assign(l, { qty: l.qty * by, left: l.left * by, costUsd: l.costUsd * by, own: small ? (l.own ?? 1) / by : 1, at });
      }
      if (small) continue;
      const cost = h.costUsd - on.reduce((x, l) => x + l.costUsd, 0);
      const said = cost > 0 && (!on.length || Math.abs(cost / more / h.priceUsd - 1) <= COST_OFF);
      const entry = six(said ? cost / more : h.priceUsd);
      // The first here of a coin may have been held, and cut or added to, long before: it is as old as the holding.
      const opened = since(history, ticker, on.length ? qty : null, at, after);
      const stem = `${opened.slice(0, 10)}-${ASTEKZ_SOURCE}-${ticker.toLowerCase()}`;
      let n = 1;
      while (lots.some((l) => l.id === `${stem}-${n}`)) n++;
      const id = `${stem}-${n}`;
      lots.push({ id, ticker, qty: more, left: more, costUsd: more * entry, at });
      const stop = six(entry * (1 - ASTEKZ_STOP));
      todo.push({
        id,
        set: {
          date: opened.slice(0, 10), source: ASTEKZ_SOURCE, instrument: ticker, side: "long", status: "open", tf: "1d", horizon: "swing",
          entry, stop, stopInitial: stop, openedAt: opened, postedAt: opened,
          inferred: ["stop", "openedAt", ...(said ? [] : ["entry"])],
          headline: `${on.length ? "Added" : "Long"} ${ticker} at ${entry}`,
          note: `Spot, ${on.length ? "added" : "bought"} in the public portfolio.`,
          link, events: [],
        },
      });
      continue;
    }

    // Sold, some or all: the same share of every buy still held.
    const last = h?.priceUsd ?? on[0].px ?? [...history].reverse().map((s) => heldIn(s).get(ticker)).find(Boolean)?.priceUsd;
    const px = last && last > 0 ? { price: six(last) } : {};
    const keep = qty / had;
    for (const l of on) {
      const cut = l.left * (1 - keep);
      l.left = qty > 0 ? l.left - cut : 0;
      l.costUsd *= keep;
      l.at = at;
      const t = trades.get(l.id);
      // Deleted by the owner, or over here already (its stop was reached): only the record moves on.
      if (!t || t.status !== "open") continue;
      if (qty > 0) {
        // Of the whole buy, as a coach's own share is.
        const pct = Math.round((cut / l.qty) * 10_000) / 100;
        todo.push({ id: l.id, data: {}, event: { at, kind: "tp", pct, ...px, text: `sold ${Math.round((1 - keep) * 100)}% of what was held`, link } });
        continue;
      }
      const r = px.price ? resultOf(t, px.price) : null;
      todo.push({
        id: l.id,
        data: { status: r == null || r === 0 ? "closed" : r > 0 ? "win" : "loss", closedAt: at, resolvedBy: "portfolio", ...(px.price ? { exit: px.price } : {}), ...(r == null ? {} : { r }) },
        event: { at, kind: "close", ...px, text: "sold all", link },
      });
    }
  }
  // Sold ones stay a while for the names they used: a day's second buy of the same coin is a trade of its own.
  return { lots: { lots: [...lots.filter((l) => l.left > 0), ...lots.filter((l) => !(l.left > 0)).slice(-100)], ...(todo.length ? { todo } : {}) }, unsettled };
}

/** One step as a write on the trade as it is now (`t`), or null when it is done already, or the trade is gone or over. */
export function astekzWrite(step: AstekzStep, t: CoachTrade | null): CallWrite | null {
  if ("set" in step) return t ? null : { op: "set", collection: "trades", id: step.id, data: step.set };
  if (!t || t.status !== "open") return null;
  const events = Array.isArray(t.events) ? (t.events as TradeEvent[]) : [];
  if (events.some((e) => e?.at === step.event.at && e.kind === step.event.kind)) return null;
  return { op: "update", collection: "trades", id: step.id, data: { ...step.data, events: [...events, step.event] } };
}
