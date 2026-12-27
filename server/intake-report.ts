import type { Express } from "express";
import { intakePostSchema, type CoachName, type StoredPost, type Usage } from "@shared/call-sheet-intake";
import { differences, estimate, type Comparison, type IntakeReport } from "@shared/intake-report";
import { callSheetStore as store } from "./storage";
import { lessons } from "./playbook-evidence";
import { evidence } from "./post-evidence";
import { directOpus, readWith } from "./post-reader";

const DAY = 86400000;
const model = directOpus.model;
type Row = {id:string; post:StoredPost};
const time = (p: StoredPost) => Date.parse(p.postedAt);
async function recent(now: number): Promise<Row[]> {
  const docs = await store.list("posts", new Date(now - 7 * DAY).toISOString());
  return docs.flatMap(({ id, body }) => {
    try {
      const post: StoredPost = JSON.parse(body);
      if (!id.startsWith("discord__") || !intakePostSchema.safeParse(post).success || post.source === "youtube"
        || !(time(post) >= now - 7 * DAY && time(post) <= now)) return [];
      return [{ id, post }];
    } catch { return []; }
  }).sort((a,b) => time(b.post) - time(a.post));
}
const eligible = (p: StoredPost) => !p.reworded && !p.editedAt && !p.missingImages && (["noise","archived"].includes(p.status) && p.result?.kind === "noise"
  || ["parsed","archived"].includes(p.status) && !!p.reading && ["call","trade"].includes(p.result?.kind ?? ""));

/** Nothing to read, or an archived post whose first reader saw a picture that Opus would not get. */
const unfit = (p: StoredPost) => { const e = evidence(p); return e.missing || (p.status === "archived" && !e.whole); };

export function report(rows: Row[], now: number): IntakeReport {
  const saved = rows.filter(r => eligible(r.post));
  const candidates = saved.filter(r => !unfit(r.post));
  const today = rows.map(r => r.post).filter(p => time(p) >= now - DAY);
  const measured = today.filter(p => p.usage?.length);
  const usage = measured.flatMap(p => p.usage ?? []);
  const percentiles = (values: number[]) => {
    const sorted = values.filter(v => Number.isFinite(v) && v >= 0).sort((a,b) => a-b);
    return sorted.length ? [0.5,0.95].map(f => sorted[Math.ceil(sorted.length * f)-1]) : [];
  };
  return {
    posts: today.length, words: today.reduce((n,p) => n + (p.text.match(/\S+/g)?.length ?? 0), 0),
    measured: measured.length, tokens: usage.reduce((n,u) => n + u.input + u.output,0), cost: estimate(usage),
    published: percentiles(today.filter(p => ["parsed","archived"].includes(p.status) && (p.result?.writes ?? 0) > 0 &&
      (p.result?.kind === "trade" || p.result?.kind === "call")).map(p => Date.parse(p.finishedAt ?? "") - time(p))),
    delivery: percentiles(today.map(p => Date.parse(p.receivedAt) - time(p))),
    completion: percentiles(today.filter(p => ["noise","parsed","archived"].includes(p.status)).map(p => Date.parse(p.finishedAt ?? "") - Date.parse(p.queuedAt ?? p.receivedAt))),
    week: { saved: rows.length, edited: rows.filter(r => r.post.reworded || r.post.editedAt).length, eligible: candidates.length },
    missingMedia: saved.length - candidates.length,
    candidates: candidates.slice(0,100).map(r => r.id),
    available: remaining(now), drain: process.env.CALL_SHEET_DRAIN === "on",
  };
}

// No call writes, edit handlers, live trades, candle lookups or execution imports.
// Historical context must already have been received at the time of this message.
export async function compare(row: Row, rows: Row[], files: Awaited<ReturnType<typeof store.list>>, roster: Record<string,CoachName>): Promise<Comparison> {
  const {post, id} = row;
  const coach = post.coach ?? null;
  const history = coach ? rows.filter(({post:p}) => p.coach === coach && time(p) < time(post)
    && Date.parse(p.receivedAt) <= time(post) && !p.reworded && !p.editedAt && p.text)
    .slice(0,8).map(({post:p}) => p.postedAt + " " + p.text.slice(0,700)).reverse().join("\n") : "";
  const passages = coach ? lessons(files.filter(f => Date.parse(f.updatedAt) <= time(post)),coach,roster,post.text)
    .flatMap(d => d.passages.slice(0,1)).slice(0,2) : [];
  const usage: Usage[] = [];
  const start = Date.now();
  const {urls, sent, skipped, omitted, missing} = evidence(post);
  if (missing) throw new Error("Missing chart");
  const opus = await readWith(model,{...post,imageUrls:urls},coach,true,[],history,usage,passages.join("\n"),
    // One attempt is one paid request, and a hanging one does not hold the button for half an hour.
    directOpus);
  return { id, coach, text:post.text, postedAt:post.postedAt,
    original:{ model:post.model ?? "Saved", kind:post.result!.kind, reading:post.status === "noise" ? undefined : post.reading },
    media: {sent, skipped, omitted}, opus, changes:differences(post,opus), elapsed:Date.now()-start, passages:passages.length, cost:estimate(usage) };
}

let busy = false;
const day = (ms: number) => new Date(ms).toISOString().slice(0,10);
function remaining(_now: number) {
  return process.env.ANTHROPIC_API_KEY && process.env.CALL_SHEET_PARSE !== "off" ? 100 : 0;
}

// An explicit start time excludes pre-existing history from background billing.
function shadowStart() {
  const value = process.env.CALL_SHEET_SHADOW_FROM ?? "";
  return process.env.CALL_SHEET_DIRECT_OPUS !== "on" && /^\d{4}-\d\d-\d\dT.*Z$/.test(value)
    ? Date.parse(value) : NaN;
}

export function shadowCandidate(p: StoredPost, now: number) {
  const received = Date.parse(p.receivedAt);
  return received >= shadowStart() && received <= now && now-received < DAY && !p.queuedAt &&
    p.model !== model && eligible(p) && !unfit(p);
}

async function history(now: number) {
  const previous = await store.comparisonHistory(day(now - 7*DAY));
  const available = Math.max(0, remaining(now) - previous.filter(x => x.day === day(now)).length);
  return { previous, available, claimed: new Set(previous.map(x => x.post_id)) };
}

async function once(row: Row, rows: Row[], origin: "manual" | "shadow", now: number) {
  const roster = JSON.parse((await store.get("meta","sources"))?.body ?? "{}").sources ?? {};
  const files = await store.list("brain");
  if (!await store.reserveComparison(row.id,day(now),origin)) return null;
  try {
    const result = await compare(row, rows, files, roster);
    await store.finishComparison(row.id, JSON.stringify(result));
    return result;
  } catch {
    await store.finishComparison(row.id,null);
    throw new Error("Comparison unavailable");
  }
}

// One request per minute at most, independent of the live intake loop.
// No signal, trade, grade or settings writes. Never retry an uncertain call.
export async function shadowTick(now = Date.now()) {
  if (busy || !remaining(now) || !(shadowStart() <= now)) return;
  busy = true;
  try {
    const {available, claimed} = await history(now);
    if (!available) return;
    const rows = await recent(now);
    const row = rows.find(r => !claimed.has(r.id) && shadowCandidate(r.post,now));
    if (row) await once(row,rows,"shadow",now);
  } finally { busy = false; }
}

// Registered after the owner guard. Only stored eligible IDs, never client prompts.
export function registerIntakeReport(app: Express) {
  setInterval(() => void shadowTick().catch(() => console.error("[shadow] comparison unavailable")),60_000).unref();
  app.get("/api/call-sheet/intake-report", async (_req,res) => {
    const now = Date.now();
    const [rows, {previous, available, claimed}] = await Promise.all([recent(now),history(now)]);
    const data = report(rows, now);
    data.available = available;
    data.candidates = rows.filter(r => !claimed.has(r.id) && eligible(r.post) && !unfit(r.post))
      .slice(0,100).map(r => r.id);
    data.previous = previous.filter(x => x.result).slice(0,100).map(x => JSON.parse(x.result!));
    const shadow = previous.filter(x => x.origin === "shadow");
    data.shadow = {enabled: shadowStart() <= now && !!remaining(now),
      done: shadow.filter(x=>x.status==="done").length,
      failed: shadow.filter(x=>x.status==="failed").length,
      pending: shadow.filter(x=>x.status==="reserved").length};
    res.set("Cache-Control","no-store").json(data);
  });
  app.post("/api/call-sheet/intake-replay", async (req,res) => {
    res.set("Cache-Control","no-store");
    if (!req.is("application/json") || req.body?.confirm !== true) return res.sendStatus(400);
    if (busy || !remaining(Date.now())) return res.status(429).json({message:"Replay busy or unavailable"});
    busy = true;
    try {
      const now = Date.now();
      const rows = await recent(now);
      const row = rows.find(r => r.id === req.body.id && eligible(r.post));
      if (!row || unfit(row.post)) return res.sendStatus(404);
      const result = await once(row,rows,"manual",now);
      if (!result) {
        const {available} = await history(now);
        return res.status(available ? 409 : 429).json({message:"Already requested or daily limit reached"});
      }
      res.json(result);
    } catch {
      res.status(502).json({ message:"Replay failed. Check model availability or expired image links." });
    } finally { busy = false; }
  });
}
