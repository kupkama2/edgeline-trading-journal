/** Everything on Ownit's page as the add-on last read it, as Home and the Terminal list it: the coaches' and the owner's own. */
import { mineOf, running, sameCoin, sameName, type FollowTrade, type OwnitOrder, type OwnitPage, type OwnitPosition } from "@shared/ownit-follow";
import { opener, type Opener } from "@shared/opened-by";
import type { OwnTrades } from "@shared/ownit-own";
import { isHand } from "@shared/propr-desk";
import type { LiveTrade } from "@shared/propr-live";
import type { Row } from "./home-trade";

export const OWNIT = "Ownit";
/** What /api/call-sheet/ownit/live says that a list needs. */
export type OwnitShown = { on: boolean; readAt: number | null; trades: FollowTrade[]; page: OwnitPage | null; missed?: { at: number; text: string } | null; own?: OwnTrades | null };

/** There is something to list, or to wait for. A page not read for half a day says nothing of now: the Accounts board lets it go then too. */
export const ownitListed = (d: OwnitShown, now = Date.now()): boolean => d.on || running(d).length > 0 || (!!d.page && now - d.page.at < 12 * 3600_000 && d.page.positions.length + d.page.orders.length > 0);
/** No browser reads it now, or it cannot be read: what is listed may have changed since. */
export const ownitStale = (d: OwnitShown, now = Date.now()): boolean => ownitListed(d, now) && now - (d.page?.at ?? 0) > (d.on || running(d).length ? 5 : 10) * 60_000;

/** How old the list is, once it is old, and what keeps it from being read now: that is told again every six minutes while a browser tries. */
export function ownitAge(d: OwnitShown, now = Date.now()): string | null {
  if (!d.page || !ownitStale(d, now)) return null;
  const min = Math.floor((now - d.page.at) / 60_000);
  const ago = min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  return `Ownit as of ${ago} ago${d.missed && d.missed.at > d.page.at && now - d.missed.at < 10 * 60_000 ? `: ${d.missed.text}` : ""}`;
}

/** Whether another account did not answer. An Ownit page read a while ago, as it is away from his computer, says nothing against theirs. */
export const otherIssues = (issues: string[], listed: boolean): boolean => issues.some((x) => x !== OWNIT || !listed);

const px = (v: string | null | undefined) => (v == null ? null : Number(v));
const nameOf = (at: { coin: string; long: boolean }) => `ownit:${at.coin}:${at.long ? "long" : "short"}`;
type OpenRow = Row & { opened?: number };

/** A position at the price of its market now; without one, at the page's own. */
export function ownitMarked(r: OpenRow, now?: number): OpenRow {
  // One far from the page's is of another market with the same short name.
  const mark = now != null && (!r.mark || Math.abs(now / r.mark - 1) < 0.3) ? now : r.mark;
  if (mark == null || r.price == null || r.size == null) return r;
  const pnl = (mark - r.price) * r.size * (r.side === "short" ? -1 : 1);
  return { ...r, mark, pnl, r: r.initialRisk ? pnl / r.initialRisk : null };
}

/** `propr`: its trades by the same id, for the name the coach gave the market. */
export function ownitRows(d: OwnitShown, propr: Pick<LiveTrade, "id" | "instrument" | "gap" | "forced">[] = []): { open: OpenRow[]; waiting: Row[] } {
  const open: OpenRow[] = [];
  const waiting: Row[] = [];
  if (!d.page) return { open, waiting };
  const { positions, orders } = d.page;
  // Whose is whose is told as the follower tells it.
  const theirs = new Map<OwnitPosition | OwnitOrder, FollowTrade>();
  for (const t of running(d)) {
    const { pos, order } = mineOf(t, d.page);
    if (pos) theirs.set(pos, t);
    if (order) theirs.set(order, t);
  }
  // The owner's own by the name the Accounts board has for it: there the same trade elsewhere is found.
  const own = (at: { coin: string; long: boolean }, open: boolean, entry: number | null) => (d.own?.list ?? []).find((t) => t.open === open && t.coin === at.coin && t.long === at.long && t.entry === entry);
  const its = (at: { long: boolean }) => ({ source: OWNIT, href: "/calls/propr", side: at.long ? "long" : "short" });
  const by = (t?: FollowTrade): Opener[] => [t ? opener(t.source, isHand(t.id) || !!propr.find((x) => x.id === t.id)?.forced) : { me: true }];
  const used = new Map<string, number>();
  /** The same name in every reading; a second one just like it is counted. */
  const named = (o: OwnitOrder) => {
    const k = [nameOf(o), o.kind, o.price, o.size].join(":");
    const n = (used.get(k) ?? 0) + 1;
    used.set(k, n);
    return n > 1 ? `${k}:${n}` : k;
  };
  const leaves = (o: OwnitOrder) => o.kind === "stop" || o.kind === "target" || o.kind === "close";

  for (const p of positions) {
    const t = theirs.get(p);
    const call = t && propr.find((x) => x.id === t.id);
    const key = nameOf(p);
    const beside = orders.filter((o) => sameCoin(o.coin, p.coin) && sameName(o.coin, p.coin));
    const exits = beside.filter((o) => leaves(o) && o.long === p.long);
    const nearest = (kind: "stop" | "target") => {
      const at = exits.filter((o) => o.kind === kind && Number(o.price) > 0).map((o) => Number(o.price));
      return at.length ? (p.long === (kind === "stop") ? Math.max(...at) : Math.min(...at)) : null;
    };
    const entry = Number(p.entry);
    const mine = t ? undefined : own(p, true, entry);
    // The 1 of its R, as the Accounts board has it: the stop it was got into with.
    const first = mine?.first.stop ?? mine?.stop;
    const each = first == null ? 0 : (entry - first) * (p.long ? 1 : -1);
    const stop = t && t.bare ? null : t?.observedStop ?? px(p.stop) ?? nearest("stop");
    // Stops for more than is on: one is of an order still waiting, and the position's own is the one the page gives it.
    const more = p.stop != null && exits.filter((o) => o.kind === "stop").reduce((n, o) => n + o.size, 0) > p.size * 1.001;
    open.push(ownitMarked({
      ...its(p), key, by: by(t), refs: [t?.id ?? mine?.ref ?? key], market: call?.instrument ?? p.coin, coin: p.coin, gap: call?.gap, opened: t?.openedAt, price: entry, entry, size: p.size,
      stop, target: px(p.target) ?? nearest("target"), mark: Number(p.mark), initialRisk: t?.risk ?? (each > 0 ? each * mine!.whole : undefined),
      ...(t && t.bare ? { liveRisk:null } : more ? { liveRisk: (entry - stop!) * p.size * (p.long ? 1 : -1) } : {}),
      // Of a kind the page does not name: it may be a stop.
      guarded: beside.some((o) => o.kind === "other"),
    }));
    for (const o of exits) waiting.push({ ...its(p), key: named(o), parent: key, market: o.coin, kind: o.kind === "close" ? "limit" : o.kind, price: px(o.price), size: o.size || null });
  }
  for (const o of orders) {
    const price = px(o.price);
    if (o.kind === "limit") {
      const t = theirs.get(o);
      const key = named(o);
      // The page does not say whether a part filled is still in its size.
      waiting.push({ ...its(o), key, by: by(t), refs: [t?.id ?? own(o, false, price)?.ref ?? key], pending: true, kind: "entry", market: o.coin, coin: t?.coin ?? o.coin, price, entry: price, size: o.filled > 0 ? t?.pendingQty ?? null : o.size, stop: px(o.stop), target: px(o.target) });
    } else if (o.kind === "other" || !positions.some((p) => p.long === o.long && sameCoin(o.coin, p.coin) && sameName(o.coin, p.coin)))
      waiting.push({ ...its(o), key: named(o), market: o.coin, kind: o.kind === "close" ? "limit" : o.kind === "other" ? "order" : o.kind, price, size: o.size || null });
  }
  return { open, waiting };
}
