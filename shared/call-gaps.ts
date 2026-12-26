/**
 * What the reading of the coaches left undone: shows nobody read, plans with a price that no trade carries, trades
 * nothing can act on, and trades saved twice. Read after each run, which works the list down. A gap that is right as
 * it is (a cancelled show, an idea with no price) is settled in meta/gapsDone: its key, with the reason.
 *
 * Nothing here writes, and nothing trades on it.
 */
import type { CallDoc, CoachTrade } from "./call-sheet-view";
import { slotFor, localParts, type StreamSchedule } from "./call-sheet-intake";
import { entryRange, initialStop } from "./call-sheet-trades";
import type { VideoDoc } from "./call-sheet-stats";

export interface CallGap {
  /** Stays the same from run to run, so that it can be settled. */
  key: string;
  kind: "show" | "unread" | "plan" | "trade" | "double";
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
const GRACE_MIN = 240;
/** Two prices this near each other are the same one, said a little differently. */
const SAME = 0.002;
/** Two entries into one trade are written within minutes of each other. */
const DOUBLE_MS = 10 * 60_000;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
const near = (a: number, b: number) => Math.abs(a - b) <= SAME * b;
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Prices in a line of a plan: "46,400-46,500", "7,316", "51k". Not ratios, percentages, timeframes or averages ("100 MA"). */
export function pricesIn(line: string): number[] {
  const out: number[] = [];
  for (const m of line.matchAll(/(?<![\w.,:#])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(k\b)?(?![\d,]*[%:\w])(?!\s*(?:[a-z]\d+\s+)?(?:ema|sma|ma)\b)/gi)) {
    const n = Number(m[1].replace(/,/g, "") + (m[2] ?? "")) * (m[3] ? 1000 : 1);
    if (n > 0) out.push(n);
  }
  return out;
}

const SIDE = /\b(?<!\bno )(longs?|shorts?|buys?|sells?)\b/i;
/**
 * The prices a line of a plan would act at: what stands before its first arrow. Empty for a line that says what was
 * done, seen or thought, one that already names its trade, and one that leads to no trade and no target.
 */
export function planPrices(line: string): number[] {
  if (!/^(if|above|below|over|under|long|short|buy|sell|into|dip|reclaim)\b/i.test(line.trim()) || /\btrades\/\d{4}-/.test(line)) return [];
  const [when, ...then] = line.split(/→|->/);
  if (!SIDE.test(line) && !pricesIn(then.join(" ")).length) return [];
  return pricesIn(when);
}

/** Where a trade is entered, or what it waits for. Its stop and target say nothing about the plan it came from. */
const entriesOf = (t: CoachTrade): number[] => {
  const zone = entryRange(t);
  return [t.entry, t.triggerPrice, ...(zone ? [zone.lo, zone.hi] : []), ...(Array.isArray(t.zone) ? t.zone : [])].filter(isNum);
};
const dayOf = (iso: unknown): number => Date.parse(String(iso ?? "").slice(0, 10));

function showGaps({ videos, schedule, now }: GapInput, days: number): CallGap[] {
  if (!schedule) return [];
  const tz = schedule.tz;
  const today = localParts(now, tz);
  const out: CallGap[] = [];
  for (let back = 0; back <= days; back++) {
    // Noon, so that a clock change never lands on the wrong day.
    const { day, date } = localParts(Date.parse(`${today.date}T12:00:00Z`) - back * DAY, tz);
    const moved = (schedule.overrides ?? []).filter((o) => o.date === date);
    const slots = [
      ...moved.map((o) => ({ time: o.time, show: o.show ?? "", coach: o.coach })),
      ...schedule.slots.filter((s) => s.confirmed !== false && s.days.includes(day) && !moved.some((o) => words(o.show ?? "") === words(s.show))),
    ];
    for (const s of slots) {
      const [h, m] = s.time.split(":").map(Number);
      if (back === 0 && today.min < h * 60 + (m || 0) + GRACE_MIN) continue;
      const seen = videos.some((v) => {
        if (v.source !== s.coach) return false;
        const at = Date.parse(v.at ?? "");
        if ((Number.isFinite(at) ? localParts(at, tz).date : v.date) !== date) return false;
        if (s.show && words(v.title ?? "").includes(words(s.show))) return true;
        const fits = Number.isFinite(at) ? slotFor(v.at!, v.title ?? "", schedule) : null;
        return !!fits && fits.time === s.time && fits.coach === s.coach;
      });
      if (!seen) out.push({ key: `show:${date}:${s.time}:${s.coach}`, kind: "show", source: s.coach, what: `${date} ${s.time} ${s.show || "show"}: no video on file` });
    }
  }
  return out;
}

const wasRead = (v: VideoDoc) => !!v.deep && (v.deep.transcript === true || (v.deep.frames ?? 0) > 0);
/** Whether `v` names `o` as its edited version. */
const editIs = (v: VideoDoc, o: VideoDoc) => {
  const id = /(?:[?&]v=|\/live\/|youtu\.be\/)([\w-]+)/.exec(String(v.editUrl ?? ""))?.[1];
  return !!id && o.id === `yt_${id}`;
};

function unreadGaps({ videos, schedule, now }: GapInput, from: number): CallGap[] {
  const coaches = new Set((schedule?.slots ?? []).map((s) => s.coach));
  return videos.flatMap((v) => {
    if (!v.source || !coaches.has(v.source) || !(dayOf(v.at ?? v.date) >= from) || wasRead(v)) return [];
    if (v.status === "skip" || v.watchTier === "skip") return [];
    if (now - Date.parse(v.at ?? "") < GRACE_MIN * 60_000) return [];
    // The live version and its edit are one show: either one read will do.
    const twin = videos.some((o) => o !== v && wasRead(o) && (editIs(v, o) || editIs(o, v)));
    if (twin) return [];
    return [{ key: `unread:${v.id}`, kind: "unread" as const, source: v.source, what: `${v.title ?? v.id}: ${v.tldr || v.tzSummary ? "a summary only, not read" : "not read"}` }];
  });
}

function planGaps({ calls, trades }: GapInput, from: number): CallGap[] {
  const out = new Map<string, CallGap>();
  for (const c of calls) {
    const day = dayOf(c.date);
    if (!(day >= from)) continue;
    for (const it of c.items ?? []) {
      const lines = Array.isArray(it.plan) ? it.plan.filter((x): x is string => typeof x === "string") : [];
      // A plan is often carried from the days before, so an older trade of the same coach still counts.
      const theirs = trades.filter((t) => t.source === c.source && t.instrument === it.instrument && !(dayOf(t.date ?? t.openedAt) < day - 7 * DAY)).flatMap(entriesOf);
      // Futures levels are followed on their own by the pilot, without a trade.
      const levels = /^(ES|NQ)$/.test(it.instrument) ? (it.levels ?? []).map((l) => l.price).filter(isNum) : [];
      for (const line of lines) {
        const at = planPrices(line);
        if (!at.length || at.some((a) => [...theirs, ...levels].some((p) => near(p, a)))) continue;
        const key = `plan:${c.id}:${it.instrument}:${at[0]}`;
        if (!out.has(key)) out.set(key, { key, kind: "plan", source: c.source, what: `${it.instrument}: ${line.slice(0, 240)}` });
      }
    }
  }
  return [...out.values()];
}

function tradeGaps({ trades }: GapInput, from: number): CallGap[] {
  return trades.flatMap((t) => {
    if (t.status !== "open" && t.status !== "planned") return [];
    // Copied from a wallet's own fills: there is no more to know.
    if (/^pf-/.test(t.source) || !(dayOf(t.date ?? t.openedAt) >= from)) return [];
    const missing = [t.side !== "long" && t.side !== "short" && "side", !isNum(t.entry) && "entry", initialStop(t) == null && "stop"].filter(Boolean);
    return missing.length ? [{ key: `trade:${t.id}`, kind: "trade" as const, source: t.source, what: `${t.instrument} ${t.side ?? ""} ${t.status}: no ${missing.join(", no ")}`.replace(/ +/g, " ") }] : [];
  });
}

/** A bare copy of a trade that is also there in full: it would stay open for good. */
function doubleGaps({ trades }: GapInput): CallGap[] {
  return trades.flatMap((t) => {
    if (t.status !== "open" || isNum(t.entry) || !t.openedAt) return [];
    const at = Date.parse(t.openedAt);
    const full = trades.find((o) => o.id !== t.id && o.source === t.source && o.instrument === t.instrument && o.side === t.side && isNum(o.entry) && Math.abs(Date.parse(o.openedAt ?? "") - at) <= DOUBLE_MS);
    return full ? [{ key: `double:${t.id}`, kind: "double" as const, source: t.source, what: `${t.id} is open with no entry; ${full.id} looks like the same trade in full` }] : [];
  });
}

export function callGaps(input: GapInput): CallGap[] {
  const days = input.days ?? 7;
  const from = dayOf(new Date(input.now).toISOString()) - days * DAY;
  return [...showGaps(input, days), ...unreadGaps(input, from), ...planGaps(input, from), ...tradeGaps(input, from), ...doubleGaps(input)].filter((g) => !input.settled[g.key]);
}
