/**
 * What the Telegram chat says of the Propr account: its positions, orders and results, and one trade's details.
 * Pure, so the wording is tested. The texts are Telegram's HTML: whatever comes from outside goes through `esc`.
 */
import { MINUS, fmtFees, fmtMoney } from "./metrics";
import { PROPR_RULES, challengeEnds, livePart, stopRisk, type LivePosition, type LiveTrade, type ProprLive } from "./propr-live";

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const px = (x: number): string => String(Number(x.toPrecision(6)));
/** "+0.4R"; what rounds to nothing has no sign. */
const r1 = (x: number): string => {
  const n = Math.abs(x).toFixed(1);
  return `${n === "0.0" ? "" : x < 0 ? MINUS : "+"}${n}R`;
};
const arrow = (side: string): string => (side === "short" ? "▼" : "▲");
/** "GOLD" of "xyz:GOLD". */
export const shortOf = (coin: string): string => coin.split(":").pop()!;
export const nameOf = (t: LiveTrade): string => shortOf(t.instrument || t.ticket.coin);

/** Coaches' names by their id. */
export type Names = Record<string, { name?: string } | undefined>;
const coach = (names: Names, id: string): string => esc(names[id]?.name ?? id);

/** "3h 20m", "2d 4h". */
export function lasted(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h}h${min % 60 ? ` ${min % 60}m` : ""}` : `${Math.floor(h / 24)}d${h % 24 ? ` ${h % 24}h` : ""}`;
}
const when = (ms: number): string => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Prague", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(ms);

/** The target in force: his own, else the one it was sent with, unless that was taken off. */
export const targetOf = (t: LiveTrade): number | null => t.mine?.target ?? (t.noTarget ? null : t.ticket.target);
/** The stop in force. His own on an order still waiting is on the record until the fill. */
export const stopOf = (t: LiveTrade): number => (t.state === "resting" ? t.mine?.stop ?? t.stop : t.stop);

/** The account's position a trade is, as the page tells them apart. */
export const positionOf = (d: ProprLive, t: LiveTrade): LivePosition | null => (t.state !== "open" ? null : livePart(t, d.positions?.find((p) => p.id === t.positionId) ?? d.positions?.find((p) => p.coin === t.ticket.coin && p.side === t.ticket.side)));
/** Dollars: as it stands for one that is on, the result for one that ended, null where there is none. */
export const pnlOf = (d: ProprLive, t: LiveTrade): number | null => (t.state === "open" ? positionOf(d, t)?.pnl ?? null : t.filledAt ? t.pnl ?? 0 : null);
const inR = (t: LiveTrade, pnl: number): string => (t.ticket.risk > 0 ? ` · ${r1(pnl / t.ticket.risk)}` : "");
const money = (t: LiveTrade, pnl: number | null): string => (pnl == null ? "no price yet" : `${fmtMoney(pnl)}${inR(t, pnl)}`);

export const openOf = (d: ProprLive): LiveTrade[] => d.trades.filter((t) => t.state === "open");
export const restingOf = (d: ProprLive): LiveTrade[] => d.trades.filter((t) => t.state === "resting");
/** The trades that were on and ended, the last to end first. */
export const endedOf = (d: ProprLive): LiveTrade[] => d.trades.filter((t) => t.state === "done" && t.filledAt && t.closedAt).sort((a, b) => b.closedAt! - a.closedAt!);

/** A record that is not being renewed is said to be old, never passed off as now. */
const OLD_MS = 2 * 60_000;
export const isOld = (readAt: number, now: number): boolean => !readAt || now - readAt > OLD_MS;
export const ageOf = (readAt: number, now: number): string[] => (!readAt ? ["⚠️ Propr not read since the server started"] : isOld(readAt, now) ? [`⚠️ Last read ${lasted(now - readAt)} ago`] : []);
const head = (d: ProprLive): string[] => [
  `<b>Propr ${d.total == null ? "" : fmtFees(d.size + d.total)}</b>`,
  ...(d.day == null || d.total == null ? [] : [`Today ${fmtMoney(d.day)} · in all ${fmtMoney(d.total)}`]),
  ...(d.on ? [] : [`⚠️ Switched off${d.halted ? `: ${esc(d.halted)}` : ""}`]),
];
const joined = (parts: string[][]): string => parts.filter((x) => x.length).map((x) => x.join("\n")).join("\n\n");

/** What is on the account and no trade here follows. */
export function byHand(d: ProprLive): LivePosition[] {
  const mine = new Set(openOf(d).map((t) => positionOf(d, t)?.id));
  return (d.positions ?? []).filter((p) => !mine.has(p.id));
}
export const handLine = (p: LivePosition): string => `${arrow(p.side)} <b>${esc(shortOf(p.coin))}</b> ${fmtMoney(p.pnl)} · by hand`;
/** Everything that is on. */
export function positionsText(d: ProprLive, names: Names, readAt: number, now: number): string {
  const open = openOf(d);
  const others = byHand(d);
  const lines = [
    ...open.map((t) => `${arrow(t.ticket.side)} <b>${esc(nameOf(t))}</b> ${money(t, pnlOf(d, t))} · ${coach(names, t.source)}`),
    ...others.map(handLine),
  ];
  const known = d.positions ?? [];
  const risk = open.reduce((s, t) => s + stopRisk(t, positionOf(d, t)?.qty), 0);
  const waiting = restingOf(d).length;
  return joined([
    [...head(d), ...ageOf(readAt, now)],
    lines.length ? lines : ["Nothing open."],
    [
      ...(lines.length ? [`Open ${fmtMoney(known.reduce((s, p) => s + p.pnl, 0))} · at risk ${fmtFees(risk)}${others.length ? ", by hand not counted" : ""}`] : []),
      ...(waiting ? [`${waiting} order${waiting === 1 ? "" : "s"} waiting`] : []),
    ],
  ]);
}

const awayOf = (entry: number, mid: number | undefined): string => {
  if (!mid || !(mid > 0)) return "";
  const pct = (Math.abs(entry - mid) / mid) * 100;
  return ` · ${pct.toFixed(pct < 1 ? 2 : 1)}% away`;
};
/** The most calls named that have no order out yet. */
const CALLS_SHOWN = 12;
/** The orders on the book, the nearest to its price first. */
export const nearestFirst = (d: ProprLive, mids: Record<string, number>): LiveTrade[] => {
  const gap = (t: LiveTrade) => (mids[t.ticket.coin] > 0 ? Math.abs(t.ticket.entry - mids[t.ticket.coin]) / mids[t.ticket.coin] : Infinity);
  return restingOf(d).sort((a, b) => (gap(a) === gap(b) ? 0 : gap(a) - gap(b)));
};
/** Those orders, and the calls whose order is not out yet. */
export function ordersText(d: ProprLive, names: Names, mids: Record<string, number>, readAt: number, now: number): string {
  const orders = nearestFirst(d, mids);
  const calls = d.on ? d.waiting ?? [] : [];
  return joined([
    ["<b>Propr orders</b>", ...ageOf(readAt, now)],
    orders.length ? orders.map((t) => `${arrow(t.ticket.side)} <b>${esc(nameOf(t))}</b> ${px(t.ticket.entry)}${t.ticket.rungs?.length ? ` ×${t.ticket.rungs.length + 1}` : ""}${awayOf(t.ticket.entry, mids[t.ticket.coin])} · ${coach(names, t.source)}`) : ["None of Edgeline's orders are out."],
    calls.length
      ? [
          "<b>Not sent yet</b>",
          ...calls.slice(0, CALLS_SHOWN).map((w) => `${arrow(w.side)} ${esc(shortOf(w.instrument))} ${px(w.entry)} · ${w.cond ? esc(w.cond) : w.off != null ? `${(w.off * 100).toFixed(1)}% away` : "market closed"}`),
          ...(calls.length > CALLS_SHOWN ? [`and ${calls.length - CALLS_SHOWN} more`] : []),
        ]
      : [],
  ]);
}

/**
 * One trade in full, `mid` the market's price where it was read. `told` is the news it goes under: the line that says
 * the same is left out. `readAt` is when the record was: an old one is said to be, and its price is not used.
 */
export function tradeText(d: Pick<ProprLive, "positions" | "scale"> | null, t: LiveTrade, names: Names, now: number, mid?: number, told?: string, readAt = now): string {
  const k = t.ticket;
  const doc = { positions: d?.positions } as ProprLive;
  const pos = positionOf(doc, t);
  // An old result is not put beside a price of now.
  const pnl = t.state !== "done" && isOld(readAt, now) ? null : pnlOf(doc, t);
  const target = targetOf(t);
  const done = t.state === "done";
  const levels = `Stop ${px(stopOf(t))}${target == null ? "" : ` · target ${px(target)}`}`;
  const lines = [told ? `<b>${esc(told)}</b>` : `<b>${arrow(k.side)} ${esc(nameOf(t))} ${k.side}</b> · ${coach(names, t.source)}`];
  if (told) lines.push(`${coach(names, t.source)}${done && pnl != null && t.ticket.risk > 0 ? ` · ${r1(pnl / t.ticket.risk)}` : ""}`);
  else if (pnl != null) lines.push(`<b>${money(t, pnl)}</b>`);
  if (t.state === "resting") {
    lines.push(`Waiting at ${[k.entry, ...(k.rungs ?? []).map((r) => r.entry)].map(px).join(", ")}${awayOf(k.entry, mid)}`, levels, `Risk ${fmtFees(k.risk)}`);
  } else {
    const price = isOld(readAt, now) ? mid : pos?.mark || mid;
    lines.push(`${t.filledAt ? "Fill" : "Entry"} ${px(t.fill ?? k.entry)}${!done && price ? ` · now ${px(price)}` : ""}`, levels);
    if (!done) lines.push(`At risk ${fmtFees(stopRisk(t, pos?.qty))}${t.rungs?.length ? ` · ${(t.added ?? 0) + 1} of ${t.rungs.length + 1} parts in` : ""}`);
    if (!done && t.soft && t.mine?.stop == null) lines.push(`Out on a ${esc(t.soft.tf)} close ${k.side === "long" ? "below" : "above"} ${px(t.soft.price)}`);
  }
  if (done && t.filledAt && t.closedAt) lines.push(`${when(t.filledAt)}, on for ${lasted(t.closedAt - t.filledAt)}`);
  else if (!done && t.filledAt) lines.push(`On for ${lasted(now - t.filledAt)}`);
  if (done && !told && t.how) lines.push(esc(endSays(t)));
  if (t.quit && !done) lines.push(t.state === "resting" ? "Cancelling" : "Closing");
  if (!done) lines.push(...ageOf(readAt, now));
  return lines.join("\n");
}
/** How it ended. Propr does not say which of the two orders did it: the result does. */
const endSays = (t: LiveTrade): string => (t.how === "stop or target" ? ((t.pnl ?? 0) < 0 ? "Stopped" : "Target hit") : (t.how ?? "").replace(/^./, (c) => c.toUpperCase()));

/** The last trades to end, a line each. */
export const HISTORY = 10;
export function historyText(d: ProprLive, names: Names): string {
  const list = endedOf(d).slice(0, HISTORY);
  return joined([["<b>Propr, last closed</b>"], list.length ? list.map((t) => `${arrow(t.ticket.side)} <b>${esc(nameOf(t))}</b> ${money(t, t.pnl ?? 0)} · ${coach(names, t.source)}`) : ["Nothing closed yet."]]);
}

export interface Tally {
  n: number;
  pnl: number;
  r: number;
}
const tally = (list: LiveTrade[]): Tally => list.reduce((s, t) => ({ n: s.n + 1, pnl: s.pnl + (t.pnl ?? 0), r: s.r + (t.ticket.risk > 0 ? (t.pnl ?? 0) / t.ticket.risk : 0) }), { n: 0, pnl: 0, r: 0 });

/** The result in all: against the challenge's ends, over the closed trades, and by coach. */
export function performanceText(d: ProprLive, names: Names, readAt: number, now: number): string {
  const ended = endedOf(d);
  const won = ended.filter((t) => (t.pnl ?? 0) > 0);
  const lost = ended.filter((t) => (t.pnl ?? 0) < 0);
  const all = tally(ended);
  const week = tally(ended.filter((t) => now - t.closedAt! < 7 * 86_400_000));
  const line = (what: string, x: Tally) => `${what} ${fmtMoney(x.pnl)} · ${r1(x.r)} · ${x.n} trade${x.n === 1 ? "" : "s"}`;
  const by = Array.from(new Set(ended.map((t) => t.source)))
    .map((id) => ({ id, x: tally(ended.filter((t) => t.source === id)) }))
    .sort((a, b) => b.x.pnl - a.x.pnl);
  const mean = (list: LiveTrade[]) => tally(list).r / list.length;
  const { day, total, size } = d;
  const ends = challengeEnds(size, total ?? 0, day ?? null);
  return joined([
    [...head(d), ...ageOf(readAt, now)],
    day == null || total == null || !(size > 0)
      ? []
      : [
          `Target ${fmtMoney(total)} of ${fmtFees(size * PROPR_RULES.target)}`,
          // The day's room is never more than the room in all: where the limit in all comes first, that is the one.
          `Room today ${fmtFees((ends.daily ?? ends.fail).room)} · in all ${fmtFees(ends.fail.room)}`,
        ],
    ended.length
      ? [
          line("Closed", all),
          ...(week.n < all.n ? [line("7 days", week)] : []),
          `Won ${Math.round((won.length / ended.length) * 100)}%${won.length ? ` · average win ${r1(mean(won))}` : ""}${lost.length ? ` · loss ${r1(mean(lost))}` : ""}`,
        ]
      : ["Nothing closed yet."],
    by.length ? ["<b>By coach</b>", ...by.slice(0, 12).map(({ id, x }) => line(coach(names, id), x))] : [],
  ]);
}

/** A market by its coin: "btc" of "BTC", "xyz:BTC", "BTCUSDT" and "BTC-USD". */
export const bare = (s: string): string => {
  const x = s.split(":").pop()!.toLowerCase().replace(/\.p$/, "");
  return x.replace(/[-/_]?(usdt|usdc|usd|perp)$/, "") || x;
};
/** The trades a word names: those running on that market, else the last one there that ended. */
export function tradesNamed(d: ProprLive, word: string): LiveTrade[] {
  const w = bare(word);
  const is = (t: LiveTrade) => [t.instrument, t.ticket.coin].some((x) => bare(x) === w);
  const on = d.trades.filter((t) => t.state !== "done" && is(t));
  return on.length ? on.slice(0, 3) : endedOf(d).filter(is).slice(0, 1);
}

/** Telegram's own end is 4,096. A long text is cut between two lines, where no tag of ours is open. */
export function cut(text: string, most = 3900): string {
  if (text.length <= most) return text;
  return `${text.slice(0, Math.max(0, text.lastIndexOf("\n", most)))}\n…`;
}
