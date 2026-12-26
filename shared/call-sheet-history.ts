/**
 * What a coach said before, for reading what he says now: his earlier calls and trades on each market, oldest
 * first, and what price did since. A post is rarely a new thought: "how about that buy zone" is the result of a
 * call made two days ago, and reads as one only next to that call.
 */
import type { CallDoc, CallLevel, CoachTrade } from "./call-sheet-view";

const DAY = 86_400_000;
const price = (n: unknown): string => (typeof n === "number" && Number.isFinite(n) ? String(n) : "");
const short = (s: unknown, n: number): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");

export interface HistoryBar {
  /** Seconds. */
  t: number;
  h: number;
  l: number;
  c: number;
}
/** What price did from a time on: where it was, how low and how high it went (and in which order), where it is. */
export function priceSince(bars: HistoryBar[], sinceSec: number, lastBarStartSec = Infinity): string {
  const after = bars.filter((b) => b.t >= sinceSec && b.t <= lastBarStartSec);
  if (after.length < 2) return "";
  let lo = after[0];
  let hi = after[0];
  for (const b of after) {
    if (b.l < lo.l) lo = b;
    if (b.h > hi.h) hi = b;
  }
  const iso = (b: HistoryBar) => new Date(b.t * 1000).toISOString().slice(5, 16).replace("T", " ");
  const ends = lo.t <= hi.t ? `low ${lo.l} (${iso(lo)}) then high ${hi.h} (${iso(hi)})` : `high ${hi.h} (${iso(hi)}) then low ${lo.l} (${iso(lo)})`;
  return `from ${after[0].c}: ${ends}, now ${after[after.length - 1].c}`;
}

export interface CoachHistory {
  /** The markets it covers, most recently spoken of first. */
  instruments: string[];
  /** For each market, when its oldest line here was posted (seconds). */
  since: Record<string, number>;
  /** One block per market. */
  text: (prices?: Record<string, string>) => string;
}
/** A coach's calls and trades of the last days before a post, by market. Null when there is nothing. */
export function coachHistory(calls: CallDoc[], trades: CoachTrade[], coach: string, beforeIso: string, days = 7, maxMarkets = 8): CoachHistory | null {
  const before = Date.parse(beforeIso);
  if (!Number.isFinite(before)) return null;
  const lines = new Map<string, { at: number; text: string }[]>();
  const add = (inst: string, at: number, text: string) => {
    if (!inst || !text || !(at < before) || before - at > days * DAY) return;
    lines.set(inst, [...(lines.get(inst) ?? []), { at, text }]);
  };
  for (const c of calls) {
    if (c.source !== coach) continue;
    for (const it of c.items ?? []) {
      const at = Date.parse(it.at ?? c.at ?? `${c.date}T12:00:00Z`);
      const levels = (it.levels ?? [])
        .filter((l) => typeof l.price === "number")
        .slice(0, 12)
        .map((l) => `${short(l.label, 30) || "level"} ${price(l.price)}${typeof l.priceHigh === "number" && l.priceHigh !== l.price ? `-${price(l.priceHigh)}` : ""}`)
        .join("; ");
      const plan = Array.isArray(it.plan) ? it.plan.map((p) => short(p, 160)).filter(Boolean).slice(0, 4).join(" | ") : "";
      const said = [it.bias && it.bias !== "none" ? String(it.bias) : "", short(it.lead, 160), levels ? `levels: ${levels}` : "", plan ? `plan: ${plan}` : ""].filter(Boolean).join(". ");
      add(it.instrument, at, `call: ${said}`);
    }
  }
  for (const t of trades) {
    if (t.source !== coach) continue;
    const at = Date.parse(String(t.postedAt ?? t.openedAt ?? `${t.date ?? ""}T12:00:00Z`));
    const nums = [t.entry != null ? `entry ${price(t.entry)}` : "", t.stop != null ? `stop ${price(t.stop)}` : "", t.target != null ? `target ${price(t.target)}` : ""].filter(Boolean).join(", ");
    add(t.instrument, at, `trade: ${t.side ?? ""} ${t.status}${nums ? `, ${nums}` : ""}${typeof t.r === "number" ? `, ${t.r}R` : ""}`);
  }
  if (!lines.size) return null;
  const order = Array.from(lines.entries())
    .map(([inst, l]) => ({ inst, l: l.sort((a, b) => a.at - b.at).slice(-6) }))
    .sort((a, b) => b.l[b.l.length - 1].at - a.l[a.l.length - 1].at)
    .slice(0, maxMarkets);
  const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  return {
    instruments: order.map((o) => o.inst),
    since: Object.fromEntries(order.map((o) => [o.inst, Math.floor(o.l[0].at / 1000)])),
    text: (prices = {}) => order.map((o) => `${o.inst}\n${o.l.map((x) => `  ${stamp(x.at)} ${x.text}`).join("\n")}${prices[o.inst] ? `\n  price since the first of these: ${prices[o.inst]}` : ""}`).join("\n"),
  };
}
/** Which of the markets a post speaks of, by ticker or by a name given for it. */
export function marketsNamed(text: string, instruments: string[], names: Record<string, string[]> = {}): string[] {
  const t = text.toLowerCase();
  const has = (w: string) => w.length >= 2 && new RegExp(`(^|[^a-z0-9])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(t);
  return instruments.filter((i) => has(i.replace(/^[a-z]+:/i, "")) || (names[i] ?? []).some(has));
}

/** A level a coach gave in an earlier call, with when he gave it. */
export interface EarlierLevel {
  level: CallLevel;
  /** The day of the call that gave it. */
  date: string;
  /** When it was given, ms: the post's time, or noon of its day when only the day is known. */
  at: number;
  /** The post's time as written, when it has one. */
  atIso: string | null;
  instrument: string;
  /** That call's one line on the market, and where it was posted. */
  lead: string;
  link: string | null;
}
export interface EarlierOpts {
  /** The levels of the call being read: an earlier level at the same price gives way to them. */
  current?: { price: number; priceHigh?: number | null }[];
  /** Where price is now: the nearest levels are kept when there are too many. Without it, the newest are. */
  last?: number | null;
  days?: number;
  max?: number;
  /** The market's tick, when known: prices within it are the same price. */
  tick?: number;
}
const ends = (l: { price?: unknown; priceHigh?: unknown }): [number, number] | null => {
  const a = l.price;
  if (typeof a !== "number" || !Number.isFinite(a)) return null;
  const b = typeof l.priceHigh === "number" && Number.isFinite(l.priceHigh) ? l.priceHigh : a;
  return [Math.min(a, b), Math.max(a, b)];
};
/**
 * A coach's levels on one market from his calls of the last days before a call, for drawing behind that call's own:
 * "how about that buy zone" is read with the zone on the chart. A level the call itself gives (the same price within
 * a tick or 0.05%) is left to the call; of two earlier ones at the same price the newest stays. Nearest the price first.
 */
export function earlierLevels(calls: CallDoc[], coach: string, instrument: string | string[], beforeIso: string, opts: EarlierOpts = {}): EarlierLevel[] {
  const before = Date.parse(beforeIso);
  if (!Number.isFinite(before)) return [];
  const { days = 7, max = 8, tick = 0, last = null } = opts;
  const names = new Set((Array.isArray(instrument) ? instrument : [instrument]).map((k) => k.toUpperCase()));
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(tick, 5e-4 * Math.max(Math.abs(a), Math.abs(b)));
  const same = (a: [number, number], b: [number, number]) => near(a[0], b[0]) && near(a[1], b[1]);
  const found: { e: EarlierLevel; ends: [number, number] }[] = [];
  for (const c of calls) {
    if (c.source !== coach) continue;
    for (const it of c.items ?? []) {
      if (!it?.instrument || !names.has(String(it.instrument).toUpperCase())) continue;
      const iso = typeof it.at === "string" ? it.at : typeof c.at === "string" ? c.at : null;
      const at = Date.parse(iso ?? `${c.date}T12:00:00Z`);
      if (!(at < before) || before - at > days * DAY) continue;
      for (const level of it.levels ?? []) {
        const e = level ? ends(level) : null;
        if (!e) continue;
        found.push({ ends: e, e: { level, date: c.date, at, atIso: iso, instrument: it.instrument, lead: typeof it.lead === "string" ? it.lead : "", link: typeof c.link === "string" && c.link ? c.link : null } });
      }
    }
  }
  const taken = (opts.current ?? []).map(ends).filter((x): x is [number, number] => !!x);
  const kept: typeof found = [];
  // Newest first, so of two at one price the newer is the one already there.
  for (const f of found.sort((a, b) => b.e.at - a.e.at)) {
    if (taken.some((t) => same(t, f.ends)) || kept.some((k) => same(k.ends, f.ends))) continue;
    kept.push(f);
  }
  if (typeof last === "number" && Number.isFinite(last)) {
    // A zone the price is inside is at no distance.
    const dist = (e: [number, number]) => (last >= e[0] && last <= e[1] ? 0 : Math.min(Math.abs(e[0] - last), Math.abs(e[1] - last)));
    kept.sort((a, b) => dist(a.ends) - dist(b.ends) || b.e.at - a.e.at);
  }
  return kept.slice(0, Math.max(0, max)).map((k) => k.e);
}
