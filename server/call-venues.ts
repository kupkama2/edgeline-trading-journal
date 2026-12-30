import type { Express } from "express";
import { z } from "zod";
import { candidate, forCall, originSchema, rowsByReceipt, venueRecord, type JournalRow, type Origin, type VenueReceipt } from "@shared/call-venues";
import type { CoachTrade, CallDoc } from "@shared/call-sheet-view";
import { LADDER_MAX_BITS } from "@shared/ladder";
import { sql } from "./db";
import { callSheetStore, storageFor } from "./storage";

const endpoint = "/api/call-sheet/venue-links";
const positive = z.number().int().positive();
const count = positive.max(LADDER_MAX_BITS);
const request = z.object({
  origin: originSchema,
  receipt: z.union([
    z.object({ kind: z.literal("manual"), tradeId: positive }).strict(),
    z.object({ kind: z.literal("ownit"), submitted: count, total: count }).strict().refine(r => r.submitted <= r.total),
  ]),
}).strict();

async function sourceExists(o: Origin) {
  const row = await callSheetStore.get(o.kind === "trade" ? "trades" : "calls", o.id, true);
  if (!row) return false;
  if (o.kind === "trade") {
    const t: CoachTrade = JSON.parse(row.body);
    return t.source === o.coach && t.instrument === o.instrument && (t.side ?? t.direction) === o.side &&
      (!o.postId || t.postId === o.postId);
  }
  const doc: CallDoc = JSON.parse(row.body);
  return doc.items?.some(item => forCall(o, o.id, doc.source, item)) ?? false;
}

// Independent evidence only. Never write call documents or wake a trading loop.
export async function saveVenueReceipt(userId: number, o: Origin, receipt: VenueReceipt) {
  if (!await sourceExists(o)) return false;
  const manual = receipt.kind === "manual" ? receipt.tradeId : null;
  if (manual != null) {
    const t = await storageFor(userId).getTrade(manual);
    if (!t || !candidate(o,t)) return false;
  }
  const rows = await sql`INSERT INTO call_venue_links (user_id, at, origin, receipt, manual_trade)
    VALUES (${userId}, ${new Date().toISOString()}, ${JSON.stringify(o)}, ${JSON.stringify(receipt)}, ${manual})
    ON CONFLICT (user_id, manual_trade) DO UPDATE SET at = excluded.at, origin = excluded.origin, receipt = excluded.receipt RETURNING id`;
  return rows.length === 1;
}

export async function venueLinks(userId: number) {
  const links = await sql<{id:number; at:string; origin:string; receipt:string}[]>`
    SELECT id, at, origin, receipt FROM call_venue_links WHERE user_id = ${userId} ORDER BY id DESC`;
  if (!links.length) return [];
  const resolved = links.map(l => ({...l, origin: JSON.parse(l.origin) as Origin, receipt: JSON.parse(l.receipt) as VenueReceipt}));
  const ids = resolved.flatMap(({receipt:r}) => r.kind === "manual" ? [r.tradeId] : []);
  const accounts = [...new Set(resolved.flatMap(({receipt:r}) => r.kind === "hl" ? [r.account] : []))];
  // What was over before the first of them was sent is none of theirs.
  const from = new Date(Math.min(...resolved.map((l) => Date.parse(l.at))) - 86_400_000).toISOString();
  const journal = !ids.length && !accounts.length ? [] : await sql<JournalRow[]>`
    SELECT id, symbol, direction, status, paper, account, external_id AS "externalId", paused_at AS "pausedAt", terminal
    FROM trades WHERE user_id = ${userId} AND paper = false AND
      (id IN ${sql([0, ...ids])} OR (account IN ${sql(["", ...accounts])} AND (terminal IS NOT NULL OR external_id LIKE 'hl%')
        AND (status IN ('open', 'pending') OR entry_time >= ${from} OR exit_time >= ${from})))`;
  const about = rowsByReceipt(journal);
  return resolved.flatMap(l => venueRecord(l.id,l.at,l.origin,l.receipt,about(l.receipt)) ?? []);
}

// Registered behind the same owner check as the Call Sheet. Only the server can record an HL acknowledgment.
export function registerVenueLinks(app: Express) {
  app.get(endpoint, async (req,res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await venueLinks(req.userId!));
  });
  app.post(endpoint, async (req,res) => {
    const body = request.safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    const ok = await saveVenueReceipt(req.userId!,body.data.origin,body.data.receipt);
    res.sendStatus(ok ? 201 : 409);
  });
  app.delete(endpoint + "/:id", async (req,res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.sendStatus(400);
    const result = await sql`DELETE FROM call_venue_links WHERE id = ${id.data} AND user_id = ${req.userId!}
      AND manual_trade IS NOT NULL RETURNING id`;
    res.sendStatus(result.length ? 204 : 404);
  });
}
