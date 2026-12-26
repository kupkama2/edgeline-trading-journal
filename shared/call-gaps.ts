/**
 * What the reading of the coaches left undone: shows nobody read, plans with a price that no trade carries, trades
 * nothing can act on, and trades saved twice. Read after each run, which works the list down. A gap that is right as
 * it is (a cancelled show, an idea with no price) is settled in meta/gapsDone: its key, with the reason.
 *
 * Nothing here writes, and nothing trades on it. The documents are written by a model: one that cannot be read is
 * listed as a gap itself and takes nothing else with it. In doubt a line is listed, since a gap can be settled and
 * a missed one cannot be seen.
 */
import type { CallDoc, CoachTrade } from "./call-sheet-view";
import { localParts, slotFor, type StreamSchedule } from "./call-sheet-intake";
import { entryRange, initialStop } from "./call-sheet-trades";
import type { VideoDoc } from "./call-sheet-stats";

export interface CallGap {
  /** Stays the same from run to run, so that it can be settled. */
  key: string;
  kind: "show" | "unread" | "plan" | "trade" | "double" | "broken";
  source: string;
  what: string;
}

export interface GapInput {
  calls: CallDoc[];
  trades: CoachTrade[];
  videos: VideoDoc[];
  schedule: StreamSchedule | null;
  settled: Record<string, unknown>;
  now: number;
  /** How far back to look. */
  days?: number;
}

const DAY = 86_400_000;
/** A show is given this long after its start to be found and read. */
const GRACE_MS = 4 * 3600_000;
/** Two prices this near each other are the same one, said a little differently. */
const SAME = 0.002;
/** Two entries into one trade are written within minutes of each other. */
const DOUBLE_MS = 10 * 60_000;
/** A plan is one line; what runs on longer than this is not read further. */
const LINE = 600;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
const near = (a: number, b: number) => Math.abs(a - b) <= SAME * b;
const str = (x: unknown): string => (typeof x === "string" ? x : "");
const list = <T>(x: T[] | null | undefined): T[] => (Array.isArray(x) ? x.filter((v) => v != null && typeof v === "object") : []);
const words = (s: unknown) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Milliseconds of the first of these that is a time, else NaN. */
const timeOf = (...xs: unknown[]): number => xs.map((x) => Date.parse(str(x))).find((ms) => Number.isFinite(ms)) ?? NaN;

/** One document's gaps, or, when it cannot be read, that. */
function each<T>(docs: T[], key: (d: T) => string, source: (d: T) => string, read: (d: T) => CallGap[]): CallGap[] {
  return docs.flatMap((d) => {
    try {
      return read(d);
    } catch (err) {
      return [{ key: `broken:${key(d)}`, kind: "broken" as const, source: source(d), what: `${key(d)} cannot be read: ${String((err as Error)?.message ?? err).slice(0, 120)}` }];
    }
  });
}

/* ------------------------------------ plans ----------------------------------- */

/** What a number is when one of these follows it: a count, a timeframe or an average, not a price. */
const UNIT = /^\s*(?:-\s*)?(?:(?:x|r|h|m|d|w|min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?|closes?|candles?|bars?|times|taps?|touch(?:es)?|ticks?|points?|pts|contracts?)\b|(?:[a-z]\d+\s+)?(?:ema|sma|ma)s?\b)/i;

const MONTH = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+$/i;
const n0 = (m: RegExpMatchArray) => (m[2] || m[3] || m[1].includes(",") ? Infinity : Number(m[1]));

/** Prices in a line of a plan: "46,400-46,500", "7,316", "51k". Not ratios, percentages, counts, dates, timeframes or averages ("100 MA"). */
export function pricesIn(line: string): number[] {
  const text = line.slice(0, LINE);
  const out: number[] = [];
  let short = false;
  for (const m of text.matchAll(/(?<![\w.,#])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(k\b)?/gi)) {
    const after = text.slice(m.index + m[0].length);
    const before = text.slice(0, m.index);
    // "46-46.5k": the k is said once, for both.
    const k = !!m[3] || (short = !m[1].includes(",") && /^\s*[-–]\s*\d+(\.\d+)?k\b/i.test(after));
    if (!short && !m[3] && (/^(?:[\w%]|[:.,]\d)/.test(after) || (n0(m) <= 1000 && UNIT.test(after)))) continue;
    // "9/21 EMA" and "24/7", but not "46,000/45,500".
    if (n0(m) <= 1000 && /^\/\d+\s*(?:ema|sma|ma)s?\b/i.test(after)) continue;
    if (n0(m) <= 31 && (/^\/\d/.test(after) || /\d\/$/.test(before))) continue;
    if (/\d:$/.test(before) || /^\s*%/.test(after) || (n0(m) <= 31 && (MONTH.test(before.slice(-10)) || /^\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(after)))) continue;
    short = false;
    const n = Number(m[1].replace(/,/g, "") + (m[2] ?? "")) * (k ? 1000 : 1);
    if (n > 0) out.push(n);
  }
  return out;
}

type Side = "long" | "short";
const LONG = /\b(?:longs?|longing|buys?|buying)\b/i;
const SHORT = /\b(?:shorts?|shorting|sells?(?![ -]?offs?\b)|selling(?![ -]?off\b))\b/i;
const NOT = /\b(?:no|not|never|without|don'?t|won'?t|wouldn'?t)\s+(?:(?:a|any|new|more|to|go|going|be|take|taking)\s+)*(?:longs?|longing|shorts?|shorting|buys?|buying|sells?|selling)\b/gi;
/** Lines that tell what was, what he holds or what he thinks, by the tag or word they open with. */
const TOLD = /^(?:bias|context|remarks?|options|took|taken|holding|chart|review|recap|result|\d{1,2}:\d{2}|\d{1,2} [a-z]{3} \d{1,2}:\d{2})\b/i;

/**
 * What a line of a plan would do: the prices it acts at (what stands before its first arrow, its stop and its target)
 * and the side, when it names one. Null for a line that says what was done, seen or thought, one that names its trade,
 * one the reading left out with a reason, and one that leads to no trade and no target.
 */
export function planOf(line: string): { at: number[]; side: Side | null } | null {
  const said = line.slice(0, LINE).trim().replace(/^(?:[-*•]\s*|\d{1,2}[.)]\s+|(?:update|live stream)[^:→]{0,60}:\s*)+/i, "");
  if (!said || TOLD.test(said) || /\btrades\/\d{4}-|\(not a trade\b/i.test(said)) return null;
  const [when, ...then] = said.replace(NOT, " ").split(/→|->|=>/);
  const plain = `${when} ${then.join(" ")}`;
  const [l, s] = [LONG.test(plain), SHORT.test(plain)];
  if (!l && !s && !pricesIn(then.join(" ")).length) return null;
  // Up to his stop and target; "sweeps the stops below 46,000" has its price after the word.
  const upTo = pricesIn(when.split(/\b(?:stops?|sl|invalid(?:ation|ated)?|targets?|tps?\d?)\b/i)[0]);
  const at = upTo.length ? upTo : pricesIn(when);
  return at.length ? { at, side: l === s ? null : l ? "long" : "short" } : null;
}

/** Where a trade is entered, or what it waits for. Its stop and target say nothing about the plan it came from. */
const entriesOf = (t: CoachTrade): number[] => {
  const zone = entryRange(t);
  return [t.entry, t.triggerPrice, ...(zone ? [zone.lo, zone.hi] : []), ...(Array.isArray(t.zone) ? t.zone : [])].filter(isNum);
};

function planGaps({ calls, trades }: GapInput, from: number): CallGap[] {
  const out = new Map<string, CallGap>();
  const rest = each(calls, (c) => `calls/${c.id}`, (c) => str(c.source), (c) => {
    const day = timeOf(c.date, c.at);
    if (day < from) return [];
    for (const it of list(c.items)) {
      // A plan is often carried from the days before, so an older trade of the same coach still counts.
      const theirs = trades.filter((t) => t.source === c.source && t.instrument === it.instrument && !(timeOf(t.date, t.openedAt) < day - 7 * DAY));
      // Futures levels are followed on their own by the pilot, without a trade.
      const levels = /^(ES|NQ)$/.test(str(it.instrument)) ? list(it.levels).map((l) => l.price).filter(isNum) : [];
      for (const line of Array.isArray(it.plan) ? it.plan : []) {
        const plan = planOf(str(line));
        if (!plan) continue;
        const { at, side } = plan;
        const saved = theirs.some((t) => !(side && t.side && t.side !== side) && entriesOf(t).some((p) => at.some((a) => near(p, a))));
        if (saved || levels.some((p) => at.some((a) => near(p, a)))) continue;
        const key = `plan:${c.id}:${it.instrument}:${side ?? "either"}:${at.join("-")}`;
        if (!out.has(key)) out.set(key, { key, kind: "plan", source: str(c.source), what: `${it.instrument}: ${str(line).trim().slice(0, 240)}` });
      }
    }
    return [];
  });
  return [...out.values(), ...rest];
}

/* ------------------------------------ shows ----------------------------------- */

interface Show { date: string; time: string; show: string; coach: string; at: number }

/** The scheduled shows since `from` that have had time to be read, today's first. */
function shows(schedule: StreamSchedule, from: number, now: number): Show[] {
  const tz = schedule.tz;
  const today = localParts(now, tz);
  const out: Show[] = [];
  for (let back = 0; ; back++) {
    // Noon, so that a clock change never lands on the wrong day.
    const noon = Date.parse(`${today.date}T12:00:00Z`) - back * DAY;
    if (noon < from) return out;
    const { day, date, min } = localParts(noon, tz);
    const over = list(schedule.overrides).filter((o) => o.date === date);
    // An override moves that coach's show, not another coach's of the same name.
    const kept = list(schedule.slots).filter((s) => s.confirmed !== false && Array.isArray(s.days) && s.days.includes(day) && !over.some((o) => o.coach === s.coach && !!o.show && words(o.show) === words(s.show)));
    for (const s of [...over, ...kept]) {
      const hm = /^(\d{1,2}):(\d{2})$/.exec(str(s.time));
      if (!hm || !s.coach) continue;
      const at = noon + (Number(hm[1]) * 60 + Number(hm[2]) - min) * 60_000;
      if (now - at >= GRACE_MS) out.push({ date, time: s.time, show: str(s.show), coach: s.coach, at });
    }
  }
}

function showGaps({ videos, schedule, now }: GapInput, from: number): CallGap[] {
  if (!schedule) return [];
  try {
    const due = shows(schedule, from, now);
    const free = videos
      .filter((v) => due.some((s) => s.coach === v.source) && !(timeOf(v.at, v.date) < from - DAY))
      .map((v) => {
        const at = timeOf(v.at);
        const date = Number.isFinite(at) ? localParts(at, schedule.tz).date : str(v.date);
        const slot = Number.isFinite(at) ? slotFor(str(v.at), str(v.title), { ...schedule, slots: list(schedule.slots).filter((s) => s.coach === v.source), overrides: list(schedule.overrides).filter((o) => o.coach === v.source) }) : null;
        return { source: v.source, title: words(v.title), date, time: slot?.time, named: words(slot?.show), skip: v.status === "skip" && !wasRead(v), edit: editId(v), id: v.id };
      });
    // One video is one show: the ones that fit a slot's time first, then those that only carry its
    // name, unless they fit another show of that name: a second upload does not stand in for the one missed.
    const used = new Set<string>();
    const take = (s: Show, fits: (v: (typeof free)[number]) => boolean) => {
      const v = free.find((x) => !used.has(x.id) && x.source === s.coach && x.date === s.date && fits(x));
      if (!v) return false;
      used.add(v.id);
      // Its edited version is the same show, and is not free for another.
      for (const o of free) if (o.id === v.edit || (o.edit && o.edit === v.id)) used.add(o.id);
      return true;
    };
    const left = due.filter((s) => !take(s, (v) => v.time === s.time && (!v.skip || (!!s.show && v.title.includes(words(s.show)))))).filter((s) => !take(s, (v) => !!s.show && v.title.includes(words(s.show)) && v.named !== words(s.show)));
    return left.map((s) => ({ key: `show:${s.date}:${s.time}:${s.coach}`, kind: "show", source: s.coach, what: `${s.date} ${s.time} ${s.show || "show"}: no video on file` }));
  } catch (err) {
    return [{ key: "broken:meta/streamSchedule", kind: "broken", source: "", what: `The show schedule cannot be read: ${String((err as Error)?.message ?? err).slice(0, 120)}` }];
  }
}

const wasRead = (v: VideoDoc) => !!v.deep && (v.deep.transcript === true || (v.deep.frames ?? 0) > 0);
/** The document of a video's edited version. */
function editId(v: VideoDoc): string | null {
  const id = /(?:[?&]v=|\/live\/|youtu\.be\/)([\w-]+)/.exec(str(v.editUrl))?.[1];
  return id ? `yt_${id}` : null;
}

function unreadGaps({ videos, schedule, now }: GapInput, from: number): CallGap[] {
  const coaches = new Set([...list(schedule?.slots), ...list(schedule?.overrides)].map((s) => s.coach));
  const read = new Set(videos.filter(wasRead).map((v) => v.id));
  // The live version and its edit are one show: either one read will do.
  const live = new Set(videos.filter(wasRead).map(editId));
  return each(videos, (v) => `videos/${v.id}`, (v) => str(v.source), (v) => {
    const at = timeOf(v.at, v.date);
    if (!v.source || !coaches.has(v.source) || at < from || wasRead(v)) return [];
    if (v.status === "skip" || v.watchTier === "skip" || now - at < GRACE_MS) return [];
    if (read.has(editId(v) ?? "") || live.has(v.id)) return [];
    return [{ key: `unread:${v.id}`, kind: "unread", source: v.source, what: `${str(v.title) || v.id}: ${v.tldr || v.tzSummary ? "a summary only, not read" : "not read"}` }];
  });
}

/* ------------------------------------ trades ---------------------------------- */

/** On the coach's own numbers: what the owner set for himself does not mend the reading. */
function tradeGaps({ trades }: GapInput, from: number): CallGap[] {
  return each(trades, (t) => `trades/${t.id}`, (t) => str(t.source), (t) => {
    if (t.status !== "open" && t.status !== "planned") return [];
    // Copied from a wallet's own fills: there is no more to know.
    if (str(t.source).startsWith("pf-") || timeOf(t.date, t.openedAt) < from) return [];
    const missing = [t.side !== "long" && t.side !== "short" && "side", !isNum(t.entry) && "entry", !isNum(initialStop(t)) && "stop"].filter(Boolean);
    return missing.length ? [{ key: `trade:${t.id}`, kind: "trade", source: str(t.source), what: [t.instrument, t.side, `${t.status}: no ${missing.join(", no ")}`].filter(Boolean).join(" ") }] : [];
  });
}

/** A bare copy of a trade that is also there in full: it would stay open for good. */
function doubleGaps({ trades }: GapInput): CallGap[] {
  return trades.flatMap((t) => {
    const at = timeOf(t.openedAt);
    if (t.status !== "open" || isNum(t.entry) || !Number.isFinite(at)) return [];
    const full = trades.find((o) => o.id !== t.id && o.source === t.source && o.instrument === t.instrument && o.side === t.side && isNum(o.entry) && Math.abs(timeOf(o.openedAt) - at) <= DOUBLE_MS);
    return full ? [{ key: `double:${t.id}`, kind: "double" as const, source: str(t.source), what: `${t.id} is open with no entry; ${full.id} looks like the same trade in full` }] : [];
  });
}

export function callGaps(input: GapInput): CallGap[] {
  const from = Date.parse(new Date(input.now).toISOString().slice(0, 10)) - (input.days ?? 7) * DAY;
  return [...showGaps(input, from), ...unreadGaps(input, from), ...planGaps(input, from), ...tradeGaps(input, from), ...doubleGaps(input)].filter((g) => !Object.hasOwn(input.settled, g.key));
}
