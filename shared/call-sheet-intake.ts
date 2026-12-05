/**
 * The Call Sheet's intake: a post from a coach's channel, as it arrives,
 * and what it becomes. Shared so the route, the pollers and the tests read
 * the same shapes.
 *
 * Who a post is from, which channel is whose and which videos are worth a
 * full watch are the reader's data (meta/channels, meta/videoRules,
 * meta/sources), never code: nothing here names a coach.
 */
import * as z from "zod";
import type { CallWrite } from "./call-sheet";

/* --------------------------------- the post -------------------------------- */

export const INTAKE_SOURCES = ["discord-bot", "userscript", "youtube", "backfill"] as const;
export type IntakeSource = (typeof INTAKE_SOURCES)[number];

/** One post, as a poller or a script hands it in. The shape is the contract: a script written elsewhere posts exactly this. */
export const intakePostSchema = z.object({
  source: z.enum(INTAKE_SOURCES),
  channelId: z.string().min(1).max(64),
  messageId: z.string().min(1).max(128),
  author: z.string().max(200).default(""),
  postedAt: z.string().refine((s) => Number.isFinite(Date.parse(s)), "postedAt must be a date"),
  text: z.string().max(40_000).default(""),
  links: z.array(z.string().max(2_000)).max(50).default([]),
  imageUrls: z.array(z.string().max(2_000)).max(20).default([]),
  /** The channel's name, where the poster knows it: a hint when the channel is not in the map yet. */
  channelName: z.string().max(200).optional(),
});
export type IntakePost = z.infer<typeof intakePostSchema>;
/** Several at once, for a backfill. */
export const intakeBodySchema = z.union([intakePostSchema, z.object({ posts: z.array(intakePostSchema).min(1).max(200) })]);

/** A post's document id: the same post from the same source is stored once. */
/**
 * A post's document id: where it came from and its message id. A Discord
 * message is the same post whichever way it reached the intake (the bot, the
 * reader's tab, a backfill), so all three share one key and it is read once.
 */
export const postDocId = (p: Pick<IntakePost, "source" | "messageId">): string => `${p.source === "youtube" ? "youtube" : "discord"}__${p.messageId}`.replace(/[^A-Za-z0-9_\-.~:@+]/g, "-").slice(0, 200);

export type PostStatus = "new" | "parsed" | "noise" | "failed" | "unassigned";
export interface StoredPost extends IntakePost {
  status: PostStatus;
  receivedAt: string;
  coach?: string | null;
  parsedAt?: string;
  model?: string;
  error?: string;
  /** Reads tried, whether a failure will fail the same way again, and when to try next. */
  tries?: number;
  permanent?: boolean;
  nextTryAt?: string;
  /** What the parser made of it, kept for checking. */
  result?: { kind: string; confidence?: number; writes: number };
}

/* ------------------------------ who it is from ----------------------------- */

/** meta/channels: which coach a channel belongs to. A channel several coaches share has `coaches` and no `coach`. */
export interface ChannelInfo {
  coach?: string;
  coaches?: string[];
  name?: string;
  server?: string;
}
export type ChannelMap = Record<string, ChannelInfo>;
export interface CoachName {
  name: string;
  short?: string;
}

/** Every way a coach can be named in a post: the id, the name, the short code, and each word of the name long enough to mean something. */
function namesOf(id: string, s: CoachName | undefined): string[] {
  const out = new Set<string>([id.replace(/^[a-z]+-/, "")]);
  if (s?.name) {
    out.add(s.name);
    s.name
      .split(/[\s()]+/)
      .filter((w) => w.length >= 4)
      .forEach((w) => out.add(w));
  }
  if (s?.short && s.short.length >= 3) out.add(s.short);
  return Array.from(out).map((x) => x.toLowerCase());
}
const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9À-ɏ]+/g, " ")} `;

/**
 * The coach a post is from. A channel with one coach decides it. A shared
 * channel (a livestream channel several presenters use) is decided by the
 * presenter: the coach whose name is in the author or the text, among that
 * channel's coaches. Null when it cannot be told.
 */
export function coachForPost(p: Pick<IntakePost, "channelId" | "author" | "text">, channels: ChannelMap, sources: Record<string, CoachName>): string | null {
  const ch = channels[p.channelId];
  if (ch?.coach) return ch.coach;
  const pool = ch?.coaches?.length ? ch.coaches : Object.keys(sources);
  const hay = words(`${p.author} ${p.text.slice(0, 400)}`);
  const hits = pool.filter((id) => namesOf(id, sources[id]).some((n) => hay.includes(words(n))));
  return hits.length === 1 ? hits[0] : null;
}

/** A followed channel's post arrives as a webhook named "Server #channel": the two halves, or null. */
export function followedFrom(webhookName: string): { server: string; channel: string } | null {
  const m = /^(.+?)\s+#([^\s#]+)\s*$/.exec(webhookName.trim());
  return m ? { server: m[1], channel: m[2] } : null;
}

/* -------------------------------- heartbeat -------------------------------- */

/** meta/intake: the last post seen per channel, and the pollers' own state. */
export interface IntakeMeta {
  channels?: Record<string, { lastAt: string; source: IntakeSource; name?: string }>;
  /** The last time a reader's tab on each channel said it was open. */
  tabs?: Record<string, { seenAt: string; source: IntakeSource; name?: string }>;
  discord?: Record<string, string>;
  /** How many posts stand at each status, counted every few minutes, for the page's intake line. */
  counts?: Partial<Record<PostStatus, number>>;
  youtube?: Record<string, string>;
  updatedAt?: string;
}

/** The heartbeat after a post: the channel's last post moves forward, never back. */
export function withHeartbeat(meta: IntakeMeta, p: Pick<IntakePost, "channelId" | "postedAt" | "source" | "channelName">): IntakeMeta {
  const prev = meta.channels?.[p.channelId];
  if (prev && Date.parse(prev.lastAt) >= Date.parse(p.postedAt)) return meta;
  return { ...meta, channels: { ...(meta.channels ?? {}), [p.channelId]: { lastAt: new Date(Date.parse(p.postedAt)).toISOString(), source: p.source, name: p.channelName ?? prev?.name } } };
}

export const tabBeatSchema = z.object({ source: z.enum(INTAKE_SOURCES), channelId: z.string().min(1).max(64), channelName: z.string().max(120).optional() });
/** A tab's heartbeat: the channel is being read, whether or not anyone posted. */
export function withTabBeat(meta: IntakeMeta, b: z.infer<typeof tabBeatSchema>, now: Date): IntakeMeta {
  const prev = meta.tabs?.[b.channelId];
  return { ...meta, tabs: { ...(meta.tabs ?? {}), [b.channelId]: { seenAt: now.toISOString(), source: b.source, name: b.channelName ?? prev?.name } } };
}

/** Channels quiet for longer than `hours` on a weekday (UTC): a sign the intake has stopped, not that the coach has. Weekends are left alone. */
export function silentChannels(meta: IntakeMeta, channels: ChannelMap, now: number, hours = 2): { channelId: string; name: string; hoursQuiet: number }[] {
  const day = new Date(now).getUTCDay();
  if (day === 0 || day === 6) return [];
  // A channel with a reader's tab is heard from when the tab last said so; a channel with only posts, when the last post came.
  const seen = new Map<string, { at: number; name?: string }>();
  for (const [id, c] of Object.entries(meta.channels ?? {})) seen.set(id, { at: Date.parse(c.lastAt), name: c.name });
  for (const [id, t] of Object.entries(meta.tabs ?? {})) seen.set(id, { at: Math.max(Date.parse(t.seenAt), seen.get(id)?.at ?? 0), name: seen.get(id)?.name ?? t.name });
  return Array.from(seen.entries())
    // Only channels in the map are watched (any channel, while there is no map yet), and not the ones marked quiet by nature.
    .filter(([id]) => (channels[id] ? !(channels[id] as ChannelInfo & { quiet?: boolean }).quiet : !Object.keys(channels).length))
    .map(([channelId, c]) => ({ channelId, name: channels[channelId]?.name ?? c.name ?? channelId, hoursQuiet: (now - c.at) / 3_600_000 }))
    .filter((c) => c.hoursQuiet > hours)
    .sort((a, b) => b.hoursQuiet - a.hoursQuiet);
}

/* -------------------------------- video tiers ------------------------------ */

export const WATCH_TIERS = ["watch", "log", "skim", "skip"] as const;
export type WatchTier = (typeof WATCH_TIERS)[number];
/** meta/videoRules: { rules: VideoRule[] }. The first rule that fits decides. */
export interface VideoRule {
  coach: string;
  /** Words the title must contain, case aside; empty or "*" for every video of that coach. */
  titleMatch?: string;
  tier: WatchTier;
}
export const videoRuleSchema = z.object({ coach: z.string().min(1).max(64), titleMatch: z.string().max(120).optional(), tier: z.enum(WATCH_TIERS) });

const titleFits = (title: string, match?: string) => {
  const m = (match ?? "").trim().toLowerCase();
  return !m || m === "*" || title.toLowerCase().includes(m);
};

/**
 * A video's tier. The coach is the presenter, not the channel it was posted
 * in: the same show can be presented by different people on different days.
 * A rule for that coach decides first; without one, a main coach's videos
 * are skimmed and a muted coach's skipped; everything else is logged.
 */
export function videoTier(v: { coach?: string | null; title?: string }, rules: VideoRule[], tiers: Record<string, string>): { tier: WatchTier; rule: number | null } {
  const coach = v.coach ?? "";
  const title = v.title ?? "";
  const i = rules.findIndex((r) => r.coach === coach && titleFits(title, r.titleMatch));
  if (i >= 0) return { tier: rules[i].tier, rule: i };
  if (tiers[coach] === "muted") return { tier: "skip", rule: null };
  if (tiers[coach] === "t1") return { tier: "skim", rule: null };
  return { tier: "log", rule: null };
}
export const TIER_ORDER: Record<WatchTier, number> = { watch: 0, log: 1, skim: 2, skip: 3 };

/* --------------------------------- YouTube --------------------------------- */

export interface FeedEntry {
  videoId: string;
  title: string;
  published: string;
  url: string;
  author: string;
}
const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** A channel's upload feed (YouTube's Atom feed), newest first as YouTube lists it. */
export function parseYoutubeFeed(xml: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const get = (tag: string) => unescape((new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(e)?.[1] ?? "").trim());
    const videoId = get("yt:videoId");
    if (!videoId) continue;
    out.push({ videoId, title: get("title"), published: get("published"), url: `https://www.youtube.com/watch?v=${videoId}`, author: get("name") });
  }
  return out;
}

/* ------------------------------- parser output ----------------------------- */

const num = z.number().finite();
const levelOut = z.object({ kind: z.enum(["support", "resistance", "target", "pivot", "zone"]).default("pivot"), label: z.string().max(160).default(""), price: num, priceHigh: num.optional(), horizon: z.enum(["scalp", "day", "swing"]).optional(), note: z.string().max(300).optional() });

/** What the parser hands back for one post. */
export const parsedPostSchema = z.object({
  kind: z.enum(["call", "trade", "video", "noise"]),
  confidence: z.number().min(0).max(1).default(0.5),
  coach: z.string().max(64).nullable().optional(),
  headline: z.string().max(300).optional(),
  items: z
    .array(z.object({ instrument: z.string().min(1).max(16), bias: z.enum(["bullish", "bearish", "two-sided", "none"]).default("none"), context: z.string().max(1_200).default(""), levels: z.array(levelOut).max(30).default([]) }))
    .max(12)
    .default([]),
  trades: z
    .array(z.object({ instrument: z.string().min(1).max(16), side: z.enum(["long", "short"]), status: z.enum(["planned", "open", "win", "loss", "be", "closed"]).default("open"), entry: num.optional(), stop: num.optional(), target: num.optional(), r: num.optional(), note: z.string().max(600).default("") }))
    .max(8)
    .default([]),
  video: z.object({ title: z.string().max(300), url: z.string().max(2_000).optional() }).optional(),
});
export type ParsedPost = z.infer<typeof parsedPostSchema>;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** The coach's stored call for that day, as far as a merge needs it. */
export interface ExistingCall {
  headline?: string;
  link?: string;
  items?: { instrument: string; levels?: { kind?: string; price?: unknown; priceHigh?: unknown }[]; [k: string]: unknown }[];
}
/** A coach's trade still running: a post closing it updates it rather than opening a second. */
export interface OpenTrade {
  id: string;
  instrument: string;
  side: "long" | "short";
}
const CLOSED = new Set(["win", "loss", "be", "closed"]);
const levelKey = (l: { kind?: string; price?: unknown; priceHigh?: unknown }) => `${l.kind ?? "pivot"}|${Number(l.price)}|${l.priceHigh == null ? "" : Number(l.priceHigh)}`;

/**
 * The writes a parsed post becomes. A call merges into the coach's call for
 * that day (one document a coach a day, its items keyed by instrument): a
 * later post's bias and context win, and its levels join the ones already
 * called rather than replacing them. A trade that closes or updates one of
 * the coach's open trades (same instrument and side) updates it; any other is
 * a document of its own, named after the post so a re-read overwrites rather
 * than duplicates. A video is the video's own document.
 */
export function writesFor(parsed: ParsedPost, post: IntakePost, coach: string, existingCall: ExistingCall | null, openTrades: OpenTrade[] = []): CallWrite[] {
  const day = new Date(Date.parse(post.postedAt)).toISOString().slice(0, 10);
  const link = post.links[0];
  const out: CallWrite[] = [];
  if (parsed.items.length) {
    const before = existingCall?.items ?? [];
    const fresh = parsed.items.map((it) => {
      const instrument = it.instrument.toUpperCase();
      const prev = before.find((b) => b.instrument.toUpperCase() === instrument);
      const levels = [...(prev?.levels ?? [])];
      const keys = new Set(levels.map(levelKey));
      for (const l of it.levels) if (!keys.has(levelKey(l))) levels.push(l);
      return { ...it, instrument, levels, at: post.postedAt, postId: postDocId(post) };
    });
    const keep = before.filter((it) => !fresh.some((f) => f.instrument === it.instrument.toUpperCase()));
    out.push({
      op: "update",
      collection: "calls",
      id: `${day}__${coach}`,
      data: { date: day, source: coach, at: post.postedAt, format: post.source === "youtube" ? "video" : "text", ...(parsed.headline && !existingCall?.headline ? { headline: parsed.headline } : {}), ...(link && !existingCall?.link ? { link } : {}), items: [...keep, ...fresh] },
    });
  }
  const used = new Set<string>();
  parsed.trades.forEach((t, i) => {
    const instrument = t.instrument.toUpperCase();
    const nums = { ...(t.entry != null ? { entry: t.entry } : {}), ...(t.stop != null ? { stop: t.stop } : {}), ...(t.target != null ? { target: t.target } : {}), ...(t.r != null ? { r: t.r } : {}) };
    const match = openTrades.find((o) => o.instrument === instrument && o.side === t.side && !used.has(o.id));
    if (match && (CLOSED.has(t.status) || t.status === "open")) {
      used.add(match.id);
      out.push({ op: "update", collection: "trades", id: match.id, data: { status: t.status, ...nums, ...(CLOSED.has(t.status) ? { closedAt: post.postedAt } : {}), ...(t.note ? { note: t.note } : {}), lastPostId: postDocId(post) } });
      return;
    }
    out.push({
      op: "set",
      collection: "trades",
      id: `${day}-${slug(coach)}-${slug(post.messageId)}-${i + 1}`,
      data: { source: coach, instrument, side: t.side, status: t.status, ...nums, date: day, openedAt: post.postedAt, note: t.note, postId: postDocId(post) },
    });
  });
  if (parsed.video) {
    const url = parsed.video.url ?? link ?? "";
    const yt = /(?:v=|youtu\.be\/|live\/)([A-Za-z0-9_-]{11})/.exec(url)?.[1];
    out.push({ op: "update", collection: "videos", id: yt ? `yt_${yt}` : `dc_${slug(post.messageId)}`, data: { source: coach, kind: yt ? "youtube" : "discord", title: parsed.video.title, url, date: day, at: post.postedAt, postId: postDocId(post) } });
  }
  return out;
}
