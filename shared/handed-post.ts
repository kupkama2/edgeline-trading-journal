/**
 * A coach's post the owner hands in himself, as a screenshot or as text: what was read from it, put as a trade of
 * that coach, and what it is beside the trades already kept. He looks at it and presses once; nothing is saved before.
 */
import { localParts } from "./call-sheet-intake";
import { readCondition, withOwn } from "./call-sheet-trades";
import { CALL_FX, type CoachSource, type CoachTrade } from "./call-sheet-view";
import { HL_TRADFI } from "./call-sheet";

export type HandedStatus = "open" | "planned";
/** One trade as it was read. A price the post does not give is null, never worked out. */
export interface HandedTrade {
  source: string | null;
  instrument: string;
  side: "long" | "short";
  status: HandedStatus;
  entry: number | null;
  /** Both ends of an entry he gave as a range; `entry` is its middle, as the other readers keep it. */
  zone: [number, number] | null;
  stop: number | null;
  target: number | null;
  /** What a waiting trade waits for besides its price. */
  condition: string | null;
  /** When he posted it; `timed` is false where the post showed no time and it is taken as just now. */
  postedAt: string;
  timed: boolean;
  /** His own words for it. */
  words: string;
}
/** What it is beside what is kept: saved already, or perhaps the entry into a plan of his that still waits. */
export interface HandedBeside {
  same: string | null;
  /** What else of his is on or waiting on this market, or was made from this post and is over: this would be one more. */
  others: { id: string; status: HandedStatus | "over"; side: "long" | "short"; entry: number | null }[];
  plan: { id: string; entry: number | null; stop: number | null; target: number | null } | null;
}
export interface HandedDraft extends HandedTrade, HandedBeside {
  /** The price now, where there is one. */
  mid: number | null;
}

/** Names of their own that end like a pair. */
const NOT_PAIRS = /^(CRV|PY|F|T|B|RL|G|L|D)USD$/;
/** "BTCUSDT.P", "$btc", "BTC/USDT": the coin alone. A currency pair keeps both. */
export function tickerOf(said: string): string {
  const s = said.toUpperCase().trim().replace(/^\$/, "").replace(/^[A-Z]+:/, "").replace(/\.P$/, "").replace(/[^A-Z0-9]/g, "").replace(/(?<=.)PERP$/, "");
  if (CALL_FX.has(s)) return s;
  return (/USD[TC]$/.test(s) ? s.replace(/USD[TC]$/, "") : NOT_PAIRS.test(s) ? s : s.replace(/USD$/, "")).slice(0, 12) || s;
}
const ALIAS: Record<string, string> = { XBT: "BTC", GOLD: "XAU", SILVER: "XAG", EUR: "EURUSD", GBP: "GBPUSD", NAS100: "US100", NDX: "US100", USTEC: "US100", SPX500: "SPX", SP500: "SPX", US500: "SPX" };
/** One name for a market that goes by several (US500 and SPX; 1000PEPE and KPEPE). */
export const marketOf = (said: string, k = ALIAS[said] ?? said): string => HL_TRADFI[k] ?? k.replace(/^(1000|K)(?=(PEPE|SHIB|BONK|FLOKI|LUNC|NEIRO|DOGS)$)/, "");

/** Who may have posted it: the coaches, not the owner's own trades nor a wallet. */
export const handedCoaches = (sources: Record<string, CoachSource>): [string, CoachSource][] => Object.entries(sources).filter(([, s]) => s.group !== "Own trades" && s.group !== "Wallets");

/** The moment (ms) a local date and minute stand for in a time zone. */
function atLocal(date: string, min: number, tz: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + min * 60_000;
  const off = (ms: number) => {
    const p = localParts(ms, tz);
    return Date.parse(`${p.date}T00:00:00Z`) + p.min * 60_000 - Math.floor(ms / 60_000) * 60_000;
  };
  const once = wall - off(wall);
  return wall - off(once);
}
/** Minutes of the day of "14:39" or "2:39 PM"; NaN for anything else. */
function minuteOf(clock: string): number {
  const m = /^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i.exec(clock.trim());
  if (!m || Number(m[2]) > 59) return NaN;
  const h = Number(m[1]);
  if (!m[3]) return h < 24 ? h * 60 + Number(m[2]) : NaN;
  return h >= 1 && h <= 12 ? ((h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(m[2]) : NaN;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** The date a post shows, in whatever words, against today's; null where it can't be told ("3d", "05/06/2026"). */
export function dayOf(shown: string, today: string): string | null {
  const s = shown.trim().toLowerCase().replace(/,/g, " ").replace(/\s+(at)?\s*/g, " ").trim();
  const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  if (s === "today") return today;
  if (s === "yesterday") return back(1);
  const made = (y: number, m: number, d: number) => {
    const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return new Date(Date.parse(`${iso}T00:00:00Z`) || 0).toISOString().startsWith(iso) ? iso : null;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return made(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  // A dot is the day first; with a slash it is told only where one of the two can't be a month.
  if (m) return s.includes(".") || +m[1] > 12 ? made(+m[3], +m[2], +m[1]) : +m[2] > 12 || m[1] === m[2] ? made(+m[3], +m[1], +m[2]) : null;
  const w = /^(?:(\d{1,2})\.? ([a-z]{3,9})|([a-z]{3,9}) (\d{1,2}))(?: (\d{4}))?$/.exec(s);
  const month = w ? MONTHS.indexOf((w[2] ?? w[3]).slice(0, 3)) + 1 : 0;
  if (!w || !month) return null;
  const d = +(w[1] ?? w[4]);
  if (w[5]) return made(+w[5], month, d);
  // No year: the last time that day was.
  const year = +today.slice(0, 4);
  const now = made(year, month, d);
  return now && now <= today ? now : made(year - 1, month, d);
}
/**
 * When a post was made, from what its screenshot shows: the clock, and the day where it names one. The clock is the
 * owner's own, as his Discord shows it. Without a day it is the last time that clock was reached; a day alone is its
 * beginning, so everything price did since counts. Neither: `sentAt`, where the message says when it was first sent,
 * else just now. "Today" on a message sent on is the day it was first sent. Null for a day still to come or a time that
 * can't be told: an old post must not pass for a new one.
 */
export function shownAt(clock: string | null, day: string | null, asked: number, sentAt: number | null = null, tz = "Europe/Prague"): { at: number; timed: boolean } | null {
  const sent = sentAt != null && sentAt <= asked;
  const now = sent ? sentAt : asked;
  const clocked = !!clock?.trim();
  const min = clocked ? minuteOf(clock!) : 0;
  if (Number.isNaN(min)) return null;
  const today = localParts(now, tz).date;
  const before = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const named = day?.trim() ? dayOf(day, today) : null;
  if (day?.trim() && !named) return null;
  if (!clocked && !named) return { at: now, timed: sent };
  const at = atLocal(named ?? today, min, tz);
  // His clock and the server's may differ by a little.
  if (at <= now + 120_000) return { at: Math.min(at, now), timed: true };
  return named ? null : { at: atLocal(before, min, tz), timed: true };
}

/** Which side of the entry the stop and target are on; null when they fit. */
export function handedWrong(t: Pick<HandedTrade, "side" | "entry" | "stop" | "target">): string | null {
  const dir = t.side === "long" ? 1 : -1;
  if (t.entry == null) return "No entry price.";
  if (t.stop != null && dir * (t.entry - t.stop) <= 0) return `The stop is on the wrong side for a ${t.side}.`;
  if (t.target != null && dir * (t.target - t.entry) <= 0) return `The target is on the wrong side for a ${t.side}.`;
  return null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const near = (a: number | null, b: number | null, by: number) => a != null && b != null && Math.abs(a - b) <= by * b;
const startOf = (t: CoachTrade): number => Date.parse(String(t.openedAt ?? t.postedAt ?? `${t.date}T00:00:00Z`));
const sideOf = (k: CoachTrade): unknown => k.side ?? k.direction;
const WEEK_MS = 7 * 86_400_000;

/**
 * What of his there is on this market. One he is in or waits for at this price is this one, never made a second time: it
 * would be a second order. Everything else that is on or waiting, either way, is shown for the owner to judge, and so are
 * the ones that were over lately: a post's own time can be only a clock, so whether one came from this very post is
 * nothing to work out.
 */
export function besideHanded(t: HandedTrade, kept: CoachTrade[]): HandedBeside {
  const name = (k: string) => marketOf(tickerOf(k));
  const market = name(t.instrument);
  // On or over as the owner himself has it: he may have marked one filled, or still running.
  const all = kept.filter((k) => k.source === t.source && name(String(k.instrument)) === market).map((k) => ({ ...k, status: withOwn(k).status }));
  const his = all.filter((k) => sideOf(k) === t.side);
  const at = Date.parse(t.postedAt);
  const like = (k: CoachTrade): boolean => {
    const e = num(k.entry);
    const z = zoneOf(k);
    const [lo, hi] = t.zone ?? [t.entry, t.entry];
    // A range is met by any price in it, or another range that runs into it.
    return near(t.entry, e, 0.005) || near(t.entry, num(k.planEntry), 0.005) || (lo != null && hi != null && ((z != null && (t.zone ? lo < z[1] && hi > z[0] : lo <= z[1] && hi >= z[0])) || (t.zone != null && e != null && e >= lo && e <= hi)));
  };
  const lately = (k: CoachTrade) => [startOf(k), Date.parse(String(k.closedAt ?? ""))].some((ms) => Math.abs(ms - at) < WEEK_MS);
  const same = his.find((k) => (k.status === "open" || (k.status === "planned" && t.status === "planned")) && like(k));
  if (same) return { same: same.id, others: [], plan: null };
  // The plan he was talking about: one given before he got in, nearest the price he got in at, else his latest. One that
  // looks later is still offered: either time may be only a day, or the time it was handed in.
  const late = (k: CoachTrade) => (startOf(k) > at ? 1 : 0);
  const plan = (t.status === "open" ? his : [])
    .filter((k) => k.status === "planned")
    .sort((a, b) => late(a) - late(b) || (t.entry != null && num(a.entry) != null && num(b.entry) != null ? Math.abs(num(a.entry)! - t.entry) - Math.abs(num(b.entry)! - t.entry) : 0) || startOf(b) - startOf(a))
    .at(0);
  const minute = (v: unknown) => Math.floor(Date.parse(String(v)) / 60_000);
  const samePost = (k: CoachTrade) => [k.postedAt, k.openedAt].some((v) => minute(v) === minute(t.postedAt));
  const others = all.flatMap((k): HandedBeside["others"] => {
    const on = k.status === "open" || k.status === "planned";
    if (k === plan || !(on || samePost(k) || (lately(k) && sideOf(k) === t.side))) return [];
    return [{ id: k.id, status: on ? (k.status as HandedStatus) : "over", side: sideOf(k) === "short" ? "short" : "long", entry: num(k.entry) }];
  });
  return { same: null, others, plan: plan ? planOf(plan) : null };
}
/** What was shown beside it when Save was pressed: a plan that has since run or moved is no longer what was shown. */
export const seenOf = (b: Pick<HandedBeside, "others" | "plan">): string[] => [...b.others.map((o) => `${o.id}|${o.status}|${o.entry}`), ...(b.plan ? [`${b.plan.id}|planned|${b.plan.entry}`] : [])];
const zoneOf = (k: CoachTrade): [number, number] | null => {
  const z = Array.isArray(k.entryZone) && k.entryZone.length === 2 ? (k.entryZone as unknown[]).map(num) : [];
  return z.length === 2 && z[0] != null && z[1] != null ? [Math.min(z[0], z[1]), Math.max(z[0], z[1])] : null;
};
export const planOf = (k: CoachTrade): NonNullable<HandedBeside["plan"]> => ({ id: k.id, entry: num(k.entry), stop: num(k.stop), target: num(k.target) });

/** What the trade is with the prices of his plan where the post gives none. */
export const withPlan = <T extends HandedTrade>(t: T, plan: HandedBeside["plan"]): T => (plan ? { ...t, entry: t.entry ?? plan.entry, stop: t.stop ?? plan.stop, target: t.target ?? plan.target } : t);

export const handedHeadline = (t: Pick<HandedTrade, "side" | "instrument" | "entry" | "zone" | "stop" | "target">): string => `${t.side === "long" ? "Long" : "Short"} ${t.instrument}${t.entry != null ? ` from ${t.zone ? t.zone.join("-") : t.entry}` : ""}${t.stop != null ? `, stop ${t.stop}` : ""}${t.target != null ? `, target ${t.target}` : ""}`;
const SCAN = "Handed in by the owner. The same post read later is this trade, not a second one.";

/**
 * What a waiting trade waits for, as the senders check it. Words they can't check hold the trade back until the owner
 * lets it go: sent without them it would be an order the coach never described.
 */
export function handedCondition(t: Pick<HandedTrade, "status" | "condition" | "side" | "entry">): Record<string, unknown> {
  const words = t.status === "planned" ? (t.condition?.trim() ?? "") : "";
  if (!words) return {};
  const cond = readCondition(words, t.side);
  // Two or three closes are not the coach's own way of counting them, which is how his trigger is read.
  // Far from the entry it is a digit misread more likely than a condition.
  const far = !("error" in cond) && t.entry != null && (cond.price > t.entry * 1.5 || cond.price < t.entry / 1.5);
  if ("error" in cond || far || (cond.closes ?? 1) > 1) return { trigger: words, hold: true };
  return { trigger: words, triggerPrice: cond.price, triggerDir: t.side === "long" ? "above" : "below", ...(cond.tf ? { tf: cond.tf } : {}) };
}

/** What else of his there is, in one line; empty when nothing. */
export const othersSay = (others: HandedBeside["others"]): string => (others.length ? `Already here: ${others.map((o) => `${o.side} ${o.status === "open" ? "on" : o.status === "over" ? "ended" : "waiting"}${o.entry != null ? ` ${o.status === "planned" ? "at" : "from"} ${o.entry}` : ""}`).join(", ")}` : "");

/** The document of a new trade, in the shape the hourly reading writes. */
export function handedDoc(t: HandedTrade): Record<string, unknown> {
  return {
    date: t.postedAt.slice(0, 10), source: t.source, instrument: t.instrument, side: t.side, status: t.status, headline: handedHeadline(t),
    ...(t.entry != null ? { entry: t.entry } : {}), ...(t.zone ? { entryZone: t.zone } : {}),
    ...(t.stop != null ? { stop: t.stop, stopInitial: t.stop } : {}),
    ...(t.target != null ? { target: t.target, targets: [t.target] } : {}),
    ...handedCondition(t),
    postedAt: t.postedAt, ...(t.status === "open" ? { openedAt: t.postedAt } : {}),
    events: [], note: t.words, scanNote: SCAN, handed: true,
  };
}
/**
 * What changes on a waiting plan once he is in it: his entry's time, and the prices as they were shown when Save was
 * pressed (`t` whole: one left empty is taken away). A price that is the plan's own is not a new word of his: one worked
 * out for him stays so (it is sent at half size), and his further targets stay. The trade begins with the stop it has
 * now; where the stop stood before he was in is not a move of it.
 */
export function intoPlan(t: HandedTrade, plan: CoachTrade): Record<string, unknown> {
  const old = planOf(plan);
  const given = (["entry", "stop", "target"] as const).filter((k) => t[k] !== old[k]);
  const zone = zoneOf(plan);
  const events = Array.isArray(plan.events) ? (plan.events as { kind?: unknown }[]).filter((e) => e?.kind !== "stop") : null;
  return {
    status: "open", openedAt: t.postedAt, headline: handedHeadline(t), handed: true, ...(old.entry != null ? { planEntry: old.entry } : {}),
    ...(given.includes("entry") ? { entry: t.entry } : {}),
    stop: t.stop, stopInitial: t.stop,
    ...(given.includes("target") ? { target: t.target, targets: t.target == null ? null : [t.target] } : {}),
    // The plan keeps its own time: the senders tell his entry from it by the later one.
    ...(startOf(plan) > Date.parse(t.postedAt) ? { postedAt: t.postedAt } : typeof plan.postedAt === "string" || typeof plan.openedAt !== "string" ? {} : { postedAt: plan.openedAt }),
    ...(t.zone ? { entryZone: t.zone } : zone && t.entry != null && (t.entry < zone[0] || t.entry > zone[1]) ? { entryZone: null } : {}),
    ...(events ? { events } : {}), ...(plan.stopMovedAt != null ? { stopMovedAt: null } : {}),
    // Held only for a condition he has now entered on.
    ...(plan.handed === true && plan.hold === true ? { hold: null } : {}),
    ...(Array.isArray(plan.inferred) ? { inferred: (plan.inferred as unknown[]).filter((x) => !(given as unknown[]).includes(x)) } : {}),
    note: [plan.note, t.words].filter((x) => typeof x === "string" && x).join(" | "),
    scanNote: [plan.scanNote, SCAN].filter((x) => typeof x === "string" && x && x !== SCAN).concat(SCAN).join(" | "),
  };
}
/** A trade's id: the same post handed in twice is the same one. */
export const handedId = (t: HandedTrade): string => `${t.postedAt.slice(0, 10)}-${String(t.source).replace(/^[a-z]+-/, "")}-${t.instrument.toLowerCase()}-${t.side[0]}${String(t.entry ?? "").replace(".", "_")}`;

/** Where price stands from the entry, in R of the stop. */
export function handedR(t: Pick<HandedTrade, "side" | "entry" | "stop">, mid: number | null): number | null {
  if (mid == null || t.entry == null || t.stop == null || t.entry === t.stop) return null;
  return ((t.side === "long" ? 1 : -1) * (mid - t.entry)) / Math.abs(t.entry - t.stop);
}
