import { isInferred } from "@shared/call-sheet-trades";
import type { Request, Response } from "express";
import { callSheetStore } from "./storage";
import { callDocId } from "@shared/call-sheet";
import type { CallDoc, CoachTrade } from "@shared/call-sheet-view";
import type { StoredPost } from "@shared/call-sheet-intake";
import { callLinks, pilotOutcome, proprOutcome, type CallAudit, type Revision, type SourcePost } from "@shared/call-audit";
import type { PilotDoc } from "@shared/pilot";
import type { ProprLive } from "@shared/propr-live";

async function read<T>(collection: string, id: string): Promise<T | null> {
  const row = await callSheetStore.get(collection, id, true);
  return row ? JSON.parse(row.body) : null;
}

const refs = (t: CoachTrade) => [...new Set([t.postId, ...(Array.isArray(t.sourcePosts) ? t.sourcePosts : []), t.lastPostId]
  .filter((id): id is string => typeof id === "string" && /^(discord|youtube)__/.test(id)))];

async function sourcePost(id: string, instrument: string): Promise<SourcePost | null> {
  const post = await read<StoredPost>("posts", id);
  if (!post) return null;
  const { author, coach, attribution, channelName, postedAt, text, url, model, parsedAt, result, source, editedAt, reading } = post;
  const same = (x: { instrument: string }) => x.instrument.toUpperCase() === instrument.toUpperCase();
  return {
    reworded:post.reworded, archived:post.status==="archived", receivedAt:post.receivedAt, queuedAt:post.queuedAt, finishedAt:post.finishedAt, author, coach, attribution, channelName, postedAt, text, url, model, parsedAt, result, source, editedAt,
    images: post.imageUrls?.length ?? 0,
    edits: await read<Revision[]>("postEdits", id) ?? [],
    reading: reading && { headline: reading.headline, items: reading.items.filter(same), trades: reading.trades.filter(same) },
  };
}

// Resolve the source on the server. A caller supplies a call or trade, never a raw inbox key.
export async function callAudit(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const key = callDocId.safeParse(req.query.id);
  if (!key.success) return res.sendStatus(400);
  const id = key.data;
  const matches = new Map<string, { label: string; trade?: CoachTrade }>();
  let sources: string[] = [];
  let instrument: string;
  let original: unknown;
  const add = (t: CoachTrade) => matches.set(t.id, { trade: t, label: [t.instrument, t.side, t.status].filter(Boolean).join(" · ") });
  const [pilot, live] = await Promise.all([read<PilotDoc>("meta", "pilot"), read<ProprLive>("meta", "proprLive")]);
  if (req.query.kind === "call") {
    const call = await read<CallDoc>("calls", id);
    const item = call?.items?.find(i => i.instrument === req.query.instrument);
    if (!call || !item) return res.sendStatus(404);
    instrument = item.instrument;
    const post = item.postId;
    original = post;
    if (typeof post === "string" && /^(discord|youtube)__/.test(post)) {
      sources = [post];
      for (const row of await callSheetStore.list("trades")) {
        const t: CoachTrade = { ...JSON.parse(row.body), id: row.id };
        if (t.source === call.source && t.instrument === instrument && refs(t).includes(post)) add(t);
      }
    }
    const ids = new Set([...(pilot?.positions ?? []), ...(live?.trades ?? []), ...(live?.waiting ?? []), ...(live?.decisions ?? [])].map(x => x.id));
    for (const l of item.levels ?? []) for (const strategy of ["limit", "confirm"]) {
      const key = `lv:${strategy}:${call.source}:${instrument}:${call.date}:${l.price}`;
      if (ids.has(key)) matches.set(key, { label: `${instrument} · ${strategy} level ${l.price}` });
    }
  } else {
    const t = await read<CoachTrade>("trades", id);
    if (!t) return res.sendStatus(404);
    t.id = id;
    add(t);
    instrument = t.instrument;
    sources = refs(t);
    original = t.postId;
  }
  const linked = await Promise.all(sources.map(key => sourcePost(key, instrument)));
  const posts: SourcePost[] = linked.flatMap((p,i) => p ? [{...p, origin:sources[i] === original ? "Original" as const : "Follow-up" as const}] : [])
    .sort((a,b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  const now = Date.now();
  const records = Array.from(matches, ([key, { trade: t, label }]) => ({
    tradeId:t?.id, label, entry: t?.entry, stop: t?.stop, target: t?.target, note: typeof t?.note === "string" ? t.note : undefined,
    inferred: t ? (["entry", "stop", "target"] as const).filter(k => isInferred(t, k)) : [],
    pilot: pilotOutcome(key, t, pilot, process.env.PILOT !== "off", now),
    propr: proprOutcome(key, t, live, process.env.PROPR_LIVE !== "off", now),
  }));
  res.json({ posts, records, ...(req.query.kind === "call" && typeof original === "string" ? {callPostId:original} : {}) } satisfies CallAudit);
}

/** How every call stands in Pilot and Propr, for the rows of the Call Sheet. Read from the two records alone. */
export async function callLinksRoute(_req: Request, res: Response) {
  res.set("Cache-Control", "private, no-cache");
  const [pilot, live] = await Promise.all([read<PilotDoc>("meta", "pilot"), read<ProprLive>("meta", "proprLive")]);
  res.json(callLinks(pilot, live, { pilot: process.env.PILOT !== "off", propr: process.env.PROPR_LIVE !== "off" }, Date.now()));
}

// Same private collection used by the chat. Return metadata only, never lesson bodies.
export async function brainIndex(_req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const docs = await callSheetStore.list("brain");
  const files = docs.flatMap(({ id, body, updatedAt }) => {
    try {
      const file = JSON.parse(body);
      const str = (v: unknown) => typeof v === "string" ? v : "";
      return [{ id, title: str(file.title) || id, coach: str(file.coach), path: str(file.path), type: str(file.type), updatedAt }];
    } catch { return []; }
  });
  res.json(files.sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
}
