/**
 * A coach's call for the chat: how it was read, what the owner made of it, where it stands on Propr; and the
 * owner's corrections, saved the way the trade's own page saves them.
 */
import type { CoachTrade } from "@shared/call-sheet-view";
import { condPatch, ownLevelsPatch, ownOf, reviewPatchOf, withOwn } from "@shared/call-sheet-trades";
import { callConfidence, confidenceSays } from "@shared/pilot";
import { proprHeld, reclaimSays, triggerOf } from "@shared/propr";
import type { ProprLive } from "@shared/propr-live";
import { applyCallWrites } from "./call-sheet-api";
import { callSheetStore } from "./storage";

const read = async (id: string): Promise<CoachTrade | null> => {
  const row = await callSheetStore.get("trades", id);
  if (!row) return null;
  try {
    return { ...(JSON.parse(row.body) as CoachTrade), id };
  } catch {
    return null;
  }
};

/** The latest calls on a market, newest first: enough to pick one. */
export async function callsOn(market: string): Promise<unknown[]> {
  const want = market.trim().toUpperCase();
  const out: CoachTrade[] = [];
  for (const r of await callSheetStore.list("trades")) {
    if (!r.body.toUpperCase().includes(`"${want}"`)) continue;
    try {
      const t = { ...(JSON.parse(r.body) as CoachTrade), id: r.id };
      if (String(t.instrument).toUpperCase() === want) out.push(t);
    } catch {
      /* not a call */
    }
  }
  return out
    .sort((a, b) => String(b.postedAt ?? b.date ?? "").localeCompare(String(a.postedAt ?? a.date ?? "")))
    .slice(0, 12)
    .map((t) => ({ id: t.id, coach: t.source, side: t.side, status: t.status, entry: t.entry ?? null, stop: t.stop ?? null, target: t.target ?? null, posted: t.postedAt ?? t.date ?? null, headline: t.headline ?? null }));
}

/** Where a call stands on the Propr account, in a few words. */
async function onPropr(id: string): Promise<unknown> {
  const row = await callSheetStore.get("meta", "proprLive");
  if (!row) return null;
  let doc: ProprLive;
  try {
    doc = JSON.parse(row.body) as ProprLive;
  } catch {
    return null;
  }
  const t = doc.trades?.find((x) => x.id === id);
  if (t) return { state: t.state === "resting" ? "order resting" : t.state === "open" ? "position open" : `ended: ${t.how ?? ""}`, market: t.ticket.coin, entry: t.ticket.entry, stop: t.stop, target: t.mine?.target ?? (t.noTarget ? null : t.ticket.target), size: t.ticket.size, riskDollars: t.ticket.risk, yourOwn: t.mine ?? null, result: t.pnl ?? null };
  const w = doc.waiting?.find((x) => x.id === id);
  if (w) return { state: "waiting", for: w.cond ?? (w.off != null ? `price within 10% of the entry, now ${(w.off * 100).toFixed(1)}% away` : "its market") };
  const d = doc.decisions?.find((x) => x.id === id);
  return d ? { state: "left out", why: d.why } : { state: "not looked at" };
}

export async function callOf(id: string): Promise<unknown | null> {
  const raw = await read(id);
  if (!raw) return null;
  const t = withOwn(raw);
  const conf = callConfidence(raw);
  // As it is checked: his own condition, when he set one, over the coach's.
  const rule = triggerOf(t);
  const own = ownOf(raw);
  const { own: _own, ...call } = raw as CoachTrade & { own?: unknown };
  return {
    call,
    reading: {
      confidence: conf.score,
      parts: confidenceSays(conf),
      workedOut: Array.isArray(raw.inferred) ? raw.inferred : [],
      waitsFor: raw.status === "planned" && typeof t.trigger === "string" ? t.trigger : null,
      coachSaidItWaitsFor: own.cond && typeof raw.trigger === "string" ? raw.trigger : undefined,
      checkedAs: raw.status === "planned" && rule ? (rule.close ? reclaimSays(rule.close, String(rule.price), rule.dir) : `price ${rule.dir} ${rule.price}`) : null,
    },
    yours: { heldFromPropr: proprHeld(raw), condition: own.cond?.said ?? null, entry: own.entry ?? null, stop: own.stop ?? null, target: own.target ?? null, comment: own.comment ?? null, checked: own.checked ?? null },
    asThePageShowsIt: { entry: t.entry ?? null, stop: t.stop ?? null, target: t.target ?? null, status: t.status },
    propr: await onPropr(id),
  };
}

export async function editCall(input: { id: string; entry?: number | null; stop?: number | null; target?: number | null; condition?: string | null; comment?: string | null; checked?: boolean; hold?: boolean | null }): Promise<unknown> {
  const raw = await read(input.id);
  if (!raw) return { error: `No call with id ${input.id}.` };
  const now = new Date().toISOString();
  let t = raw;
  if (input.condition !== undefined) {
    const said = condPatch(t, input.condition ?? "", now);
    if ("error" in said) return said;
    t = { ...t, ...said };
  }
  if (input.hold !== undefined) {
    const own = { ...ownOf(t), editedAt: now };
    if (input.hold === null) delete own.hold;
    else own.hold = input.hold;
    t = { ...t, own };
  }
  const had = ownOf(t);
  if (input.entry !== undefined || input.comment !== undefined || input.checked !== undefined) {
    const patch = reviewPatchOf(t, { entry: input.entry === undefined ? (had.entry ?? null) : input.entry, comment: input.comment === undefined ? (had.comment ?? "") : (input.comment ?? ""), checked: input.checked ?? !!had.checked }, now);
    t = { ...t, ...patch };
  }
  for (const which of ["stop", "target"] as const) {
    const price = input[which];
    if (price === undefined) continue;
    // The levels as the page reads them, so the coach's own stay beside the owner's.
    t = { ...t, ...ownLevelsPatch(withOwn(t), which, price, now) };
  }
  await applyCallWrites([{ op: "update", collection: "trades", id: input.id, data: { own: ownOf(t) } }], now);
  const after = await callOf(input.id);
  return { saved: true, ...(after as object) };
}
