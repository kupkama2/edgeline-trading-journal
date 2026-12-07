/**
 * A coach's record on the Call Sheet: what their posted trades came to in
 * R, and how often price reacted at the levels they gave. Also the small
 * readings the coach, video and trade views share.
 */
import { initialStop } from "./call-sheet-trades";
import { isHidden, isT1, levelOutcome, median, type CallCtx, type CallDoc, type CallItem, type CallLevel, type CoachTrade, type LevelOutcome } from "./call-sheet-view";

/** A level that has an outcome, with where and when it was given. */
export interface ScoredLevel {
  date: string;
  src: string;
  inst: string;
  l: CallLevel & { lvAt?: string };
  o: LevelOutcome;
}

/** Every priced level of every coach in view, with what price did at it. */
export function scoredLevels(ctx: Pick<CallCtx, "calls" | "candles" | "hidden" | "tiers">): ScoredLevel[] {
  const rows: ScoredLevel[] = [];
  ctx.calls.forEach((c) => {
    if (isHidden(ctx, c.source)) return;
    (c.items ?? []).forEach((it) =>
      (it.levels ?? []).forEach((l) => {
        if (typeof l.price !== "number") return;
        const at = it.at ?? c.at;
        const o = levelOutcome(l, it.instrument, at, ctx.candles);
        if (o?.status) rows.push({ date: c.date, src: c.source, inst: it.instrument, l: { ...l, lvAt: at }, o });
      }),
    );
  });
  return rows;
}

const TOUCHED = ["held", "broke", "stalled", "testing"];
const mean = (a: number[]): number | null => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export interface LevelAgg {
  n: number;
  reached: number;
  held: number;
  broke: number;
  open: number;
  /** Of the levels decided either way, the share that held; null when none is decided. */
  heldRate: number | null;
  /** Medians, as a percentage of price across instruments, in price for one. */
  over: number | null;
  overMax: number | null;
  bounce: number | null;
  through: number | null;
}
/** Levels counted: across instruments in percent, for one instrument (`inst` given) in price. */
export function aggLevels(rows: ScoredLevel[], inst?: string | null): LevelAgg {
  const reached = rows.filter((r) => TOUCHED.includes(r.o.status ?? ""));
  const held = reached.filter((r) => r.o.status === "held");
  const broke = reached.filter((r) => r.o.status === "broke");
  const decided = held.length + broke.length;
  const val = (r: ScoredLevel, f: "overshoot" | "bounce") => (inst ? r.o[f] : r.o[f === "overshoot" ? "overshootPct" : "bouncePct"]) ?? 0;
  return {
    n: rows.length,
    reached: reached.length,
    held: held.length,
    broke: broke.length,
    open: rows.filter((r) => r.o.status === "waiting").length,
    heldRate: decided ? held.length / decided : null,
    over: median(held.map((r) => val(r, "overshoot"))),
    overMax: held.length ? Math.max(...held.map((r) => val(r, "overshoot"))) : null,
    bounce: median(held.map((r) => val(r, "bounce"))),
    through: median(broke.map((r) => val(r, "overshoot"))),
  };
}

export interface CoachPerf {
  id: string;
  tr: CoachTrade[];
  rows: ScoredLevel[];
  W: number;
  L: number;
  /** Breakeven. */
  F: number;
  O: number;
  closed: number;
  /** Closed trades that carry an R figure, and what they add up to. */
  nR: number;
  sum: number;
  avg: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  winRate: number | null;
  best: number | null;
  worst: number | null;
  /** The last ten closed trades, oldest first. */
  form: CoachTrade[];
  lv: {
    n: number;
    touched: number;
    react: number;
    /** Reacted and did not fail on a later test. */
    clean: number;
    fail: number;
    front: number;
    rate: number | null;
    long: { n: number; ok: number };
    short: { n: number; ok: number };
    /** Median bounce on levels that worked, in price. */
    b15: number | null;
    scalp: boolean;
  };
}

export function coachPerf(id: string, rows0: ScoredLevel[], trades0: CoachTrade[]): CoachPerf {
  const tr = trades0.filter((t) => t.source === id);
  const rows = rows0.filter((r) => r.src === id);
  const n = (s: string) => tr.filter((t) => t.status === s).length;
  const W = n("win");
  const L = n("loss");
  const F = n("be");
  const O = n("open");
  const wr = tr.filter((t) => isNum(t.r) && t.status !== "open");
  const rs = wr.map((t) => t.r as number);
  const touched = rows.filter((r) => TOUCHED.includes(r.o.status ?? ""));
  const react = touched.filter((r) => r.o.status === "held");
  const side = (k: "long" | "short") => {
    const t = touched.filter((r) => (r.l.kind === "resistance") === (k === "short"));
    return { n: t.length, ok: t.filter((r) => r.o.status === "held").length };
  };
  return {
    id,
    tr,
    rows,
    W,
    L,
    F,
    O,
    closed: W + L + F,
    nR: wr.length,
    sum: rs.reduce((x, y) => x + y, 0),
    avg: mean(rs),
    avgWin: mean(wr.filter((t) => t.status === "win").map((t) => t.r as number)),
    avgLoss: mean(wr.filter((t) => t.status === "loss").map((t) => t.r as number)),
    winRate: W + L ? W / (W + L) : null,
    best: rs.length ? Math.max(...rs) : null,
    worst: rs.length ? Math.min(...rs) : null,
    form: tr
      .filter((t) => t.status !== "open" && t.status !== "planned")
      .sort((p, q) => String(q.date).localeCompare(String(p.date)))
      .slice(0, 10)
      .reverse(),
    lv: {
      n: rows.length,
      touched: touched.length,
      react: react.length,
      clean: react.filter((r) => !r.o.laterBroke).length,
      fail: touched.filter((r) => r.o.status === "broke").length,
      front: rows.filter((r) => r.o.status === "front_run").length,
      rate: touched.length ? react.length / touched.length : null,
      long: side("long"),
      short: side("short"),
      b15: median(react.map((r) => r.o.b15 ?? r.o.bounce).filter(isNum)),
      scalp: rows.some((r) => !!r.o.scalp),
    },
  };
}

export interface CoachVerdict {
  cls: "bullish" | "bearish" | "mixed" | "none";
  txt: string;
}
/** One line on a record: by the trades when there are five with an R figure, by the levels when eight were touched. */
export function coachVerdict(p: CoachPerf): CoachVerdict {
  if (p.nR >= 5) return p.sum > 0 ? { cls: "bullish", txt: "Profitable so far" } : { cls: "bearish", txt: "Losing so far" };
  if (p.lv.touched >= 8) {
    const rate = p.lv.rate ?? 0;
    return rate >= 0.6 ? { cls: "bullish", txt: "Levels mostly react" } : rate <= 0.4 ? { cls: "bearish", txt: "Levels mostly fail" } : { cls: "mixed", txt: "Levels are mixed" };
  }
  return { cls: "none", txt: "Too little data" };
}

/** Best record first: those with R figures by total R, then by how many levels were touched. */
export const rankCoaches = (perfs: CoachPerf[]): CoachPerf[] => perfs.slice().sort((x, y) => Number(y.nR > 0) - Number(x.nR > 0) || y.sum - x.sum || y.lv.touched - x.lv.touched);

/* ---------------------------------- feed --------------------------------- */

export interface FeedItem {
  at?: string;
  kind?: string;
  source?: string;
  instrument?: string;
  text?: string;
  tradeId?: string;
  [k: string]: unknown;
}
export interface CallFeed {
  items?: FeedItem[];
  lastChangeAt?: string;
  lastRunAt?: string;
}
/** What a trade's feed line is known by when it is dismissed: as `feedKey` in call-sheet-desk has it, and as it was before. */
const isDismissed = (dismissed: ReadonlySet<string>, i: FeedItem): boolean =>
  dismissed.has(["trade", i.kind, i.tradeId].join("|")) || dismissed.has([i.at, i.kind, i.source, i.instrument, String(i.text ?? "").slice(0, 40)].join("|"));
/** Trades the last check that changed anything brought, less the ones dismissed. */
export function newTradeIds(feed: CallFeed | null | undefined, dismissed: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!feed?.lastChangeAt) return out;
  (feed.items ?? []).forEach((i) => {
    if (i.at === feed.lastChangeAt && i.tradeId && !isDismissed(dismissed, i)) out.add(i.tradeId);
  });
  return out;
}

/* --------------------------------- videos -------------------------------- */

export interface VideoDoc {
  id: string;
  source?: string;
  who?: string;
  title?: string;
  kind?: string;
  url?: string;
  editUrl?: string;
  discordUrl?: string;
  date?: string;
  at?: string;
  status?: string;
  /** Set at intake from meta/videoRules: watch, log, skim or skip. */
  watchTier?: string;
  /** Which rule set it (its place in the list), null when the coach's tier did. */
  matchedRule?: number | null;
  /** The full read of the transcript: queued for the ones to watch, or asked for by hand. */
  deepRead?: { state?: string; askedAt?: string };
  /** What the full read left: whether there was a transcript, and how many frames were read. Written by the read itself. */
  deep?: { at?: string; transcript?: boolean; frames?: number; version?: string };
  /** A read on the reader's own PC, asked for by hand: asked, then done or failed, set by the PC's run. */
  pcRun?: { state?: string; askedAt?: string; doneAt?: string; reason?: string };
  /** The stream-schedule slot that decided its coach, or noSlot when none fit. */
  slot?: { show: string; time: string; confirmed: boolean; override?: boolean };
  noSlot?: boolean;
  note?: string;
  tldr?: string;
  verdict?: string;
  signals?: { instrument?: string; bias?: string; text?: string }[];
  tzSummary?: string;
  tzSummaryUrl?: string;
  [k: string]: unknown;
}
export const videoStatus = (v: Pick<VideoDoc, "status">): "new" | "queue" | "watched" | "skip" => (v.status === "queue" || v.status === "watched" || v.status === "skip" ? v.status : "new");
/** How far a video has been read: asked of the PC and waiting, transcribed, read from frames alone, failed, or not at all. */
export type VideoRead = "asked" | "transcribed" | "frames" | "failed" | "none";
export function videoRead(v: Pick<VideoDoc, "deep" | "pcRun">): VideoRead {
  const asked = Date.parse(v.pcRun?.askedAt ?? "");
  const read = Date.parse(v.deep?.at ?? "");
  // Asked again after the last read: waiting, whatever was read before.
  if (v.pcRun?.state === "asked" && !(read > asked)) return "asked";
  if (v.deep?.transcript) return "transcribed";
  if (v.deep) return "frames";
  return v.pcRun?.state === "failed" ? "failed" : "none";
}
/** What to save when the reader asks their PC to read a video. */
export const pcRunPatch = (now: string) => ({ pcRun: { state: "asked", askedAt: now }, deepRead: { state: "queued", askedAt: now } });

/** A video's watch tier rank: watch first, skip last; a video from before tiers ranks as logged. */
const TIER_RANK: Record<string, number> = { watch: 0, log: 1, skim: 2, skip: 3 };
const tierRank = (v: VideoDoc): number => TIER_RANK[String(v.watchTier)] ?? 1;
/** The videos in view: the ones to watch first, then first-tier coaches, then newest first. */
export function sortedVideos<V extends VideoDoc>(videos: V[], ctx: Pick<CallCtx, "hidden" | "tiers">): V[] {
  return videos
    .filter((v) => !isHidden(ctx, v.source ?? ""))
    .sort((a, b) => tierRank(a) - tierRank(b) || Number(isT1(ctx, b.source ?? "")) - Number(isT1(ctx, a.source ?? "")) || String(b.at).localeCompare(String(a.at)));
}
/** The stored call a video is the source of: by its link, or the coach's only video call of that day. */
export function videoCall(v: VideoDoc, calls: CallDoc[], videos: VideoDoc[]): CallDoc | null {
  const cs = calls.filter((c) => c.source === v.source);
  const urls = [v.url, v.editUrl, v.discordUrl].filter(Boolean);
  const byLink = cs.find((c) => c.link && urls.includes(c.link));
  if (byLink) return byLink;
  const alone = videos.filter((x) => x.source === v.source && x.date === v.date).length === 1;
  return alone ? (cs.find((c) => c.date === v.date && c.format === "video" && !c.link) ?? null) : null;
}

/* ---------------------------------- trades ------------------------------- */

/** The coach's latest word on a trade's instrument, on or before the trade's day. */
export function tradeCall(t: CoachTrade, calls: CallDoc[]): { call: CallDoc; item: CallItem } | null {
  const mine = calls.filter((c) => c.source === t.source && c.date <= String(t.date)).sort((a, b) => b.date.localeCompare(a.date));
  for (let i = 0; i < mine.length; i++) {
    const c = mine[i];
    const its = (c.items ?? []).filter((x) => x.instrument === t.instrument).sort((a, b) => String(b.at ?? c.at).localeCompare(String(a.at ?? c.at)));
    if (its.length) return { call: c, item: its[0] };
  }
  return null;
}

export interface TradeResultInput {
  status: "win" | "loss" | "be" | "closed";
  /** As typed: empty when left blank. */
  r: string;
  exit: string;
}
/**
 * The change to store when the reader marks a trade's result. R is taken as
 * given; left empty, it is worked out from an exit price when the trade has
 * an entry, a stop and a side, and is nought for a breakeven.
 */
export function tradeResultPatch(t: CoachTrade, input: TradeResultInput, nowIso: string): Record<string, unknown> {
  const dir = t.side === "long" ? 1 : t.side === "short" ? -1 : 0;
  // One R is the distance to the first stop, as everywhere else: a stop moved later does not change it.
  const s0 = initialStop(t);
  const risk = isNum(t.entry) && s0 != null ? Math.abs(t.entry - s0) : null;
  let r = parseFloat(input.r);
  const ex = parseFloat(input.exit);
  if (Number.isNaN(r) && !Number.isNaN(ex) && risk && dir && isNum(t.entry)) r = Math.round((((ex - t.entry) * dir) / risk) * 100) / 100;
  if (Number.isNaN(r) && input.status === "be") r = 0;
  const patch: Record<string, unknown> = { status: input.status, closedBy: "reader", manual: true, closedAt: t.status === "open" || !t.closedAt ? nowIso : t.closedAt };
  if (!Number.isNaN(r)) patch.r = r;
  if (!Number.isNaN(ex)) patch.exit = ex;
  return patch;
}

export const TRADE_STATUS_WORD: Record<string, string> = { win: "Win", loss: "Loss", be: "Breakeven", open: "Open", closed: "Done", planned: "Planned" };
