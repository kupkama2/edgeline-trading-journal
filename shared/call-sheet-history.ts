/**
 * What a coach said before, for reading what he says now: his earlier calls and trades on each market, oldest
 * first, and what price did since. A post is rarely a new thought: "how about that buy zone" is the result of a
 * call made two days ago, and reads as one only next to that call.
 */
import type { CallDoc, CoachTrade } from "./call-sheet-view";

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
export function priceSince(bars: HistoryBar[], sinceSec: number): string {
  const after = bars.filter((b) => b.t >= sinceSec);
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
