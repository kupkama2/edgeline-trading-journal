import type { Revision } from "@shared/call-audit";
/**
 * The Call Sheet reads its coaches itself.
 *
 * A post comes in (from the Discord bot below, the YouTube feed below, or a
 * script that posts to /api/call-sheet/intake with the token), is stored as
 * it came in the `posts` collection, once per source and message, and is
 * then read by a model into calls, trades and videos: the cheap model first,
 * the stronger one for a chart image or a post the first was unsure of.
 *
 * Off by default where it would cost money or reach out: the parser needs
 * ANTHROPIC_API_KEY (CALL_SHEET_PARSE=off stops it), the Discord poller
 * needs DISCORD_BOT_TOKEN and DISCORD_GUILD_ID, the YouTube poller needs
 * YOUTUBE_HANDLES or YOUTUBE_CHANNEL_IDS.
 */
import express, { type Express, type Request, type Response } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { callSheetStore } from "./storage";
import { applyCallWrites, parse, tokenOnly } from "./call-sheet-api";
import {
  coachForPost,
  followedFrom,
  intakeBodySchema,
  parseYoutubeFeed,
  parsedPostSchema,
  postDocId,
  slotFor,
  videoTier,
  withHeartbeat,
  withTabBeat,
  readerNews,
  tabBeatSchema,
  writesFor,
  type ChannelMap,
  type CoachName,
  type ExistingCall,
  type OpenTrade,
  type IntakeMeta,
  type IntakePost,
  type ParsedPost,
  type StoredPost,
  type StreamSchedule,
  type VideoRule,
} from "@shared/call-sheet-intake";
import type { CallWrite } from "@shared/call-sheet";
import type { CallDoc, CoachTrade } from "@shared/call-sheet-view";
import { coachHistory, marketsNamed, priceSince } from "@shared/call-sheet-history";
import { keptCandles } from "./call-sheet-prices";
import { sendTelegram } from "./telegram";

const PARSE_MODEL = () => process.env.CALL_SHEET_PARSE_MODEL || "claude-haiku-5-5";
const ESCALATE_MODEL = () => process.env.CALL_SHEET_ESCALATE_MODEL || "claude-sonnet-5-5";
const parseEnabled = () => !!process.env.ANTHROPIC_API_KEY && process.env.CALL_SHEET_PARSE !== "off";

const meta = async <T>(id: string): Promise<T | null> => {
  const d = await callSheetStore.get("meta", id);
  return d ? (parse(d.body) as T) : null;
};

/* ---------------------------------- intake --------------------------------- */

/**
 * meta/intake is one document several writers change (each post's heartbeat,
 * each tab's heartbeat, the Discord poller's place): every change goes
 * through this queue, read and written in turn, so none is lost to another.
 */
let intakeQueue: Promise<unknown> = Promise.resolve();
export function changeIntakeMeta(fn: (m: IntakeMeta) => IntakeMeta, now = new Date()): Promise<void> {
  const run = intakeQueue.then(async () => {
    const state = (await meta<IntakeMeta>("intake")) ?? {};
    const next = fn(state);
    if (next !== state) await callSheetStore.set("meta", "intake", JSON.stringify({ ...next, updatedAt: now.toISOString() }), now.toISOString());
  });
  intakeQueue = run.catch(() => undefined);
  return run;
}

/** Keep an edited message's newer wording, the last ten of them. Returns whether it was news. */
async function noteEdit(id: string, post: IntakePost, now: Date): Promise<boolean> {
  const row = await callSheetStore.get("postEdits", id, true);
  const edits: Revision[] = row ? JSON.parse(row.body) : [];
  const last = edits.at(-1);
  const at = post.editedAt!;
  if (last && Date.parse(at) <= Date.parse(last.at)) return false;
  edits.push({ at, text: post.text, images: post.imageUrls.length });
  await callSheetStore.set("postEdits", id, JSON.stringify(edits.slice(-10)), now.toISOString());
  return true;
}

/**
 * Store a post once. Returns whether it was new. The heartbeat moves either way, so a re-sent post still says the channel is alive.
 * `lookedBack`: an older message fetched again only to see whether it was edited.
 */
export async function ingestPost(post: IntakePost, now = new Date(), lookedBack = false): Promise<{ id: string; stored: boolean }> {
  const id = postDocId(post);
  await changeIntakeMeta((m) => withHeartbeat(m, post), now);
  const had = await callSheetStore.get("posts", id);
  if (had) {
    // The same message again, but fuller (Discord drew its embed or image after the text): keep the fuller copy and read it again.
    const old = parse(had.body) as unknown as StoredPost;
    // What the coach edited is kept beside the message, for the audit page to show.
    const edited = post.editedAt != null && Date.parse(post.editedAt) > Date.parse(old.editedAt ?? old.postedAt) && post.text !== old.text;
    const noted = edited && (await noteEdit(id, post, now));
    // An edit found by looking back is evidence, not a fresh trading instruction: only a fuller copy that arrives by itself is read again.
    if (lookedBack) return { id, stored: noted };
    const richer = post.text.length > (old.text ?? "").length + 20 || post.imageUrls.length > (old.imageUrls ?? []).length;
    if (!richer) return { id, stored: false };
    // Words he changed are said when he changed them; the same words with a picture drawn late are as old as the message.
    const again: StoredPost = { ...old, ...(edited ? { reworded: post.editedAt } : {}), text: post.text, links: Array.from(new Set([...(old.links ?? []), ...post.links])), imageUrls: Array.from(new Set([...(old.imageUrls ?? []), ...post.imageUrls])), status: "new", tries: 0, permanent: false };
    await callSheetStore.set("posts", id, JSON.stringify(again), now.toISOString());
    return { id, stored: true };
  }
  const stored: StoredPost = { ...post, status: "new", receivedAt: now.toISOString() };
  await callSheetStore.set("posts", id, JSON.stringify(stored), now.toISOString());
  return { id, stored: true };
}

/**
 * The reader runs in a browser somewhere else. When every one of its tabs has stopped saying it is open, the owner is
 * told once on Telegram, and once more when one is heard again. What was told is kept in meta/intake, so a restart
 * does not say it twice.
 */
export async function watchReader(now = Date.now(), tell: (text: string) => Promise<boolean> = sendTelegram): Promise<"down" | "up" | null> {
  const news = readerNews((await meta<IntakeMeta>("intake")) ?? {}, now);
  if (!news) return null;
  const mins = Math.round((now - news.lastAt) / 60_000);
  const told = await tell(news.say === "down" ? `Edgeline: the Discord reader has been silent for ${mins} min (${news.tabs} tabs). Its browser, machine or Discord sign-in needs a look.` : "Edgeline: the Discord reader is back.");
  // Not told (Telegram off or failing): left as it was, to be tried again at the next look.
  if (!told) return null;
  await changeIntakeMeta((m) => {
    const { readerDownAt: _was, ...rest } = m;
    return news.say === "down" ? { ...m, readerDownAt: new Date(now).toISOString() } : rest;
  }, new Date(now));
  return news.say;
}

export function registerCallSheetIntake(app: Express): void {
  setInterval(() => void watchReader().catch((err) => console.error(`[intake] reader watch: ${String(err?.message ?? err).slice(0, 200)}`)), 60_000).unref();
  /** The door a poller or a script posts to: one post, or {posts: [...]}. Stored at once; read in the background. */
  app.post("/api/call-sheet/intake", tokenOnly, express.json({ limit: "25mb" }), async (req: Request, res: Response) => {
    const parsed = intakeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return res.status(400).json({ message: `Send {source, channelId, messageId, author, postedAt, text, links, imageUrls}: ${issue?.path.join(".")} ${issue?.message}`.slice(0, 300) });
    }
    const posts = "posts" in parsed.data ? parsed.data.posts : [parsed.data];
    const out: { id: string; stored: boolean }[] = [];
    for (const p of posts) out.push(await ingestPost(p));
    res.json({ received: out.length, stored: out.filter((o) => o.stored).length, duplicates: out.filter((o) => !o.stored).length, posts: out });
    void parsePending().catch((err) => console.error(`[intake] ${String(err?.message ?? err)}`));
  });

  /** A reader's tab saying it is still open on its channel, posts or not: a quiet channel is told apart from a closed tab. */
  app.post("/api/call-sheet/intake/heartbeat", tokenOnly, express.json({ limit: "16kb" }), async (req: Request, res: Response) => {
    const parsed = tabBeatSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Send {source, channelId, channelName?}" });
    await changeIntakeMeta((m) => withTabBeat(m, parsed.data, new Date()));
    res.json({ ok: true });
  });
}

/* ---------------------------------- parser --------------------------------- */

const PARSE_SYSTEM = `You read one post from a trading coach's channel and record what it says, as JSON in the given schema.
- kind: "call" for a market view (bias, levels, a plan); "trade" for a position they entered, closed or plan with an entry; "video" for a link to a video or stream; "video-summary" for a written summary of a stream or video (several points about what was covered, often titled like "Daily Update 02-12 - Summary"); "noise" for anything else (chat, memes, admin, schedules).
- summary (only for "video-summary"): show = the stream's name as the post gives it, videoUrl = the stream's link if the post has one, text = the summary in English, kept in its structure (one line per point, "- " bullets), every price exactly as written. Levels and bias it gives still go in items.
- items: one per instrument with its bias, lead, a short context in their words, and each level with a price as a number. Leave out levels with no number.
- lead (on each item) and headline (on each trade): the conclusion in one short line, the first thing a reader needs: what the coach expects or waits for, in the words that fit ("Waiting for a sweep of 47.2k to go long", "Above 48,300 targets 49,950", "Bearish while under 6,900"). Not a fixed "if, then" form; prices exactly as written; empty when the post gives no view.
- trades: side, status, and entry / stop / target only when given as numbers, else null. An entry given as a range ("entry 815-830", "bids from 40 down to 38"): entry is its lower price and entryHigh its upper one, both written out in full ("47.2-5k" is 47200 and 47500). One price, or separate entries that are not a range: entryHigh null. A stop or target given as a range: the price that is reached first. invalidation: what else ends the trade besides a price being touched, in his words, else null. A stop that is a candle closing beyond a price, with its timeframe given, is written as exactly "H4 close above 846" (H1, H2, H4 or D1; above for a short, below for a long; the price in full; nothing around it), and that price is also the stop. Any other timeframe, no timeframe given, two closes, or a condition added: his own words, never this form. r only when the post states the result in R. A post that closes or updates one of the open trades listed below is that trade: same instrument and side, with the new status.
- History: when the post comes with the coach's earlier calls and trades and what price did since, read it against them. A remark about an earlier call ("how about that buy zone", "target hit", "took profits") is the outcome of that call or trade, not a new plan: record it as that trade with its new status, and put what happened in the context ("the 118-120 buy zone from Tuesday filled at 118.7 and reached the 130.6 target"). Something that already happened is never a lead or a level to wait for; the lead is what he expects from here. Levels he gave before and did not repeat are not levels of this post.
- coach: the presenter's name when the post says who is speaking, else null.
- confidence: how sure you are that the record is right, 0 to 1.
- Never invent a number. Instruments as tickers (BTC, ETH, ES, NQ, XAU). Empty arrays and null where the post says nothing.`;

/** The record's JSON schema, in the strict form structured output takes: every field present, null where there is nothing. */
const num = { type: ["number", "null"] };
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const RECORD_SCHEMA = obj({
  kind: { type: "string", enum: ["call", "trade", "video", "video-summary", "noise"] },
  confidence: { type: "number" },
  coach: { type: ["string", "null"] },
  headline: { type: "string" },
  items: {
    type: "array",
    items: obj({
      instrument: { type: "string" },
      bias: { type: "string", enum: ["bullish", "bearish", "two-sided", "none"] },
      lead: { type: "string" },
      context: { type: "string" },
      levels: { type: "array", items: obj({ kind: { type: "string", enum: ["support", "resistance", "target", "pivot", "zone"] }, label: { type: "string" }, price: { type: "number" }, priceHigh: num }) },
    }),
  },
  trades: { type: "array", items: obj({ instrument: { type: "string" }, side: { type: "string", enum: ["long", "short"] }, status: { type: "string", enum: ["planned", "open", "win", "loss", "be", "closed"] }, entry: num, entryHigh: num, stop: num, invalidation: { type: ["string", "null"] }, target: num, r: num, headline: { type: "string" }, note: { type: "string" } }) },
  video: { anyOf: [obj({ title: { type: "string" }, url: { type: "string" } }), { type: "null" }] },
  summary: { anyOf: [obj({ show: { type: "string" }, videoUrl: { type: ["string", "null"] }, text: { type: "string" } }), { type: "null" }] },
});
/** Nulls out: the schema's "nothing here" becomes a missing field, as the rest of the Call Sheet expects. */
const dropNulls = (v: unknown): unknown => (Array.isArray(v) ? v.map(dropNulls) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)])) : v);

/** An error worth trying again later (the service busy, a timeout), as against one that will fail the same way every time. */
class Permanent extends Error {}

let client: Anthropic | null = null;
/** Read one post with one model. Images go along when the model is asked to look at them. */
async function readWith(model: string, post: StoredPost, coachHint: string | null, withImages: boolean, openTrades: OpenTrade[], history = ""): Promise<ParsedPost> {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const open = openTrades.length ? `\nOpen trades of this coach: ${openTrades.map((t) => `${t.instrument} ${t.side}`).join(", ")}` : "";
  const text = `Channel: ${post.channelName ?? post.channelId}\nAuthor: ${post.author}\nPosted: ${post.postedAt}${coachHint ? `\nCoach (from the channel): ${coachHint}` : ""}${open}\nLinks: ${post.links.join(" ") || "none"}${history ? `\n\nHis earlier calls and trades (times UTC), for context only:\n${history}` : ""}\n\nThe post:\n${post.text}`;
  const content: any[] = [{ type: "text", text }];
  if (withImages) post.imageUrls.slice(0, 4).forEach((url) => content.push({ type: "image", source: { type: "url", url } }));
  let res: any;
  try {
    res = await client.messages.create({
      model,
      max_tokens: 8000,
      system: PARSE_SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: RECORD_SCHEMA } },
      messages: [{ role: "user", content }],
    } as any);
  } catch (err: any) {
    // A request the API refuses outright (400, 404) fails the same way next time; busy, rate-limited or cut off is worth another go.
    const status = Number(err?.status);
    if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429) throw new Permanent(String(err?.message ?? err));
    throw err;
  }
  if (res.stop_reason === "refusal") throw new Permanent("the model declined to read it");
  if (res.stop_reason === "max_tokens") throw new Error("the reply was cut off");
  const raw = (res.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("the reply was not JSON");
  }
  const out = parsedPostSchema.safeParse(dropNulls(json));
  if (!out.success) throw new Permanent(`the reply was not a record: ${out.error.issues[0]?.path.join(".")} ${out.error.issues[0]?.message}`);
  return out.data;
}

const MAX_TRIES = 3;
/** Posts read today, kept per server day: the reader stops at CALL_SHEET_PARSE_DAILY_MAX (300) and starts again tomorrow. */
let spent = { day: "", n: 0 };
const dailyMax = () => Math.max(1, Number(process.env.CALL_SHEET_PARSE_DAILY_MAX) || 300);

let parsing: Promise<number> | null = null;
/** Read every post still waiting (new, or failed and due another try), oldest first, a few at a time. Returns how many were read. */
export function parsePending(limit = 25, now = Date.now()): Promise<number> {
  if (!parseEnabled()) return Promise.resolve(0);
  if (parsing) return parsing;
  parsing = (async () => {
    const today = new Date(now).toISOString().slice(0, 10);
    if (spent.day !== today) spent = { day: today, n: 0 };
    const room = Math.min(limit, dailyMax() - spent.n);
    if (room <= 0) return 0;
    const waiting = (await callSheetStore.postsWaiting())
      .map((d) => ({ id: d.id, post: parse(d.body) as unknown as StoredPost }))
      .filter((x) => x.post.status === "new" || (x.post.status === "failed" && (x.post.tries ?? 1) < MAX_TRIES && !x.post.permanent && Date.parse(x.post.nextTryAt ?? "") <= now))
      .sort((a, b) => Date.parse(a.post.postedAt) - Date.parse(b.post.postedAt))
      .slice(0, room);
    if (!waiting.length) return 0;
    const channels = (await meta<{ channels?: ChannelMap }>("channels"))?.channels ?? {};
    const sources = (await meta<{ sources?: Record<string, CoachName> }>("sources"))?.sources ?? {};
    const rules = (await meta<{ rules?: VideoRule[] }>("videoRules"))?.rules ?? [];
    const tiers = (await meta<{ tiers?: Record<string, string> }>("coachPrefs"))?.tiers ?? {};
    const trades = (await callSheetStore.list("trades")).map((d) => ({ ...(parse(d.body) as Record<string, unknown>), id: d.id }));
    const videos = (await callSheetStore.list("videos")).map((d) => ({ ...(parse(d.body) as Record<string, unknown>), id: d.id }));
    const schedule = await meta<StreamSchedule>("streamSchedule");
    // The last days' calls, so each post is read next to what its coach said before.
    const cut = new Date(now - 8 * 86_400_000).toISOString().slice(0, 10);
    const calls = (await callSheetStore.list("calls")).map((d) => parse(d.body) as unknown as CallDoc).filter((c) => c && typeof c.date === "string" && c.date >= cut);
    for (const { id, post } of waiting) {
      spent.n++;
      await readOne(id, post, { channels, sources, rules, tiers, trades, videos, schedule, calls }, now);
    }
    return waiting.length;
  })().finally(() => {
    parsing = null;
  });
  return parsing;
}

interface ReadCtx {
  channels: ChannelMap;
  sources: Record<string, CoachName>;
  rules: VideoRule[];
  tiers: Record<string, string>;
  trades: Record<string, unknown>[];
  videos: Record<string, unknown>[];
  schedule: StreamSchedule | null;
  calls: CallDoc[];
}

/** What this coach said before on the markets he follows, with what price did since on the ones this post names. */
async function historyFor(post: StoredPost, coach: string, ctx: ReadCtx, nowMs: number): Promise<string> {
  const h = coachHistory(ctx.calls, ctx.trades as unknown as CoachTrade[], coach, post.postedAt);
  if (!h) return "";
  const prices: Record<string, string> = {};
  // A price read only for the markets the post speaks of: the rest are context enough as words.
  for (const inst of marketsNamed(post.text, h.instruments).slice(0, 3)) {
    const r = await keptCandles(inst, "1h", nowMs).catch(() => null);
    const d = r?.doc;
    if (!d?.t?.length) continue;
    // A delayed or replayed post must not see the rest of its candle or later prices; one read as it comes sees the price now.
    const postedSec = Date.parse(post.postedAt) / 1000;
    const lastClosedStart = nowMs / 1000 - postedSec > d.tf ? postedSec - d.tf : Infinity;
    const said = priceSince(d.t.map((t, i) => ({ t, h: d.h?.[i] ?? d.c[i], l: d.l?.[i] ?? d.c[i], c: d.c[i] })).filter((b) => Number.isFinite(b.c)), h.since[inst], lastClosedStart);
    if (said) prices[inst] = said;
  }
  return h.text(prices).slice(0, 6000);
}

/** Read one post and write what it says, before the post is marked as read: a restart in between reads it again rather than losing it. */
async function readOne(id: string, post: StoredPost, ctx: ReadCtx, nowMs: number): Promise<void> {
  const now = new Date(nowMs).toISOString();
  const save = (patch: Partial<StoredPost>) => callSheetStore.set("posts", id, JSON.stringify({ ...post, ...patch }), now);
  const hint = coachForPost(post, ctx.channels, ctx.sources);
  // A channel nobody mapped, and no coach named: not worth a model's read. It waits as unassigned until the channel is mapped.
  if (!hint && !ctx.channels[post.channelId] && Object.keys(ctx.channels).length) {
    await save({ status: "unassigned", parsedAt: now, model: "none", coach: null });
    return;
  }
  try {
    const open = hint ? openTradesOf(ctx.trades, hint) : [];
    const history = hint ? await historyFor(post, hint, ctx, nowMs).catch(() => "") : "";
    // A post that is mostly a chart goes straight to the model that looks at images.
    const chartOnly = post.imageUrls.length > 0 && post.text.replace(/https?:\/\/\S+/g, "").trim().length < 40;
    let model = chartOnly ? ESCALATE_MODEL() : PARSE_MODEL();
    let parsed = await readWith(model, post, hint, chartOnly, open, history);
    // A chart, or a reading the cheap model is unsure of: the stronger model looks again. If it fails, the first reading stands.
    if (!chartOnly && parsed.kind !== "noise" && (post.imageUrls.length > 0 || parsed.confidence < 0.6)) {
      try {
        const again = await readWith(ESCALATE_MODEL(), post, hint, post.imageUrls.length > 0, open, history);
        parsed = again;
        model = ESCALATE_MODEL();
      } catch (err: any) {
        console.error(`[intake] second read of ${id}: ${String(err?.message ?? err).slice(0, 200)}`);
      }
    }
    if (parsed.kind === "noise") {
      await save({ status: "noise", parsedAt: now, model, coach: hint, result: { kind: "noise", confidence: parsed.confidence, writes: 0 } });
      return;
    }
    const named = parsed.coach ? coachForPost({ channelId: "", author: parsed.coach, text: "" }, { "": { coaches: ctx.channels[post.channelId]?.coaches } }, ctx.sources) : null;
    if (parsed.kind === "video-summary" && parsed.summary) return await fileSummary(id, post, parsed, hint ?? named, ctx, now, model, save);
    // A stream posted in a channel several coaches share: the schedule's slot decides whose it is, not the title.
    const shared = !ctx.channels[post.channelId]?.coach;
    const slot = parsed.kind === "video" && shared ? slotFor(post.postedAt, parsed.video?.title ?? post.text, ctx.schedule) : null;
    const coach = slot?.coach ?? hint ?? named;
    if (!coach) {
      await save({ status: "unassigned", parsedAt: now, model, coach: null, result: { kind: parsed.kind, confidence: parsed.confidence, writes: 0 } });
      return;
    }
    const day = new Date(Date.parse(post.postedAt)).toISOString().slice(0, 10);
    const existing = await callSheetStore.get("calls", `${day}__${coach}`);
    const { open: running, told } = await tradesSince(id, post, parsed, ctx.trades, coach);
    const writes = writesFor(parsed, post, coach, existing ? (parse(existing.body) as ExistingCall) : null, running, told)
      .map((w) => withVideoTier(w, ctx.rules, ctx.tiers))
      .map((w) => (w.collection === "videos" && parsed.kind === "video" && shared && ctx.schedule ? { ...w, data: { ...w.data, ...(slot ? { slot: { show: slot.show, time: slot.time, confirmed: slot.confirmed !== false, override: !!slot.override } } : { noSlot: true }) } } : w));
    // Written now, not at the end of the batch, so the next post of the same coach and day merges into this one.
    if (writes.length) await applyCallWrites(writes, now);
    writes.filter((w) => w.collection === "trades").forEach((w) => {
      const i = ctx.trades.findIndex((t) => t.id === w.id);
      const doc = { ...(i >= 0 && w.op === "update" ? ctx.trades[i] : {}), ...(w.data ?? {}), id: w.id };
      if (i >= 0) ctx.trades[i] = doc;
      else ctx.trades.push(doc);
    });
    await save({
      status: "parsed", parsedAt: now, model, coach,
      attribution: slot?.coach ? "stream schedule" : !shared ? "channel mapping" : hint ? "name in author or post" : "parser name match",
      reading: { items: parsed.items, trades: parsed.trades, headline: parsed.headline },
      result: { kind: parsed.kind, confidence: parsed.confidence, writes: writes.length },
    });
  } catch (err: any) {
    const tries = (post.tries ?? 0) + 1;
    const permanent = err instanceof Permanent;
    // Tried again in 10, then 40 minutes; a permanent failure, or the third, stays failed.
    await save({ status: "failed", parsedAt: now, coach: hint, tries, permanent, nextTryAt: new Date(nowMs + 10 * 60_000 * 4 ** (tries - 1)).toISOString(), error: String(err?.message ?? err).slice(0, 300) });
  }
}

/**
 * A channel's written summary of a stream goes on that stream's video, beside
 * Edgeline's own summary (never over it): the video the post links, else the
 * coach's video of that day (or the day before) that started nearest before
 * the summary, a title naming the same show winning. With no video yet, one
 * is made from the summary. Levels in it still go into the coach's call.
 */
async function fileSummary(id: string, post: StoredPost, parsed: ParsedPost, named: string | null, ctx: ReadCtx, now: string, model: string, save: (p: Partial<StoredPost>) => Promise<unknown>): Promise<void> {
  const sum = parsed.summary!;
  const ytOf = (u?: string) => (u ? /(?:v=|youtu\.be\/|live\/)([A-Za-z0-9_-]{11})/.exec(u)?.[1] : undefined);
  const linked = [sum.videoUrl, ...post.links].map(ytOf).find(Boolean);
  const at = Date.parse(post.postedAt);
  const day = new Date(at).toISOString().slice(0, 10);
  const before = new Date(at - 86_400_000).toISOString().slice(0, 10);
  const show = norm(sum.show);
  let video = linked ? ctx.videos.find((v) => v.id === `yt_${linked}`) : undefined;
  if (!video) {
    video = ctx.videos
      .filter((v) => (v.date === day || v.date === before) && Date.parse(String(v.at)) <= at + 5 * 60_000 && (!named || v.source === named) && !v.tzSummaryMsg)
      .sort((a, b) => Number(!!show && norm(String(b.title)).includes(show)) - Number(!!show && norm(String(a.title)).includes(show)) || Date.parse(String(b.at)) - Date.parse(String(a.at)))[0];
  }
  const coach = (video?.source as string | undefined) ?? named;
  const vid = video ? String(video.id) : linked ? `yt_${linked}` : `vs_${post.messageId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const fields = { tzSummary: sum.text.slice(0, 6_000), tzSummaryAt: post.postedAt, tzSummaryUrl: post.url ?? null, tzSummarySource: "TZ written summary", tzSummaryMsg: post.messageId };
  const writes: CallWrite[] = [];
  if (video) writes.push({ op: "update", collection: "videos", id: vid, data: fields });
  else
    writes.push({
      op: "update",
      collection: "videos",
      id: vid,
      data: { ...(coach ? { source: coach } : {}), kind: linked ? "youtube" : "summary", title: `${sum.show || "Stream"} (written summary)`, date: day, at: post.postedAt, status: "new", ...(linked ? { url: `https://www.youtube.com/watch?v=${linked}` } : {}), ...fields },
    });
  // Bias and levels in the summary are a call of the stream's coach, tagged with the summary.
  if (coach && parsed.items.length) {
    const existing = await callSheetStore.get("calls", `${day}__${coach}`);
    const calls = writesFor({ ...parsed, trades: [], video: undefined }, post, coach, existing ? (parse(existing.body) as ExistingCall) : null).filter((w) => w.collection === "calls");
    if (calls.length) await applyCallWrites(calls, now);
  }
  await applyCallWrites(writes, now);
  if (!video) ctx.videos.push({ id: vid, ...(writes[0].data ?? {}) });
  else Object.assign(video, fields);
  await save({ status: coach ? "parsed" : "unassigned", parsedAt: now, model, coach: coach ?? null, result: { kind: "video-summary", confidence: parsed.confidence, writes: writes.length + (coach ? parsed.items.length : 0) } });
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A coach's trades still running, for the reader to match a close against. */
const isRunning = (t: Record<string, unknown>) => t.status === "open" || t.status === "planned" || !t.status;
function openTradesOf(trades: Record<string, unknown>[], coach: string): OpenTrade[] {
  return trades.filter((t) => t.source === coach && isRunning(t)).map(asOpenTrade);
}
const asOpenTrade = (t: Record<string, unknown>): OpenTrade => ({ id: String(t.id), instrument: String(t.instrument ?? "").toUpperCase(), side: t.side === "short" ? "short" : "long", planned: t.status === "planned", ...(typeof t.entry === "number" ? { entry: t.entry } : {}), ...(typeof t.postId === "string" ? { postId: t.postId } : {}), ...(Array.isArray(t.sourcePosts) ? { sourcePosts: t.sourcePosts.filter(x => typeof x === "string") } : {}), ...(typeof t.lastPostId === "string" ? { lastPostId: t.lastPostId } : {}) });

/** When a post's words were said: as written, or as last changed after they were first read. */
const saidAt = (p: StoredPost) => Math.max(Date.parse(p.postedAt), Date.parse(p.reworded ?? "") || 0);

/**
 * The coach's running trades, and those this post spoke of before, each with whether a post written after this one has
 * had the last word on it. Posts are read out of order: a chart drawn late has an old post read again after newer ones.
 */
async function tradesSince(id: string, post: StoredPost, parsed: { trades: { instrument: string }[] }, trades: Record<string, unknown>[], coach: string): Promise<{ open: OpenTrade[]; told: OpenTrade[] }> {
  const at = saidAt(post);
  const markets = new Set(parsed.trades.map((t) => t.instrument.toUpperCase()));
  const seen = new Map<string, StoredPost | null>();
  const postOf = async (pid: string) => {
    if (!seen.has(pid)) {
      const row = await callSheetStore.get("posts", pid);
      seen.set(pid, row ? (parse(row.body) as unknown as StoredPost) : null);
    }
    return seen.get(pid);
  };
  const open: OpenTrade[] = [];
  const told: OpenTrade[] = [];
  for (const t of trades) {
    const mine = t.postId === id || t.lastPostId === id || (Array.isArray(t.sourcePosts) && t.sourcePosts.includes(id));
    if (t.source !== coach || (!mine && !isRunning(t))) continue;
    const o = asOpenTrade(t);
    if (mine || markets.has(o.instrument)) {
      const last = o.lastPostId ?? o.postId;
      const word = last && last !== id ? await postOf(last) : null;
      o.later = !!word && saidAt(word) > at;
      if (o.later) {
        // A newer message may have spoken of the trade and not of its stop: then the stop is still this one's to give.
        const since = (await Promise.all([o.postId, ...(o.sourcePosts ?? []), last].filter((x): x is string => !!x && x !== id).map(postOf))).filter((p): p is StoredPost => !!p && saidAt(p) > at);
        const gave = (level: "stop" | "target") => since.some((p) => !p.reading || p.reading.trades.some((x) => x.instrument.toUpperCase() === o.instrument && x.side === o.side && x[level] != null));
        o.stopSince = gave("stop");
        o.targetSince = gave("target");
      }
      const maker = !mine && o.postId ? await postOf(o.postId) : null;
      o.newer = !!maker && Date.parse(maker.postedAt) > at;
      if (typeof t.stop === "number") o.stop = t.stop;
      if (typeof t.target === "number") o.target = t.target;
      o.over = !isRunning(t);
    }
    if (isRunning(t)) open.push(o);
    if (mine) told.push(o);
  }
  return { open, told };
}

/** A video write gets its tier at intake: what the rules say for its presenter, and whether a full read is wanted. */
export function withVideoTier(w: CallWrite, rules: VideoRule[], tiers: Record<string, string>): CallWrite {
  if (w.collection !== "videos" || !w.data) return w;
  const t = videoTier({ coach: String(w.data.source ?? ""), title: String(w.data.title ?? "") }, rules, tiers);
  return { ...w, data: { ...w.data, watchTier: t.tier, matchedRule: t.rule, deepRead: { state: t.tier === "watch" ? "queued" : "none" } } };
}

/* --------------------------------- Discord --------------------------------- */

const DISCORD = "https://discord.com/api/v10";
const discordOn = () => !!process.env.DISCORD_BOT_TOKEN && !!process.env.DISCORD_GUILD_ID;

async function discord<T>(path: string): Promise<T> {
  const res = await fetch(`${DISCORD}${path}`, { headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, "User-Agent": "Edgeline (call sheet intake, 1.0)" }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 429) throw new Error("Discord asked to slow down");
  if (!res.ok) throw new Error(`Discord answered ${res.status} for ${path.split("?")[0]}`);
  return (await res.json()) as T;
}

interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  author: { username: string; bot?: boolean };
  webhook_id?: string;
  attachments?: { url: string; content_type?: string }[];
  embeds?: { url?: string; title?: string; description?: string; image?: { url: string }; thumbnail?: { url: string } }[];
  message_reference?: { channel_id?: string; message_id?: string; guild_id?: string };
  flags?: number;
}

/**
 * A message in the owner's own server as an intake post. A followed channel's
 * post arrives as a webhook message pointing at the original: the original's
 * channel and message ids are used, so the coach map and the dedupe work the
 * same whichever way a post comes in.
 */
export function postFromDiscord(m: DiscordMessage, localName?: string): IntakePost | null {
  if (!m.content && !m.embeds?.length && !m.attachments?.length) return null;
  const followed = m.webhook_id ? followedFrom(m.author.username) : null;
  // Discord marks a followed channel's copy with the crosspost flag (2) and sends it as a webhook.
  const crosspost = !!m.webhook_id || ((m.flags ?? 0) & 2) === 2;
  const text = [m.content, ...(m.embeds ?? []).map((e) => [e.title, e.description].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n");
  const images = [...(m.attachments ?? []).filter((a) => (a.content_type ?? "").startsWith("image/")).map((a) => a.url), ...(m.embeds ?? []).map((e) => e.image?.url).filter((u): u is string => !!u)];
  const links = Array.from(new Set([...(text.match(/https?:\/\/\S+/g) ?? []), ...(m.embeds ?? []).map((e) => e.url).filter((u): u is string => !!u)]));
  return {
    source: "discord-bot",
    // Only a followed channel's copy stands for the original; a reply points at another message too, but is a post of its own.
    channelId: (crosspost && m.message_reference?.channel_id) || m.channel_id,
    messageId: (crosspost && m.message_reference?.message_id) || m.id,
    author: followed ? `${followed.server} #${followed.channel}` : m.author.username,
    postedAt: m.timestamp,
    ...(m.edited_timestamp ? { editedAt: m.edited_timestamp } : {}),
    ...(process.env.DISCORD_GUILD_ID ? { url: `https://discord.com/channels/${process.env.DISCORD_GUILD_ID}/${m.channel_id}/${m.id}` } : {}),
    text: text.slice(0, 40_000),
    links: links.slice(0, 50),
    imageUrls: images.slice(0, 20),
    channelName: followed ? `${followed.server} #${followed.channel}` : localName,
  };
}

/** Read every text channel of the owner's server for messages since the last one seen. The first read of a channel takes only its last 20. */
export async function pollDiscord(): Promise<{ channels: number; posts: number }> {
  if (!discordOn()) return { channels: 0, posts: 0 };
  const state = (await meta<IntakeMeta>("intake")) ?? {};
  const seen = { ...(state.discord ?? {}) };
  const chans = (await discord<{ id: string; name: string; type: number }[]>(`/guilds/${process.env.DISCORD_GUILD_ID}/channels`)).filter((c) => c.type === 0 || c.type === 5);
  let posts = 0;
  for (const c of chans) {
    // One channel the bot cannot read, or a rate limit, stops that channel, not the poll: the others are read and every place is kept.
    try {
      const previous = seen[c.id];
      for (let page = 0; page < 5; page++) {
        const after = seen[c.id];
        const msgs = await discord<DiscordMessage[]>(`/channels/${c.id}/messages?limit=${after ? 100 : 20}${after ? `&after=${after}` : ""}`);
        // Oldest first, so the heartbeat and the parser see them in order.
        for (const m of msgs.slice().sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) {
          const p = postFromDiscord(m, c.name);
          if (p && (await ingestPost(p)).stored) posts++;
          if (!seen[c.id] || BigInt(m.id) > BigInt(seen[c.id])) seen[c.id] = m.id;
        }
        // A full page means more are waiting: read on, up to 500 a channel a poll.
        if (!after || msgs.length < 100) break;
      }
      // The forward cursor alone cannot see edits. Revisit recent messages
      // without backfilling previously unseen historical calls into trading.
      if (previous) {
        const recent = await discord<DiscordMessage[]>(`/channels/${c.id}/messages?limit=20`);
        for (const m of recent) {
          if (!m.edited_timestamp || BigInt(m.id) > BigInt(previous)) continue;
          const p = postFromDiscord(m, c.name);
          if (!p) continue;
          const row = await callSheetStore.get("posts", postDocId(p));
          if (row && (await ingestPost(p, new Date(), true)).stored) posts++;
        }
      }
    } catch (err: any) {
      console.error(`[intake] discord #${c.name}: ${String(err?.message ?? err).slice(0, 200)}`);
      if (/slow down/.test(String(err?.message))) break;
    }
  }
  const now = new Date().toISOString();
  await changeIntakeMeta((m) => ({ ...m, discord: { ...(m.discord ?? {}), ...seen } }), new Date(now));
  return { channels: chans.length, posts };
}

/* --------------------------------- YouTube --------------------------------- */

const ytIds = new Map<string, { id: string | null; at: number }>();
/** A channel's id from its handle: the channel page's canonical link, read once and kept; a miss is not asked again for a day. */
async function channelIdFor(handle: string): Promise<string | null> {
  const h = handle.replace(/^@/, "");
  const had = ytIds.get(h);
  if (had && (had.id || Date.now() - had.at < 86_400_000)) return had.id;
  // The consent cookie keeps a European server from being sent to the consent page, which has no channel on it.
  const res = await fetch(`https://www.youtube.com/@${encodeURIComponent(h)}`, { headers: { "Accept-Language": "en", Cookie: "CONSENT=YES+1; SOCS=CAI" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const html = res?.ok ? await res.text() : "";
  const id = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/.exec(html)?.[1] ?? /"externalId":"(UC[A-Za-z0-9_-]{22})"/.exec(html)?.[1] ?? null;
  ytIds.set(h, { id, at: Date.now() });
  return id;
}

/**
 * New uploads and streams from each followed YouTube channel. The feed
 * already says what a video is, so no model reads it: the video is filed
 * under its coach (the channel's entry in meta/channels, else its name) with
 * its tier, or kept as unassigned.
 */
export async function pollYoutube(): Promise<{ channels: number; posts: number }> {
  const ids = (process.env.YOUTUBE_CHANNEL_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const h of (process.env.YOUTUBE_HANDLES ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const id = await channelIdFor(h).catch(() => null);
    if (id) ids.push(id);
  }
  const channels = (await meta<{ channels?: ChannelMap }>("channels"))?.channels ?? {};
  const sources = (await meta<{ sources?: Record<string, CoachName> }>("sources"))?.sources ?? {};
  const rules = (await meta<{ rules?: VideoRule[] }>("videoRules"))?.rules ?? [];
  const tiers = (await meta<{ tiers?: Record<string, string> }>("coachPrefs"))?.tiers ?? {};
  let posts = 0;
  for (const id of Array.from(new Set(ids))) {
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    // A body cut off halfway is a channel to read next time, not the end of the round.
    const xml = res?.ok ? await res.text().catch(() => null) : null;
    if (xml == null) continue;
    const writes: CallWrite[] = [];
    const read: (() => Promise<unknown>)[] = [];
    for (const e of parseYoutubeFeed(xml).slice(0, 15)) {
      const p: IntakePost = { source: "youtube", channelId: id, messageId: e.videoId, author: e.author, postedAt: e.published || new Date().toISOString(), text: e.title, links: [e.url], imageUrls: [], channelName: e.author };
      const { id: postId, stored } = await ingestPost(p);
      if (!stored) continue;
      posts++;
      const coach = coachForPost(p, channels, sources);
      const now = new Date().toISOString();
      const stamp = { parsedAt: now, model: "feed", coach };
      if (!coach) {
        await callSheetStore.set("posts", postId, JSON.stringify({ ...p, status: "unassigned", receivedAt: now, ...stamp }), now);
        continue;
      }
      const w = writesFor({ kind: "video", confidence: 1, items: [], trades: [], video: { title: e.title, url: e.url } }, p, coach, null).map((x) => withVideoTier(x, rules, tiers));
      writes.push(...w);
      read.push(() => callSheetStore.set("posts", postId, JSON.stringify({ ...p, status: "parsed", receivedAt: now, ...stamp, result: { kind: "video", confidence: 1, writes: w.length } }), now));
    }
    // The videos first, then the posts marked as read: a restart in between files them again.
    if (writes.length) await applyCallWrites(writes);
    for (const mark of read) await mark();
  }
  return { channels: ids.length, posts };
}

/* ---------------------------------- clock ---------------------------------- */

/** Count the posts by status into meta/intake, written only when a count changed. */
export async function countPosts(): Promise<void> {
  const counts = (await callSheetStore.postCounts()) as Partial<Record<StoredPost["status"], number>>;
  await changeIntakeMeta((m) => (JSON.stringify(m.counts ?? {}) === JSON.stringify(counts) ? m : { ...m, counts }));
}

let last = { discord: 0, youtube: 0, parse: 0, count: 0 };
let running = false;
/** The screener clock's tick: Discord every few minutes, YouTube every quarter hour, the parser whenever anything waits. */
export async function intakeTick(now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const every = (name: string, min: number) => Math.max(1, Number(process.env[name]) || min) * 60_000;
    if (discordOn() && now - last.discord >= every("DISCORD_POLL_MIN", 3)) {
      last.discord = now;
      await pollDiscord().catch((err) => console.error(`[intake] discord: ${String(err?.message ?? err)}`));
    }
    if ((process.env.YOUTUBE_HANDLES || process.env.YOUTUBE_CHANNEL_IDS) && now - last.youtube >= every("YOUTUBE_POLL_MIN", 15)) {
      last.youtube = now;
      await pollYoutube().catch((err) => console.error(`[intake] youtube: ${String(err?.message ?? err)}`));
    }
    if (now - last.parse >= 60_000) {
      last.parse = now;
      await parsePending().catch((err) => console.error(`[intake] parse: ${String(err?.message ?? err)}`));
    }
    if (now - last.count >= 5 * 60_000) {
      last.count = now;
      await countPosts().catch((err) => console.error(`[intake] count: ${String(err?.message ?? err)}`));
    }
  } finally {
    running = false;
  }
}
