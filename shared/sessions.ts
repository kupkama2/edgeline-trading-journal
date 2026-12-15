/**
 * Trading sessions on an intraday chart: where each market's day runs, in UTC, with daylight saving handled by
 * the time zones themselves (Intl), so London and New York move on their own dates.
 *
 * The windows, each on its own local weekdays (Monday to Friday):
 * - Asia: Tokyo 09:00–18:00 Asia/Tokyo (00:00–09:00 UTC all year; Japan has no DST).
 * - London: 08:00–16:30 Europe/London.
 * - New York: 09:30–16:00 America/New_York (the regular-hours cash session).
 *
 * A trading day starts at 18:00 New York for futures and stocks (CME Globex, Sunday to Thursday evenings) and at
 * 00:00 UTC for crypto. The New York open (09:30) is marked for futures and stocks only. Holidays are not known.
 */
import { contractFor } from "./symbols";

export type SessionKind = "asia" | "london" | "ny";
export type Market = "exchange" | "crypto";
export type SessionSpan = { kind: SessionKind; from: number; to: number };

type Window = { kind: SessionKind; tz: string; open: number; close: number };
const WINDOWS: readonly Window[] = [
  { kind: "asia", tz: "Asia/Tokyo", open: 9 * 60, close: 18 * 60 },
  { kind: "london", tz: "Europe/London", open: 8 * 60, close: 16 * 60 + 30 },
  { kind: "ny", tz: "America/New_York", open: 9 * 60 + 30, close: 16 * 60 },
];
const NY = "America/New_York";
const DAY = 86_400_000;
const MIN = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" });
    formatters.set(tz, f);
  }
  return f;
}

/** How far the zone's wall clock is ahead of UTC at this instant, in ms. */
export function zoneOffset(ms: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return wall - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time on a calendar date happens in a zone (day may overflow; minutes since midnight). */
export function zonedTime(y: number, m: number, d: number, minutes: number, tz: string): number {
  const wall = Date.UTC(y, m, d) + minutes * MIN;
  let t = wall - zoneOffset(wall, tz);
  // Once more at the guess: right across a clock change the first offset belongs to the other side of it.
  t = wall - zoneOffset(t, tz);
  return t;
}

/** Each calendar date (UTC-numbered) that may touch the range, with its weekday. */
function dates(from: number, to: number): { y: number; m: number; d: number; wd: number }[] {
  const out: { y: number; m: number; d: number; wd: number }[] = [];
  // A local day can start up to 14h before or end 12h after its UTC namesake.
  for (let t = Math.floor(from / DAY) * DAY - DAY; t <= to + DAY; t += DAY) {
    const x = new Date(t);
    out.push({ y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), wd: x.getUTCDay() });
  }
  return out;
}

/** The session windows that overlap [from, to], oldest first. */
export function sessionSpans(from: number, to: number): SessionSpan[] {
  const out: SessionSpan[] = [];
  if (!(to > from)) return out;
  for (const { y, m, d, wd } of dates(from, to)) {
    if (wd === 0 || wd === 6) continue;
    for (const w of WINDOWS) {
      const a = zonedTime(y, m, d, w.open, w.tz);
      const b = zonedTime(y, m, d, w.close, w.tz);
      if (b > from && a < to) out.push({ kind: w.kind, from: a, to: b });
    }
  }
  return out.sort((p, q) => p.from - q.from);
}

/** Where each trading day starts inside [from, to]: 18:00 New York Sunday–Thursday, or every 00:00 UTC for crypto. */
export function dayBreaks(from: number, to: number, market: Market): number[] {
  const out: number[] = [];
  for (const { y, m, d, wd } of dates(from, to)) {
    if (market === "exchange" && (wd === 5 || wd === 6)) continue;
    const t = market === "crypto" ? Date.UTC(y, m, d) : zonedTime(y, m, d, 18 * 60, NY);
    if (t >= from && t <= to) out.push(t);
  }
  return out;
}

/** The New York regular-hours opens (09:30, weekdays) inside [from, to]. */
export function nyOpens(from: number, to: number): number[] {
  const out: number[] = [];
  for (const { y, m, d, wd } of dates(from, to)) {
    if (wd === 0 || wd === 6) continue;
    const t = zonedTime(y, m, d, 9 * 60 + 30, NY);
    if (t >= from && t <= to) out.push(t);
  }
  return out;
}

const EXCHANGE = new Set(["SPX", "SP500", "US500", "US100", "NDX", "US30", "DJI", "DXY", "RTY"]);

/** Futures, indices and the like keep exchange hours; anything else charted here is taken for crypto. */
export function marketOf(symbol: string | null | undefined): Market {
  if (!symbol) return "crypto";
  const s = symbol.trim().toUpperCase().replace(/^TRADE:/, "").replace(/^[A-Z_]+:/, "").replace(/(=F|1!|\d!)$/, "");
  if (EXCHANGE.has(s)) return "exchange";
  return contractFor(s) ? "exchange" : "crypto";
}
