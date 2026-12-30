/** The trades that are over, of every account and the journal, as Home lists them. */
import type { Board } from "@shared/accounts";
import { plannedRisk, positionLedger } from "@shared/fills";
import { computeMetrics, isSettled, positionQty } from "@shared/metrics";
import { opener } from "@shared/opened-by";
import { isHand } from "@shared/propr-desk";
import { ownEntry, type LiveTrade } from "@shared/propr-live";
import type { AccountSettings, TradeWithTags } from "@shared/schema";
import { COACHES_HL, type HlCoachLive } from "./coach-rows";
import type { Row } from "./home-trade";
import { asOne, gapOn } from "./one-trade";
import { moneyOf } from "./open-risk";
import { OWNIT, type OwnitShown } from "./ownit-rows";

/** `mark`: the price it was got out at, on average. `about`: its result is by the price a moment before it was gone. */
export type ClosedRow = Row & { opened?: number; closed: number; about?: boolean; places?: ClosedRow[]; /** On since then at the latest, where the page it was read off tells no time of its own. */ since?: number };
type With = Board["with"];

/** The journal has a trade of a followed wallet a little earlier or later than the account's own record. */
const SAME = 10 * 60_000;
/** Ownit's page may be read this long after the trade is on there. */
const LATE = 5 * 60_000;

/** What it was sold at on average: by its orders, or else by what it made. */
function exitOf(t: LiveTrade, entry: number): number | undefined {
  const out = Object.values(t.did ?? {}).filter((d) => d.out && d.q > 0);
  const sold = out.reduce((n, d) => n + d.q, 0);
  if (sold > 0) return out.reduce((n, d) => n + d.q * d.px, 0) / sold;
  return t.pnl != null && t.qty ? entry + ((t.ticket.side === "short" ? -1 : 1) * t.pnl) / t.qty : undefined;
}
/** One that Edgeline sent, on Propr or the coaches' Hyperliquid account. */
function sentRow(t: LiveTrade, at: Pick<Row, "key" | "source" | "href" | "venue">): ClosedRow[] {
  if (t.state !== "done" || !t.filledAt || !t.closedAt) return [];
  const k = t.ticket;
  const entry = Object.values(t.did ?? {}).some((d) => !d.out && d.q > 0) ? ownEntry(t) : t.fill ?? k.entry;
  const pnl = t.pnl ?? null;
  return [{ ...at, refs: [t.id], by: [opener(t.source, isHand(t.id) || !!t.forced)], market: t.instrument, gap: t.gap, side: k.side, opened: t.filledAt, closed: t.closedAt,
    price: entry, size: t.qty ?? k.size, stop: k.stop, target: t.mine?.target ?? (t.noTarget ? null : k.target), mark: exitOf(t, entry), pnl, r: pnl != null && k.risk > 0 ? pnl / k.risk : null, initialRisk: k.risk || undefined }];
}

export interface ClosedOf {
  journal?: TradeWithTags[];
  settings?: Pick<AccountSettings, "name" | "wallet" | "kind" | "feeMode" | "takerFee">[];
  propr?: LiveTrade[];
  coaches?: Pick<HlCoachLive, "trades" | "sub"> | null;
  ownit?: Pick<OwnitShown, "trades" | "own"> | null;
  with?: With;
}
/** One row for each account a trade was on. */
export function closedPlaces({ journal = [], settings, propr = [], coaches, ownit, with: beside }: ClosedOf): ClosedRow[] {
  const rows: ClosedRow[] = [];
  /** His own: for the coach whose call it was put with, if any. */
  const his = (ref: string) => [opener(beside?.[ref]?.source, true)];
  const theirs = (coaches?.trades ?? []).filter((t) => t.state === "done" && t.filledAt && t.closedAt);
  const sub = coaches?.sub?.toLowerCase();
  const followed = new Set((settings ?? []).filter((s) => sub && s.wallet?.toLowerCase() === sub).map((s) => s.name));
  /** Each of theirs is one of the journal's at most: the nearest to it. */
  const twice = new Set<number>();
  for (const x of followed.size ? theirs : []) {
    const off = (t: TradeWithTags) => Math.abs(Date.parse(t.exitTime ?? "") - x.closedAt!);
    const name = (coin: string) => coin.split(":").pop()!.toUpperCase();
    const [its] = journal.filter((t) => t.account && followed.has(t.account) && !twice.has(t.id) && t.direction === x.ticket.side && name(t.symbol) === name(x.ticket.coin) && off(t) < SAME).sort((a, b) => off(a) - off(b));
    if (its) twice.add(its.id);
  }
  for (const t of journal) {
    if (twice.has(t.id) || t.paper || !isSettled(t)) continue;
    const closed = Date.parse(t.exitTime ?? t.entryTime);
    if (!Number.isFinite(closed)) continue;
    const m = computeMetrics(t);
    const ref = "journal:" + t.id;
    rows.push({ venue: moneyOf(settings, t.account).venue, key: "journal-" + t.id, refs: [ref], by: his(ref), href: "/trade/" + t.id, source: t.account ? t.account + " · Journal" : "Journal", market: t.symbol, side: t.direction,
      opened: Date.parse(t.entryTime) || undefined, closed, price: t.scalp ? null : t.fills?.length ? positionLedger(t).avgEntry : t.entryPrice, size: t.scalp ? null : positionQty(t), multiplier: t.pointValue ?? 1,
      stop: t.initialStop, target: t.initialTarget, mark: t.exitPrice ?? undefined, pnl: m.actualPnL, r: m.actualR, initialRisk: plannedRisk(t) ?? undefined });
  }
  for (const t of propr) rows.push(...sentRow(t, { key: `propr-${t.id}-${t.at}`, venue: "propr", source: "Propr", href: `/calls/propr/trade:${encodeURIComponent(t.id)}` }));
  for (const t of theirs) rows.push(...sentRow(t, { key: `hl-${t.id}-${t.at}`, venue: "hl", source: COACHES_HL, href: `/calls/hyperliquid/trade:${encodeURIComponent(t.id)}` }));
  const at = { venue: "ownit" as const, source: OWNIT, href: "/calls/propr" };
  for (const t of ownit?.trades ?? []) {
    // One it never held was only an order. What it made there is not told.
    if (t.state !== "done" || !t.held || !t.doneAt) continue;
    const call = propr.find((x) => x.id === t.id);
    rows.push({ ...at, key: `ownit-${t.id}-${t.at}`, refs: [t.id], by: [opener(t.source, isHand(t.id) || !!call?.forced)], market: call?.instrument ?? t.coin, gap: call?.gap, side: t.long ? "long" : "short",
      opened: t.openedAt, closed: t.doneAt, price: t.fill ?? t.entry, size: t.held, stop: t.stop, target: t.target, pnl: null, r: null, initialRisk: t.risk });
  }
  for (const t of ownit?.own?.closed ?? []) {
    const stop = t.first.stop ?? t.stop;
    const each = stop == null ? 0 : (t.entry - stop) * (t.long ? 1 : -1);
    const risk = each > 0 ? each * t.whole : undefined;
    rows.push({ ...at, key: `${t.ref}-${t.closed}`, refs: [t.ref], by: his(t.ref), market: t.coin, side: t.long ? "long" : "short", opened: t.before ? undefined : t.filled ?? t.since, since: t.filled ?? t.since, closed: t.closed,
      price: t.entry, size: t.whole, stop, target: t.first.target ?? t.target, mark: t.pnl == null ? undefined : t.mark, pnl: t.pnl, r: t.pnl != null && risk ? t.pnl / risk : null, initialRisk: risk, about: t.pnl != null || undefined });
  }
  for (const r of rows) r.copied = r.venue === "hl" && !!r.by?.some((o) => o.coach);
  return rows.sort((a, b) => b.closed - a.closed);
}

/**
 * The same trade on several accounts as one row, by the call or trade each is with. One call can have been traded
 * more than once: only what was on at the same time, on different accounts, is one trade. It closed where its result is from. The last closed first.
 */
export function closedTogether(places: ClosedRow[], beside?: With): ClosedRow[] {
  // When it began is not always known: it was on at least as it ended.
  const on = (p: ClosedRow) => ({ from: p.since ?? p.opened ?? p.closed, to: p.closed });
  const groups = new Map(places.map((p) => [p, [p]]));
  const byCall = new Map<string, ClosedRow[]>();
  for (const p of places) {
    const id = beside?.[p.refs![0]]?.id ?? p.refs![0];
    byCall.set(id, [...(byCall.get(id) ?? []), p]);
  }
  const apart = (a: ClosedRow, b: ClosedRow) => Math.max(0, on(a).from - on(b).to, on(b).from - on(a).to);
  // A short one may have been over elsewhere before Ownit's page was read. Two on one account are two trades: joined, one would hide what the other made.
  const fits = (a: ClosedRow, b: ClosedRow) => a.source !== b.source && apart(a, b) <= (a.source === OWNIT || b.source === OWNIT ? LATE : 0);
  const pairs = Array.from(byCall.values()).flatMap((all) => all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => (fits(a, b) ? [{ a, b, apart: apart(a, b), ends: Math.abs(a.closed - b.closed) }] : []))));
  // The nearest first.
  for (const { a, b } of pairs.sort((x, y) => x.apart - y.apart || x.ends - y.ends)) {
    const [one, two] = [groups.get(a)!, groups.get(b)!];
    if (one === two || !one.every((x) => two.every((y) => fits(x, y)))) continue;
    one.push(...two);
    for (const p of two) groups.set(p, one);
  }
  return Array.from(new Set(groups.values())).map((group) => {
    const list = places.filter((p) => group.includes(p));
    if (list.length === 1) return list[0];
    const row = asOne<ClosedRow>(list);
    const lead = list.find((p) => p.key === row.lead)!;
    const by = gapOn(lead, row) - (row.gap ?? 0);
    return { ...row, closed: lead.closed, mark: lead.mark == null ? undefined : lead.mark + by, about: lead.about };
  }).sort((a, b) => b.closed - a.closed);
}
