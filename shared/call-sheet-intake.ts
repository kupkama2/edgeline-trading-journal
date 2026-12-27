import { chartIntervals } from "./coach-interval";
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
  editedAt: z.string().refine(s => Number.isFinite(Date.parse(s))).optional(),
  postedAt: z.string().refine((s) => Number.isFinite(Date.parse(s)), "postedAt must be a date"),
  text: z.string().max(40_000).default(""),
  links: z.array(z.string().max(2_000)).max(50).default([]),
  imageUrls: z.array(z.string().max(2_000)).max(20).default([]),
  /** The channel's name, where the poster knows it: a hint when the channel is not in the map yet. */
  channelName: z.string().max(200).optional(),
  /** The message's own link, when the sender knows it (a Discord message link needs the server id, which a post does not carry). */
  url: z.string().max(500).optional(),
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
export interface Usage { model: string; input: number; output: number }
export interface StoredPost extends IntakePost {
  usage?: Usage[];
  finishedAt?: string;
  status: PostStatus;
  receivedAt: string;
  /** When a fuller copy put it in line to be read again. */
  queuedAt?: string;
  attribution?: string;
  reading?: Pick<ParsedPost, "items" | "trades" | "headline">;
  coach?: string | null;
  parsedAt?: string;
  model?: string;
  error?: string;
  /** When he last changed the words after they were first read. */
  reworded?: string;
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
  /** Since when every reader's tab has been silent, once the owner has been told; cleared when one is heard again. */
  readerDownAt?: string;
  updatedAt?: string;
}

/** A reader's tab says it is open every five minutes: three missed and the reader (its browser, its machine, its sign-in) is taken to be down. */
export const READER_QUIET_MS = 16 * 60_000;
/**
 * What to tell the owner about the reader, if anything: "down" the first time every tab has been silent too long,
 * "up" the first time one is heard after that. Nothing where no tab ever reported: there is no reader to miss.
 */
export function readerNews(meta: IntakeMeta, now: number, quietMs = READER_QUIET_MS): { say: "down" | "up"; lastAt: number; tabs: number } | null {
  const seen = Object.values(meta.tabs ?? {}).map((t) => Date.parse(t.seenAt)).filter(Number.isFinite);
  if (!seen.length) return null;
  const lastAt = Math.max(...seen);
  const down = now - lastAt > quietMs;
  if (down && !meta.readerDownAt) return { say: "down", lastAt, tabs: seen.length };
  if (!down && meta.readerDownAt) return { say: "up", lastAt, tabs: seen.length };
  return null;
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
  kind: z.enum(["call", "trade", "video", "video-summary", "noise"]),
  confidence: z.number().min(0).max(1).default(0.5),
  coach: z.string().max(64).nullable().optional(),
  headline: z.string().max(300).optional(),
  items: z
    .array(z.object({ chartTimeframe:z.enum(chartIntervals).optional(), instrument: z.string().min(1).max(16), bias: z.enum(["bullish", "bearish", "two-sided", "none"]).default("none"), lead: z.string().max(200).optional(), context: z.string().max(1_200).default(""), levels: z.array(levelOut).max(30).default([]) }))
    .max(12)
    .default([]),
  trades: z
    .array(z.object({ chartTimeframe:z.enum(chartIntervals).optional(), instrument: z.string().min(1).max(16), side: z.enum(["long", "short"]), status: z.enum(["planned", "open", "win", "loss", "be", "closed"]).default("open"), entry: num.optional(), entryHigh: num.optional(), stop: num.optional(), invalidation: z.string().transform((s) => s.slice(0, 600)).optional(), target: num.optional(), r: num.optional(), headline: z.string().max(200).optional(), note: z.string().max(600).default("") }))
    .max(8)
    .default([]),
  video: z.object({ title: z.string().max(300), url: z.string().max(2_000).optional() }).optional(),
  /** A channel's written summary of a stream: which show, the stream's link when the post gives it, and the summary itself. */
  summary: z.object({ show: z.string().max(160).default(""), videoUrl: z.string().max(2_000).optional(), text: z.string().max(6_000) }).optional(),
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
  /** Still waiting for its entry; otherwise he is in it. */
  planned?: boolean;
  /** Its entry as recorded. */
  entry?: number;
  /** The post that made it, and the last one that changed it. */
  postId?: string;
  lastPostId?: string;
  sourcePosts?: string[];
  stop?: number;
  target?: number;
  /** Closed already: only for the trades this post spoke of before. */
  over?: boolean;
  /** A post written after this one has spoken of it since. */
  later?: boolean;
  /** Whether one of those gave it a stop, a target. */
  stopSince?: boolean;
  targetSince?: boolean;
  /** Made by a post written after this one. */
  newer?: boolean;
}
const CLOSED = new Set(["win", "loss", "be", "closed"]);
const levelKey = (l: { kind?: string; price?: unknown; priceHigh?: unknown }) => `${l.kind ?? "pivot"}|${Number(l.price)}|${l.priceHigh == null ? "" : Number(l.priceHigh)}`;

/** The two prices of an entry range, low first; null for one price, or two that cannot be a range (one of them cut short or misread). */
function entryZoneOf(a?: number, b?: number): [number, number] | null {
  if (a == null || b == null || !(a > 0) || !(b > 0) || a === b) return null;
  const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
  return hi <= lo * 2 ? [lo, hi] : null;
}
/** The one price such a call is measured from. */
const middleOf = ([lo, hi]: [number, number]): number => Number(((lo + hi) / 2).toPrecision(10));

/**
 * The writes a parsed post becomes. A call merges into the coach's call for
 * that day (one document a coach a day, its items keyed by instrument): a
 * later post's bias and context win, and its levels join the ones already
 * called rather than replacing them. A trade that closes or updates one of
 * the coach's open trades (same instrument and side) updates it; any other is
 * a document of its own, named after the post so a re-read overwrites rather
 * than duplicates. A video is the video's own document.
 */
/** Two entries this close, as a part of the price, are of one trade. */
const NEAR = 0.05;
const entryOf = (t: ParsedPost["trades"][number]): { entry?: number; entryZone?: [number, number] } => {
  const from = t.entry ?? t.entryHigh;
  const range = entryZoneOf(from, t.entryHigh);
  return range ? { entry: middleOf(range), entryZone: range } : from != null ? { entry: from } : {};
};

/** What no later post gave a trade, from a post older than the last word on it. What a later post said stands, also when it said the trade goes on or is over. */
function filling(t: ParsedPost["trades"][number], o: OpenTrade, me: string): CallWrite[] {
  const data = { ...(o.entry == null ? entryOf(t) : {}), ...((o.stop == null || !o.stopSince) && t.stop != null && t.stop !== o.stop ? { stop: t.stop, ...(o.stop == null && t.invalidation ? { invalidation: t.invalidation } : {}) } : {}), ...((o.target == null || !o.targetSince) && t.target != null && t.target !== o.target ? { target: t.target } : {}) };
  if (o.over || !Object.keys(data).length) return [];
  // Kept among its posts, for an older one read after this to know who gave the level. The last word stays the newer post's.
  const from = o.postId === me ? {} : { sourcePosts: [...new Set([...(o.sourcePosts ?? []), me])].slice(-12) };
  return [{ op: "update", collection: "trades", id: o.id, data: { ...data, ...from } }];
}

/**
 * A post read again after later ones changed the trades it spoke of: which of those each trade in it is, by market
 * and side, then by entry, then by its place in the post. Null when nothing has moved on, and it is read as any other.
 */
function placed(parsed: ParsedPost, told: OpenTrade[], stem: string): Map<number, OpenTrade> | null {
  if (!told.some((o) => o.later)) return null;
  const pairs = parsed.trades.flatMap((t, i) => {
    const { entry } = entryOf(t);
    const exit = CLOSED.has(t.status);
    return told.flatMap((o) => {
      if (o.instrument !== t.instrument.toUpperCase() || o.side !== t.side) return [];
      const off = entry == null || o.entry == null ? null : Math.abs(entry - o.entry) / o.entry;
      // A plan at another price is a plan of its own; a trade he is in or out of is one already known.
      if (t.status === "planned" && off != null && off > NEAR) return [];
      // The same price first, then no price named, then another. An exit, or a trade he is in, is of a waiting plan only when no
      // trade he was in is left; an exit is of one a newer post closed at another price last.
      const price = (off == null ? 1 : off <= NEAR ? 0 : 2) + (exit && o.planned ? 3 : 0) + (exit && o.over && o.later && off != null && off > NEAR ? 4 : 0) + (t.status === "open" && o.planned && (off == null || off > NEAR) ? 3 : 0);
      // An exit this post told before is that one, else it is of a trade still running.
      const ended = !exit || (o.over && !o.later) ? 0 : o.over ? 2 : 1;
      return [{ i, o, by: [price, off ?? 0, ended, o.id === `${stem}${i + 1}` ? 0 : 1, o.over ? 1 : 0] }];
    });
  });
  const out = new Map<number, OpenTrade>();
  const used = new Set<string>();
  for (const { i, o } of pairs.sort((a, b) => a.by.map((x, n) => x - b.by[n]).find((d) => d !== 0) ?? 0)) {
    if (out.has(i) || used.has(o.id)) continue;
    out.set(i, o);
    used.add(o.id);
  }
  return out;
}

/** `told`: every trade this post spoke of when it was read before, closed ones too. */
export function writesFor(parsed: ParsedPost, post: IntakePost, coach: string, existingCall: ExistingCall | null, openTrades: OpenTrade[] = [], told: OpenTrade[] = [], readyAt?: number): CallWrite[] {
  // Stamp only newly published setups. Management updates never reset the
  // original delay, and an older level carried forward keeps its own timing.
  const timing = readyAt != null && post.source !== "youtube"
    ? { intakeDelayMs: Math.max(0, readyAt - Date.parse(post.postedAt)) } : {};
  const day = new Date(Date.parse(post.postedAt)).toISOString().slice(0, 10);
  const link = post.links[0];
  const out: CallWrite[] = [];
  if (parsed.items.length) {
    const before = existingCall?.items ?? [];
    const fresh = parsed.items.map((it) => {
      const instrument = it.instrument.toUpperCase();
      const prev = before.find((b) => b.instrument.toUpperCase() === instrument);
      const levels: Record<string, unknown>[] = [...(prev?.levels ?? [])];
      const keys = new Set(levels.map(levelKey));
      // Levels a written summary gives are tagged with it, so the page and the tasks can tell them from the coach's own post.
      for (const l of it.levels) if (!keys.has(levelKey(l))) levels.push({ ...l, ...timing, ...(parsed.kind === "video-summary" ? { note: l.note ?? "TZ summary", src: "summary" } : {}) });
      // What only a fuller reading gave (a plan, drawings) stays, and a post that says nothing about bias or context leaves them.
      const said = { ...it, bias: it.bias === "none" && prev?.bias ? prev.bias : it.bias, context: it.context || (prev?.context ?? ""), lead: it.lead ?? prev?.lead };
      if (said.lead == null) delete said.lead;
      return { ...prev, ...said, chartTimeframe: it.chartTimeframe ?? (prev?.postId === postDocId(post) ? prev.chartTimeframe : undefined), instrument, levels, at: post.postedAt, postId: postDocId(post) };
    });
    const keep = before.filter((it) => !fresh.some((f) => f.instrument === it.instrument.toUpperCase()));
    out.push({
      op: "update",
      collection: "calls",
      id: `${day}__${coach}`,
      data: { date: day, source: coach, at: post.postedAt, format: post.source === "youtube" ? "video" : "text", ...(parsed.headline && !existingCall?.headline ? { headline: parsed.headline } : {}), ...(link && !existingCall?.link ? { link } : {}), items: [...keep, ...fresh] },
    });
  }
  const me = postDocId(post);
  const used = new Set<string>();
  const stem = `${day}-${slug(coach)}-${slug(post.messageId)}-`;
  const places = placed(parsed, told, stem);
  const paired = new Set([...(places?.values() ?? [])].map((o) => o.id));
  const taken = new Set(told.map((o) => o.id));
  parsed.trades.forEach((t, i) => {
    const known = places?.get(i);
    const closed = CLOSED.has(t.status);
    // An exit read late still ends the trade: staying in one he left costs more than leaving one early.
    if (known?.later && (!closed || known.over)) {
      out.push(...filling(t, known, me));
      return;
    }
    const instrument = t.instrument.toUpperCase();
    const entry = entryOf(t);
    const range = entry.entryZone;
    const rest = { ...(t.stop != null ? { stop: t.stop } : {}), ...(t.target != null ? { target: t.target } : {}), ...(t.r != null ? { r: t.r } : {}) };
    const sameChart = parsed.items.filter(it => it.instrument.toUpperCase() === instrument);
    const chart = t.chartTimeframe ?? (sameChart.length === 1 ? sameChart[0].chartTimeframe : undefined);
    const view = chart ? {chartTimeframe:chart} : {};
    const ends = t.invalidation ? { invalidation: t.invalidation } : {};
    const here = openTrades.filter((o) => o.instrument === instrument && o.side === t.side && !used.has(o.id) && !(places && o.later && taken.has(o.id) && o.id !== known?.id));
    const same = here.filter((o) => !o.newer);
    // An exit is of a trade he is in before one still waiting.
    const match = same.find((o) => o.id === known?.id) ?? (closed ? same.find((o) => !o.planned) : undefined) ?? same[0];
    // A newer message is already in the same trade: this one, read late, tells how it began.
    const begun = !match && t.status === "open" ? here.find((o) => o.newer && (o.entry == null || entry.entry == null ? !o.planned : Math.abs(entry.entry - o.entry) <= o.entry * NEAR)) : undefined;
    if (begun) {
      used.add(begun.id);
      const [more] = filling(t, begun, me);
      if (more || begun.planned) out.push({ op: "update", collection: "trades", id: begun.id, data: { ...more?.data, ...(begun.planned ? { status: t.status } : {}) } });
      return;
    }
    if (match && (closed || t.status === "open")) {
      used.add(match.id);
      if (match.later && !closed) {
        out.push(...filling(t, match, me));
        return;
      }
      // The same post read again (its picture came later) may correct itself, unless another has spoken since.
      const again = match.postId === me && (!match.lastPostId || match.lastPostId === me);
      // Else a range told again is where he meant to enter: it does not move the entry of a trade he is in or out of.
      const keep = !again && range && match.entry != null && (closed || !match.planned);
      // Nor does a later post change how a running trade's stop works: it could rest wider than the trade was sized for.
      const sourcePosts = [...new Set([...(match.sourcePosts ?? []), match.lastPostId, me].filter((x): x is string => !!x && x !== match.postId))].slice(-12);
      out.push({ op: "update", collection: "trades", id: match.id, data: { ...(sourcePosts.length > 1 ? { sourcePosts } : {}), status: t.status, ...(keep ? {} : entry), ...rest, ...(again ? { ...ends, ...view } : {}), ...(closed ? { closedAt: post.postedAt } : {}), ...(t.note ? { note: t.note } : {}), ...(t.headline ? { headline: t.headline } : {}), lastPostId: me } });
      return;
    }
    // One of its trades no newer message spoke of is corrected where it stands.
    const own = places && !known ? told.find((o) => !o.later && !o.over && o.postId === me && o.instrument === instrument && !paired.has(o.id)) : undefined;
    if (own) paired.add(own.id);
    // A second reading that sees the trade itself otherwise (side, entry) comes too late to change it, and is no second trade.
    const gone = !closed && places && !known && !own ? told.find((o) => o.later && o.postId === me && o.instrument === instrument && !paired.has(o.id)) : undefined;
    if (gone) {
      paired.add(gone.id);
      return;
    }
    // Its usual place, unless another of this post's trades stands there and has moved on.
    const stands = own ?? (known?.postId === me ? known : undefined);
    let id = stands ? stands.id : `${stem}${i + 1}`;
    if (places) for (let n = 1; id !== stands?.id && taken.has(id); n++) id = `${stem}${n}`;
    taken.add(id);
    out.push({
      op: "set",
      collection: "trades",
      id,
      data: { ...timing, ...view, source: coach, instrument, side: t.side, status: t.status, ...entry, ...rest, ...ends, date: day, openedAt: post.postedAt, note: t.note, ...(t.headline ? { headline: t.headline } : {}), postId: me },
    });
  });
  if (parsed.video) {
    const url = parsed.video.url ?? link ?? "";
    const yt = /(?:v=|youtu\.be\/|live\/)([A-Za-z0-9_-]{11})/.exec(url)?.[1];
    out.push({ op: "update", collection: "videos", id: yt ? `yt_${yt}` : `dc_${slug(post.messageId)}`, data: { source: coach, kind: yt ? "youtube" : "discord", title: parsed.video.title, url, date: day, at: post.postedAt, postId: postDocId(post) } });
  }
  return out;
}

/* ------------------------------ stream schedule ---------------------------- */

/**
 * meta/streamSchedule: the regular slots of a shared stream channel, so a
 * video is given to the coach whose slot it fits, not the one its title
 * names (two coaches both call theirs "Daily Update"). `overrides` move one
 * day's slot. Times are local to `tz` (default Europe/Prague).
 */
export interface StreamSlot {
  /** 1 = Monday ... 7 = Sunday. */
  days: number[];
  /** "HH:MM" local time. */
  time: string;
  show: string;
  coach: string;
  tier?: WatchTier;
  /** False while the host is a guess: the video is filed but flagged. */
  confirmed?: boolean;
}
export interface StreamSchedule {
  tz?: string;
  slots: StreamSlot[];
  overrides?: { date: string; time: string; show?: string; coach: string; tier?: WatchTier }[];
  /** How far from a slot a stream may start and still be that slot, in minutes (default 120). */
  windowMin?: number;
}

/** A moment's local weekday (1-7), date and minutes in a time zone. */
export function localParts(ms: number, tz = "Europe/Prague"): { day: number; date: string; min: number } {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(String(p.weekday)) + 1;
  return { day, date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
const hm = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The slot a stream that started at `at` fits: the nearest within the window
 * on that weekday (a day's override replaces the regular slots of that show),
 * a title naming the slot's show winning a tie. Null when nothing fits: the
 * video is then flagged, never guessed.
 */
export function slotFor(at: string, title: string, schedule: StreamSchedule | null | undefined): (StreamSlot & { override?: boolean; offMin: number }) | null {
  if (!schedule?.slots?.length && !schedule?.overrides?.length) return null;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  const { day, date, min } = localParts(ms, schedule.tz);
  const win = schedule.windowMin ?? 120;
  const over = (schedule.overrides ?? []).filter((o) => o.date === date).map((o) => ({ days: [day], time: o.time, show: o.show ?? "", coach: o.coach, tier: o.tier, confirmed: true, override: true }));
  const moved = new Set(over.map((o) => norm(o.show)).filter(Boolean));
  const regular = (schedule.slots ?? []).filter((s) => s.days.includes(day) && !moved.has(norm(s.show)));
  const t = norm(title);
  const fits = [...over, ...regular]
    .map((s) => ({ ...s, offMin: Math.abs(min - hm(s.time)) }))
    .filter((s) => s.offMin <= win)
    .sort((a, b) => Number(!!b.show && t.includes(norm(b.show))) - Number(!!a.show && t.includes(norm(a.show))) || a.offMin - b.offMin);
  return fits[0] ?? null;
}
