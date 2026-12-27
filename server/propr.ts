import { delayedSignal, LATE_SIGNAL } from "@shared/intake-delay";
/**
 * The pilot on Propr, in TEST MODE: every new coach call is judged by the account's rules (shared/propr.ts) and
 * the answer is kept, with the orders it would be, in the Call Sheet's `meta/propr`. There is no code here that
 * sends an order.
 *
 * `PROPR_TEST=off` stops it. `PROPR_SIZE` is the account's size in dollars (5000 unless set). With a key
 * saved, the page also says whether Propr answers to it; that is one read of the account list, nothing else.
 */
import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import { PROPR_LOOK_MS, proprBook, proprJudge, proprOrders, ulidOf, withDecision, type ProprDecision, type ProprDoc, type ProprMarket } from "@shared/propr";
import { dayHolds } from "@shared/propr-live";
import { HL_TRADFI } from "@shared/call-sheet";
import { postedAtSec } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { callSheetGen, callSheetStore } from "./storage";
import { fetchAllMidsNow } from "./hyperliquid";
import { hlMarket, HlExchangeError } from "./hl-trade";
import { metered } from "./meter";
import { readPilot } from "./pilot";
import { proprKey } from "./propr-api";

const SIZE = () => Number(process.env.PROPR_SIZE) || 5000;
const BASE = () => (process.env.PROPR_BASE || "https://api.propr.xyz/v1").replace(/\/+$/, "");
export const proprTestOn = () => process.env.PROPR_TEST !== "off";

export async function readPropr(): Promise<ProprDoc | null> {
  const row = await callSheetStore.get("meta", "propr");
  if (!row) return null;
  // Left to throw: a record that cannot be read must not be started over.
  const d = JSON.parse(row.body) as ProprDoc;
  if (!Array.isArray(d.decisions)) throw new Error("meta/propr is not readable");
  return d;
}

/** The market of a call, or null when it is not one of Hyperliquid's own coins. Throws when the venue did not answer. */
async function marketOf(instrument: string, mids: Record<string, number>): Promise<ProprMarket | null> {
  if (HL_TRADFI[instrument]) return null;
  try {
    const m = await hlMarket(instrument);
    return { coin: m.coin, szDecimals: m.szDecimals, mid: mids[m.coin] };
  } catch (err) {
    if (err instanceof HlExchangeError) return null;
    throw err;
  }
}

/** One pass over the calls not decided yet. Returns the new decisions. */
export async function runPropr(now = Date.now()): Promise<ProprDecision[]> {
  const kept = await readPropr();
  let doc: ProprDoc = { from: Math.floor(now / 1000), decisions: [], ...kept, size: SIZE() };
  const since = Math.max(doc.from, (now - PROPR_LOOK_MS) / 1000);
  const seen = new Set(doc.decisions.map((d) => d.id));
  const fresh: { t: CoachTrade; posted: number }[] = [];
  for (const row of await callSheetStore.list("trades")) {
    if (seen.has(row.id)) continue;
    let t: CoachTrade;
    try {
      t = { ...(JSON.parse(row.body) as CoachTrade), id: row.id };
    } catch {
      continue;
    }
    const posted = postedAtSec(t);
    // A followed wallet's own fills are not a coach's call.
    if (posted == null || posted < since || t.wallet === true) continue;
    fresh.push({ t, posted });
  }
  fresh.sort((a, b) => a.posted - b.posted);
  const out: ProprDecision[] = [];
  if (fresh.length) {
    const [mids, pilot] = await Promise.all([fetchAllMidsNow(), readPilot()]);
    for (const { t } of fresh) {
      const over = t.status !== "planned" && t.status !== "open";
      const book = proprBook(doc, pilot?.positions ?? [], now);
      let { ticket, why } = over ? { ticket: null, why: "over before it was seen" as string | null } : delayedSignal(t) ? {ticket:null, why:LATE_SIGNAL} : proprJudge(t, await marketOf(t.instrument, mids), doc.size, book, now);
      if (ticket && !dayHolds(doc.size, book, ticket.risk)) [ticket, why] = [null, "could pass the day's limit"];
      const d: ProprDecision = { id: t.id, at: new Date(now).toISOString(), source: String(t.source ?? ""), instrument: t.instrument, side: String(t.side ?? ""), ticket, why };
      doc = withDecision(doc, d);
      out.push(d);
    }
  }
  if (out.length || !kept) await callSheetStore.set("meta", "propr", JSON.stringify(doc), new Date(now).toISOString());
  return out;
}

let running = false;
let readTo = -1;
/** The clock's tick: nothing is read unless the Call Sheet changed since the last pass. */
export async function proprTick(now = Date.now()): Promise<void> {
  const gen = callSheetGen.docs;
  if (!proprTestOn() || running || gen === readTo) return;
  running = true;
  try {
    await runPropr(now);
    // Set only when the pass went through: one that failed is tried again on the next tick.
    readTo = gen;
  } finally {
    running = false;
  }
}

/** The orders a decision would be, the same every time they are asked for. */
export function ordersOf(d: ProprDecision, accountId = "test") {
  if (!d.ticket) return null;
  const ms = Date.parse(d.at);
  return proprOrders(accountId, d.ticket, (part) => ulidOf(ms, createHash("sha256").update(`${accountId}:${d.id}:${part}`).digest()));
}

let link: { at: number; ok: boolean; text: string } | null = null;
/** Whether Propr answers to the key, asked at most every ten minutes. Null without a key. */
async function proprLink(now = Date.now()): Promise<{ ok: boolean; text: string } | null> {
  const key = await proprKey();
  if (!key) return null;
  if (link && now - link.at < 600_000) return link;
  try {
    const res = metered("propr", await fetch(`${BASE()}/challenge-attempts?status=active`, { headers: { "X-API-Key": key, accept: "application/json" }, signal: AbortSignal.timeout(10_000) }));
    const body = res.ok ? ((await res.json()) as { data?: unknown[] }) : null;
    const n = Array.isArray(body?.data) ? body.data.length : 0;
    link = { at: now, ok: res.ok && n > 0, text: !res.ok ? `Propr answered ${res.status}` : n ? "Propr connected" : "Propr: no active account" };
  } catch {
    link = { at: now, ok: false, text: "Propr did not answer" };
  }
  return link;
}

/** Behind the Call Sheet's door, like the pilot. */
export function registerProprRoutes(app: Express): void {
  app.get("/api/call-sheet/propr", async (_req: Request, res: Response) => {
    const doc = await readPropr();
    res.setHeader("Cache-Control", "private, no-cache");
    const l = await proprLink();
    res.json({
      on: proprTestOn(),
      link: l && { ok: l.ok, text: l.text },
      size: doc?.size ?? SIZE(),
      decisions: (doc?.decisions ?? []).map((d) => ({ ...d, orders: ordersOf(d) })),
    });
  });
}
