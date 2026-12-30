import type { Request, Response } from "express";
import { boardOf, hlView, joinHand, liveView, ownitView, withOf, type AccountView, type Board, type Call, type HandTrade, type Said } from "@shared/accounts";
import type { CoachTrade } from "@shared/call-sheet-view";
import { positionLedger } from "@shared/fills";
import { positionQty } from "@shared/metrics";
import { hlHand } from "@shared/hl-own";
import { ownitHand } from "@shared/ownit-own";
import { PROPR_FEE, gotInAt, saidSec } from "@shared/propr";
import { currentStop } from "@shared/stops";
import { receiptOwners } from "@shared/call-venues";
import { venueLinks } from "./call-venues";
import { coachHlOn, readHl } from "./coach-hl";
import { readFollow } from "./ownit-follow";
import { proprLiveOn, proprReadAt, readLive } from "./propr-live";
import { accounts, callSheetStore, storageFor } from "./storage";

/** The owner's own word, and what was found by the prices. */
const SAID = ["server", "sameTrade"] as const;
const FOUND = ["server", "sameTradeFound"] as const;
async function read<T extends object>(at: typeof SAID | typeof FOUND): Promise<T> {
  const row = await callSheetStore.get(at[0], at[1], true);
  return row ? (JSON.parse(row.body) as T) : ({} as T);
}
/** The newest last: those of long ago are let go. */
const keep = (at: typeof SAID | typeof FOUND, all: Record<string, string | null>) => callSheetStore.set(at[0], at[1], JSON.stringify(Object.fromEntries(Object.entries(all).slice(-300))), new Date().toISOString());
/** The coaches' calls, as a trade could have been placed for one. */
async function readCalls(now: number, known: Set<string>): Promise<Call[]> {
  return (await callSheetStore.list("trades")).flatMap((r) => {
    let t: CoachTrade | null = null;
    try {
      t = JSON.parse(r.body) as CoachTrade | null;
    } catch {
      // One call that cannot be read is no reason to show no trade at all.
    }
    if (!t || typeof t.instrument !== "string" || typeof t.entry !== "number") return [];
    const at = saidSec(t);
    if (at == null || (now - at * 1000 > 60 * 86_400_000 && !known.has(r.id)) || !t.side || !t.entry || t.wallet) return [];
    return [{ id: r.id, source: t.source, symbol: t.instrument, side: t.side, entry: t.entry, stop: typeof t.stopInitial === "number" ? t.stopInitial : t.stop, target: t.target, at: at * 1000, to: t.status === "open" || t.status === "planned" ? now : (typeof t.closedAt === "string" && Date.parse(t.closedAt)) || (gotInAt(t, now) ?? at * 1000) }];
  });
}
/** What these coaches are called. */
async function readNames(of: string[]): Promise<Record<string, string>> {
  try {
    const { sources = {} } = JSON.parse((await callSheetStore.get("meta", "sources"))?.body ?? "{}") as { sources?: Record<string, { name?: string }> };
    return Object.fromEntries(Array.from(new Set(of)).flatMap((id) => (sources[id]?.name ? [[id, sources[id].name!]] : [])));
  } catch {
    // Without their names the trades are listed all the same.
    return {};
  }
}
/** What runs on the owner's own Hyperliquid wallets, as the journal follows it. Not the coaches' own (`sub`): that one has a record. */
async function readHand(now: number, sub?: string | null): Promise<HandTrade[]> {
  const owner = await accounts.owner();
  if (!owner) return [];
  const store = storageFor(owner.id);
  const [list, settings] = await Promise.all([store.listOnOrWaiting(), store.listAccountSettings()]);
  const hl = new Set(settings.filter((a) => a.wallet && a.wallet.toLowerCase() !== sub?.toLowerCase()).map((a) => a.name));
  return list.flatMap((t) => {
    if (t.paper || !t.account || !hl.has(t.account) || !(t.entryPrice > 0) || t.initialStop == null || (t.status !== "open" && t.status !== "pending")) return [];
    const open = t.status === "open";
    // One the journal filled in itself is no target of his.
    const target = t.targetSource === "default" ? null : t.initialTarget;
    const on = open && t.fills?.length ? positionLedger(t) : null;
    const [entry, qty] = [on?.avgEntry ?? t.entryPrice, on?.openQty ?? positionQty(t)];
    if (!(qty > 0)) return [];
    const paid = positionQty(t) * t.entryPrice;
    return [{ ref: `journal:${t.id}`, account: "hl" as const, book: t.account, open, symbol: t.symbol, side: t.direction, entry, qty, whole: positionQty(t), stop: t.initialStop, target, now: currentStop(t), moved: { stop: currentStop(t), target }, at: Date.parse(t.entryTime), ...(open ? {} : { to: now }), fee: open && t.fees ? Math.min(t.fees / paid, PROPR_FEE) : PROPR_FEE }];
  });
}

/** Every account's coach trades on one board, those the owner placed himself with the call they are of. Reads the records alone: no exchange is asked, and only what was found to be the same is written. */
export async function accountsRoute(_req: Request, res: Response) {
  res.set("Cache-Control", "private, no-cache");
  const now = Date.now();
  const [hl, ownit] = await Promise.all([readHl(), readFollow()]);
  const [live, enabled, hand, before, said] = await Promise.all([readLive(), proprLiveOn(), readHand(now, hl?.sub), read<Record<string, string>>(FOUND), read<Said>(SAID)]);
  const views: AccountView[] = [];
  if (live) views.push(liveView("propr", live, enabled, proprReadAt() || null, now));
  if (hl) views.push(hlView(hl, coachHlOn(), now));
  // It is shown once something of it was read.
  if (ownit.account || ownit.own) views.push(ownitView(ownit, now, live));
  // What an exchange answered to a sent call is known, not guessed from prices; the owner's own word still comes first.
  // One sent from a day's plan, from two calls, or from a call that is no more names no trade: its prices tell.
  // Asked for with nothing on too: what is over is listed by them.
  const receipts = _req.userId ? receiptOwners(await venueLinks(_req.userId).catch(() => [])) : {};
  const known = new Set([...Object.values(before), ...Object.values({ ...receipts, ...said }).filter((x) => x != null)]);
  const calls = await readCalls(now, known);
  const there = new Set(calls.map((c) => c.id));
  const identity: Said = { ...Object.fromEntries(Object.entries(receipts).filter(([, id]) => id && there.has(id))), ...said };
  const all = joinHand(views, [...hand, ...(hl ? hlHand(hl, coachHlOn(), now) : []), ...ownitHand(ownit, now)], calls, identity, before);
  if (Object.entries(all.found).some(([ref, row]) => before[ref] !== row)) await keep(FOUND, { ...before, ...all.found });
  const board = boardOf(all.views, all.loose);
  const sent = [...(live?.trades ?? []), ...(hl?.trades ?? []), ...ownit.trades];
  const source = new Map([...sent, ...calls].map((x) => [x.id, x.source]));
  const beside = withOf({ ...before, ...all.found }, identity, (id) => source.get(id));
  // Home lists what is over too, by the coach's name.
  const names = await readNames([...board.rows, ...sent, ...Object.values(beside)].flatMap((x) => x.source ?? []));
  res.json({ ...board, names, with: beside } satisfies Board);
}

/** The owner's word on a trade he placed himself: which row it belongs to, none (null), or as its prices say (left out). */
export async function sameTradeRoute(req: Request, res: Response) {
  const { ref, to } = (req.body ?? {}) as { ref?: unknown; to?: unknown };
  const ok = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 200;
  if (!ok(ref) || !/^(journal|me|ownit|coaches):/.test(ref) || (to != null && !ok(to)) || to === ref) return res.status(400).json({ message: "Only a trade you placed yourself can be moved." });
  const said = new Map(Object.entries(await read<Said>(SAID)));
  said.delete(ref);
  if (to !== undefined) said.set(ref, to as string | null);
  await keep(SAID, Object.fromEntries(said));
  res.json({ ok: true });
}
