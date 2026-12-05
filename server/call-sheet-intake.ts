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
  videoTier,
  withHeartbeat,
  writesFor,
  type ChannelMap,
  type CoachName,
  type IntakeMeta,
  type IntakePost,
  type ParsedPost,
  type StoredPost,
  type VideoRule,
} from "@shared/call-sheet-intake";
import type { CallWrite } from "@shared/call-sheet";

const PARSE_MODEL = () => process.env.CALL_SHEET_PARSE_MODEL || "claude-haiku-5-5";
const ESCALATE_MODEL = () => process.env.CALL_SHEET_ESCALATE_MODEL || "claude-sonnet-5-5";
const parseEnabled = () => !!process.env.ANTHROPIC_API_KEY && process.env.CALL_SHEET_PARSE !== "off";

const meta = async <T>(id: string): Promise<T | null> => {
  const d = await callSheetStore.get("meta", id);
  return d ? (parse(d.body) as T) : null;
};

/* ---------------------------------- intake --------------------------------- */

/** Store a post once. Returns whether it was new. The heartbeat moves either way, so a re-sent post still says the channel is alive. */
export async function ingestPost(post: IntakePost, now = new Date()): Promise<{ id: string; stored: boolean }> {
  const id = postDocId(post);
  const state = (await meta<IntakeMeta>("intake")) ?? {};
  const beat = withHeartbeat(state, post);
  if (beat !== state) await callSheetStore.set("meta", "intake", JSON.stringify({ ...beat, updatedAt: now.toISOString() }), now.toISOString());
  if (await callSheetStore.get("posts", id)) return { id, stored: false };
  const stored: StoredPost = { ...post, status: "new", receivedAt: now.toISOString() };
  await callSheetStore.set("posts", id, JSON.stringify(stored), now.toISOString());
  return { id, stored: true };
}

export function registerCallSheetIntake(app: Express): void {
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
}

/* ---------------------------------- parser --------------------------------- */

const PARSE_SYSTEM = `You read one post from a trading coach's channel and record what it says. Reply only by calling the record_post tool.
- kind: "call" for a market view (bias, levels, a plan); "trade" for a position they entered, closed or plan with an entry; "video" for a link to a video or stream; "noise" for anything else (chat, memes, admin).
- items: one per instrument with its bias, a short context in their words, and each level with a price as a number. Leave out levels with no number.
- trades: side, status, and entry / stop / target only when given as numbers. r only when the post states the result in R.
- coach: the presenter's name when the post says who is speaking, else null.
- confidence: how sure you are that the record is right, 0 to 1.
- Never invent a number. Instruments as tickers (BTC, ETH, ES, NQ, XAU).`;

const RECORD_TOOL = {
  name: "record_post",
  description: "Record what the post says.",
  input_schema: {
    type: "object" as const,
    properties: {
      kind: { type: "string", enum: ["call", "trade", "video", "noise"] },
      confidence: { type: "number" },
      coach: { type: ["string", "null"] },
      headline: { type: "string" },
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            instrument: { type: "string" },
            bias: { type: "string", enum: ["bullish", "bearish", "two-sided", "none"] },
            context: { type: "string" },
            levels: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["support", "resistance", "target", "pivot", "zone"] }, label: { type: "string" }, price: { type: "number" }, priceHigh: { type: "number" }, horizon: { type: "string", enum: ["scalp", "day", "swing"] }, note: { type: "string" } }, required: ["price"] } },
          },
          required: ["instrument"],
        },
      },
      trades: {
        type: "array",
        items: { type: "object", properties: { instrument: { type: "string" }, side: { type: "string", enum: ["long", "short"] }, status: { type: "string", enum: ["planned", "open", "win", "loss", "be", "closed"] }, entry: { type: "number" }, stop: { type: "number" }, target: { type: "number" }, r: { type: "number" }, note: { type: "string" } }, required: ["instrument", "side"] },
      },
      video: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title"] },
    },
    required: ["kind", "confidence"],
  },
};

let client: Anthropic | null = null;
/** Read one post with one model. Images go along when the model is asked to look at them. */
async function readWith(model: string, post: StoredPost, coachHint: string | null, withImages: boolean): Promise<ParsedPost> {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const text = `Channel: ${post.channelName ?? post.channelId}\nAuthor: ${post.author}\nPosted: ${post.postedAt}${coachHint ? `\nCoach (from the channel): ${coachHint}` : ""}\nLinks: ${post.links.join(" ") || "none"}\n\n${post.text}`;
  const content: any[] = [{ type: "text", text }];
  if (withImages) post.imageUrls.slice(0, 4).forEach((url) => content.push({ type: "image", source: { type: "url", url } }));
  const res = await client.messages.create({
    model,
    max_tokens: 2048,
    system: PARSE_SYSTEM,
    tools: [RECORD_TOOL],
    tool_choice: { type: "tool", name: "record_post" },
    messages: [{ role: "user", content }],
  } as any);
  const call = (res as any).content.find((b: any) => b.type === "tool_use");
  const out = parsedPostSchema.safeParse(call?.input ?? {});
  if (!out.success) throw new Error(`the reply was not a record: ${out.error.issues[0]?.path.join(".")} ${out.error.issues[0]?.message}`);
  return out.data;
}

let parsing: Promise<number> | null = null;
/** Read every post still waiting, oldest first, a few at a time. Returns how many were read. */
export function parsePending(limit = 25): Promise<number> {
  if (!parseEnabled()) return Promise.resolve(0);
  if (parsing) return parsing;
  parsing = (async () => {
    const waiting = (await callSheetStore.list("posts"))
      .map((d) => ({ id: d.id, post: parse(d.body) as unknown as StoredPost }))
      .filter((x) => x.post.status === "new")
      .sort((a, b) => Date.parse(a.post.postedAt) - Date.parse(b.post.postedAt))
      .slice(0, limit);
    if (!waiting.length) return 0;
    const channels = (await meta<{ channels?: ChannelMap }>("channels"))?.channels ?? {};
    const sources = (await meta<{ sources?: Record<string, CoachName> }>("sources"))?.sources ?? {};
    const rules = (await meta<{ rules?: VideoRule[] }>("videoRules"))?.rules ?? [];
    const tiers = (await meta<{ tiers?: Record<string, string> }>("coachPrefs"))?.tiers ?? {};
    for (const { id, post } of waiting) await readOne(id, post, channels, sources, rules, tiers);
    return waiting.length;
  })().finally(() => {
    parsing = null;
  });
  return parsing;
}

async function readOne(id: string, post: StoredPost, channels: ChannelMap, sources: Record<string, CoachName>, rules: VideoRule[], tiers: Record<string, string>): Promise<void> {
  const now = new Date().toISOString();
  const save = (patch: Partial<StoredPost>) => callSheetStore.set("posts", id, JSON.stringify({ ...post, ...patch }), now);
  try {
    const hint = coachForPost(post, channels, sources);
    let model = PARSE_MODEL();
    let parsed = await readWith(model, post, hint, false);
    // A chart, or a reading the cheap model is unsure of: the stronger model looks again, at the images too.
    if (parsed.kind !== "noise" && (post.imageUrls.length > 0 || parsed.confidence < 0.6)) {
      model = ESCALATE_MODEL();
      parsed = await readWith(model, post, hint, post.imageUrls.length > 0);
    }
    if (parsed.kind === "noise") return void (await save({ status: "noise", parsedAt: now, model, coach: hint, result: { kind: "noise", confidence: parsed.confidence, writes: 0 } }));
    const named = parsed.coach ? coachForPost({ channelId: "", author: parsed.coach, text: "" }, { "": { coaches: channels[post.channelId]?.coaches } }, sources) : null;
    const coach = hint ?? named;
    if (!coach) return void (await save({ status: "unassigned", parsedAt: now, model, coach: null, result: { kind: parsed.kind, confidence: parsed.confidence, writes: 0 } }));
    const day = new Date(Date.parse(post.postedAt)).toISOString().slice(0, 10);
    const existing = await callSheetStore.get("calls", `${day}__${coach}`);
    const writes = writesFor(parsed, post, coach, existing ? (parse(existing.body) as { items?: { instrument: string }[] }) : null).map((w) => withVideoTier(w, rules, tiers));
    if (writes.length) await applyCallWrites(writes, now);
    await save({ status: "parsed", parsedAt: now, model, coach, result: { kind: parsed.kind, confidence: parsed.confidence, writes: writes.length } });
  } catch (err: any) {
    await save({ status: "failed", parsedAt: now, error: String(err?.message ?? err).slice(0, 300) });
  }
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
  author: { username: string; bot?: boolean };
  webhook_id?: string;
  attachments?: { url: string; content_type?: string }[];
  embeds?: { url?: string; title?: string; description?: string; image?: { url: string }; thumbnail?: { url: string } }[];
  message_reference?: { channel_id?: string; message_id?: string; guild_id?: string };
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
  const text = [m.content, ...(m.embeds ?? []).map((e) => [e.title, e.description].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n");
  const images = [...(m.attachments ?? []).filter((a) => (a.content_type ?? "").startsWith("image/")).map((a) => a.url), ...(m.embeds ?? []).map((e) => e.image?.url).filter((u): u is string => !!u)];
  const links = Array.from(new Set([...(text.match(/https?:\/\/\S+/g) ?? []), ...(m.embeds ?? []).map((e) => e.url).filter((u): u is string => !!u)]));
  return {
    source: "discord-bot",
    channelId: m.message_reference?.channel_id ?? m.channel_id,
    messageId: m.message_reference?.message_id ?? m.id,
    author: followed ? `${followed.server} #${followed.channel}` : m.author.username,
    postedAt: m.timestamp,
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
    const after = seen[c.id];
    const msgs = await discord<DiscordMessage[]>(`/channels/${c.id}/messages?limit=${after ? 100 : 20}${after ? `&after=${after}` : ""}`);
    // Oldest first, so the heartbeat and the parser see them in order.
    for (const m of msgs.slice().sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) {
      const p = postFromDiscord(m, c.name);
      if (p && (await ingestPost(p)).stored) posts++;
      if (!seen[c.id] || BigInt(m.id) > BigInt(seen[c.id])) seen[c.id] = m.id;
    }
  }
  const now = new Date().toISOString();
  const fresh = (await meta<IntakeMeta>("intake")) ?? {};
  await callSheetStore.set("meta", "intake", JSON.stringify({ ...fresh, discord: seen, updatedAt: now }), now);
  return { channels: chans.length, posts };
}

/* --------------------------------- YouTube --------------------------------- */

const ytIds = new Map<string, string>();
/** A channel's id from its handle, read off the channel page once and kept. */
async function channelIdFor(handle: string): Promise<string | null> {
  const h = handle.replace(/^@/, "");
  if (ytIds.has(h)) return ytIds.get(h) ?? null;
  const res = await fetch(`https://www.youtube.com/@${encodeURIComponent(h)}`, { headers: { "Accept-Language": "en" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const id = /"(?:channelId|externalId)":"(UC[A-Za-z0-9_-]{22})"/.exec(await res.text())?.[1] ?? null;
  if (id) ytIds.set(h, id);
  return id;
}

/** New uploads and streams from each followed YouTube channel become video posts, read like any other. */
export async function pollYoutube(): Promise<{ channels: number; posts: number }> {
  const ids = (process.env.YOUTUBE_CHANNEL_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const h of (process.env.YOUTUBE_HANDLES ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const id = await channelIdFor(h).catch(() => null);
    if (id) ids.push(id);
  }
  let posts = 0;
  for (const id of Array.from(new Set(ids))) {
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) continue;
    for (const e of parseYoutubeFeed(await res.text()).slice(0, 15)) {
      const p: IntakePost = { source: "youtube", channelId: id, messageId: e.videoId, author: e.author, postedAt: e.published || new Date().toISOString(), text: `New video: ${e.title}`, links: [e.url], imageUrls: [], channelName: e.author };
      if ((await ingestPost(p)).stored) posts++;
    }
  }
  return { channels: ids.length, posts };
}

/* ---------------------------------- clock ---------------------------------- */

let last = { discord: 0, youtube: 0, parse: 0 };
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
  } finally {
    running = false;
  }
}

/** For tests: forget when each poller last ran. */
export const resetIntakeClock = () => void (last = { discord: 0, youtube: 0, parse: 0 });
