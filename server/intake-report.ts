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
let budget = {day:"",used:0};
function remaining(now:number) {
  if (!process.env.ANTHROPIC_API_KEY || process.env.CALL_SHEET_PARSE === "off") return 0;
  const day = new Date(now).toISOString().slice(0,10);
  if (budget.day !== day) budget = {day,used:0};
  return 100-budget.used;
}

// Registered after the owner guard. Only stored eligible IDs, never client prompts.
export function registerIntakeReport(app: Express) {
  app.get("/api/call-sheet/intake-report", async (_req,res) => {
    const now = Date.now();
    res.set("Cache-Control","no-store").json(report(await recent(now),now));
  });
  app.post("/api/call-sheet/intake-replay", async (req,res) => {
    res.set("Cache-Control","no-store");
    if (!req.is("application/json") || req.body?.confirm !== true) return res.sendStatus(400);
    if (busy || !remaining(Date.now())) return res.status(429).json({message:"Replay busy or unavailable"});
    busy = true;
    try {
      const rows = await recent(Date.now());
      const row = rows.find(r => r.id === req.body.id && eligible(r.post));
      if (!row || unfit(row.post)) return res.sendStatus(404);
      const roster = JSON.parse((await store.get("meta","sources"))?.body ?? "{}").sources ?? {};
      const files = await store.list("brain");
      budget.used++;
      res.json(await compare(row, rows, files, roster));
    } catch {
      res.status(502).json({ message:"Replay failed. Check model availability or expired image links." });
    } finally { busy = false; }
  });
}
