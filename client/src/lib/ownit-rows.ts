/** Everything on Ownit's page as the add-on last read it, as Home and the Terminal list it: the coaches' and the owner's own. */
import { running, type FollowTrade, type OwnitOrder, type OwnitPosition } from "@shared/ownit-follow";
import type { LiveTrade } from "@shared/propr-live";
import type { Row } from "./home-trade";

export const OWNIT = "Ownit";
/** What /api/call-sheet/ownit/live says that a list needs. */
export type OwnitPage = { on: boolean; readAt: number | null; trades: FollowTrade[]; page: { positions: OwnitPosition[]; orders: OwnitOrder[] } | null };

/** The page is read only while the coaches are followed, or a trade of theirs still runs: what it said before that is not claimed. */
export const ownitRead = (d: OwnitPage): boolean => d.on || running(d).length > 0;
/** The browser that reads it is closed, or cannot. */
export const ownitStale = (d: OwnitPage, now = Date.now()): boolean => ownitRead(d) && now - (d.readAt ?? 0) > 5 * 60_000;

const short = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
const px = (v: string | null | undefined) => (v == null ? null : Number(v));
const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-3;

/** `propr`: its trades by the same id, for the name the coach gave the market. */
export function ownitRows(d: OwnitPage, propr: Pick<LiveTrade, "id" | "instrument" | "gap">[] = [], now = Date.now()): { open: (Row & { opened?: number })[]; waiting: Row[] } {
  const open: (Row & { opened?: number })[] = [];
  const waiting: Row[] = [];
  if (!d.page || !ownitRead(d)) return { open, waiting };
  const { positions, orders } = d.page;
  const old = ownitStale(d, now);
  const theirs = (at: { coin: string; long: boolean }, is: (t: FollowTrade) => boolean) => running(d).find((t) => t.state !== "new" && t.long === at.long && short(t.coin) === short(at.coin) && is(t));
  const its = (at: { coin: string; long: boolean }) => ({ source: OWNIT, href: "/calls/propr", side: at.long ? "long" : "short" });
  const used = new Map<string, number>();
  /** The same name in every reading; a second one just like it is counted. */
  const named = (...what: (string | boolean)[]) => {
    const k = ["ownit", ...what].join("-");
    const n = (used.get(k) ?? 0) + 1;
    used.set(k, n);
    return n > 1 ? `${k}-${n}` : k;
  };
  const sideOf = (at: { long: boolean }) => (at.long ? "long" : "short");

  for (const p of positions) {
    const t = theirs(p, (x) => x.last?.entry === p.entry && same(p.size, x.last.size));
    const call = t && propr.find((x) => x.id === t.id);
    const key = named(p.coin, sideOf(p));
    const exits = orders.filter((o) => o.long === p.long && short(o.coin) === short(p.coin) && (o.kind === "stop" || o.kind === "target" || o.kind === "close"));
    const nearest = (kind: "stop" | "target") => {
      const at = exits.filter((o) => o.kind === kind && Number(o.price) > 0).map((o) => Number(o.price));
      return at.length ? (p.long === (kind === "stop") ? Math.max(...at) : Math.min(...at)) : null;
    };
    const entry = Number(p.entry);
    const mark = Number(p.mark);
    const pnl = old ? undefined : (mark - entry) * p.size * (p.long ? 1 : -1);
    open.push({
      ...its(p), key, refs: [t?.id ?? key], market: call?.instrument ?? p.coin, gap: call?.gap, opened: t?.openedAt, price: entry, entry, size: p.size,
      stop: px(p.stop) ?? nearest("stop"), target: px(p.target) ?? nearest("target"), mark: old ? undefined : mark, pnl, r: t && t.risk > 0 && pnl != null ? pnl / t.risk : null, initialRisk: t?.risk,
    });
    for (const o of exits) waiting.push({ ...its(p), key: named(o.coin, sideOf(o), o.kind, o.price ?? "", String(o.size)), parent: key, market: o.coin, kind: o.kind === "close" ? "limit" : o.kind, price: px(o.price), size: o.size });
  }
  for (const o of orders) {
    if (o.kind !== "limit") continue;
    const t = theirs(o, (x) => px(o.price) != null && same(Number(o.price), x.entry) && o.size <= x.size * 1.001);
    const key = named(o.coin, sideOf(o), "limit", o.price ?? "", String(o.size));
    const price = px(o.price);
    // The page does not say whether a part filled is still in its size.
    waiting.push({ ...its(o), key, refs: [t?.id ?? key], pending: true, kind: "entry", market: o.coin, coin: t?.coin ?? o.coin, price, entry: price, size: o.filled > 0 ? null : o.size, stop: px(o.stop), target: px(o.target) });
  }
  return { open, waiting };
}
