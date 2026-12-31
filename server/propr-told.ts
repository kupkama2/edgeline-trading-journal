/**
 * The Propr account on Telegram: the messages about its trades, each with its chart and details, and what the
 * chat's commands show. It only reads the sender's record (server/propr-live.ts); nothing here sends an order.
 */
import { createHash } from "node:crypto";
import { BAR_MS, type Interval } from "./binance";
import { curvePng, tradeChartPng, type PngBox, type PngLine } from "./chart-png";
import { LINE, chartRow, type AlertChart } from "./alert-chart";
import { hlMarket } from "./hl-trade";
import { readHlCandles } from "./hyperliquid";
import { callSheetStore } from "./storage";
import { sendTelegram, telegramForm, type Buttons } from "./telegram";
import { endedOf, isOld, nameOf, pnlOf, stopOf, targetOf, tradeText, type Names } from "@shared/propr-told";
import { fmtMoney } from "@shared/metrics";
import type { LiveTrade, ProprLive } from "@shared/propr-live";

/** A trade's name in a button: Telegram takes 64 bytes, and an id can be longer. */
export const tradeKey = (t: LiveTrade): string => createHash("sha256").update(`${t.id}:${t.at}`).digest("hex").slice(0, 12);

export async function coachNames(): Promise<Names> {
  try {
    const row = await callSheetStore.get("meta", "sources");
    return { you: { name: "you" }, ...((row ? JSON.parse(row.body) : null)?.sources ?? {}) };
  } catch {
    return { you: { name: "you" } };
  }
}

const TFS: Interval[] = ["15m", "1h", "4h", "1d"];
/** Bars on the picture. */
const BARS = 140;
/** What the picture of one trade shows: from before it began to now, or to a little after it ended. */
export function windowOf(t: LiveTrade, now: number): { tf: Interval; from: number; to: number } {
  const began = t.filledAt ?? t.at;
  const end = t.state === "done" && t.closedAt ? t.closedAt : now;
  const tf = TFS.find((x) => end - began < BAR_MS[x] * 100) ?? "1d";
  const to = Math.min(now, end + BAR_MS[tf] * 15);
  return { tf, from: to - BAR_MS[tf] * BARS, to };
}
export function linesOf(t: LiveTrade): { lines: PngLine[]; boxes: PngBox[] } {
  const k = t.ticket;
  const entry = t.fill ?? k.entry;
  const target = targetOf(t);
  const stop = stopOf(t);
  const lines: PngLine[] = [{ price: entry, color: "#e5e7eb", label: t.state === "resting" ? "ORDER" : "ENTRY" }];
  // The parts of a zone still out: none once what rests of it is nothing, filled or taken back.
  if (t.state === "resting" || (t.state === "open" && t.rest)) for (const r of (k.rungs ?? []).slice(t.state === "open" ? t.added ?? 0 : 0)) lines.push({ price: r.entry, color: "#9ca3af", label: "ORDER", dashed: true });
  lines.push({ price: stop, color: "#2962ff", label: "STOP" });
  if (t.soft && t.mine?.stop == null && t.soft.price !== t.stop && t.state !== "done") lines.push({ price: t.soft.price, color: "#2962ff", label: `${t.soft.tf} CLOSE`, dashed: true });
  if (target != null) lines.push({ price: target, color: "#f5c542", label: "TARGET" });
  return { lines, boxes: [{ from: t.filledAt ?? t.at, to: t.state === "done" ? t.closedAt ?? null : null, entry, stop, target: target ?? null, waiting: t.state === "resting" }] };
}
/** The line over its chart. */
export const titleOf = (d: ProprLive | null, t: LiveTrade, tf: string, old = false): string => {
  // A result that is no longer read is not put on a chart of prices that are.
  const pnl = old && t.state !== "done" ? null : d ? pnlOf(d, t) : t.state === "done" ? t.pnl ?? null : null;
  return `${nameOf(t)} ${t.ticket.side} · ${tf}${pnl == null ? "" : ` · ${fmtMoney(pnl)}`}`;
};
/** Read behind what trades wait for. Null when there are no candles: a picture of no prices says nothing. */
export async function tradePng(d: ProprLive | null, t: LiveTrade, now = Date.now(), old = false): Promise<{ png: Buffer; last: number } | null> {
  const { tf, from, to } = windowOf(t, now);
  const { coin } = await hlMarket(t.ticket.coin);
  const { candles } = await readHlCandles(coin, tf, from, to, BARS + 10, "chart");
  if (!candles.length) return null;
  const last = candles[candles.length - 1].c;
  return { png: tradeChartPng({ title: titleOf(d, t, tf, old), candles, ...linesOf(t), entryAt: t.filledAt ?? null, now: t.state === "done" ? null : last }), last };
}

/** A coach's trade on its chart, for a message that is news of it. */
export const tradeOn = (t: LiveTrade): AlertChart => ({ coin: t.ticket.coin, draw: () => ({ ...linesOf(t), since: t.filledAt ?? t.at, entryAt: t.filledAt }) });
/** Its market with where it got in or was to, for a warning: what may be wrong with its stop or target is not drawn as if it stood. `on`: it filled, though the record does not say so yet. */
export const marketChart = (t: LiveTrade, on = !!t.filledAt): AlertChart => ({ coin: t.ticket.coin, draw: () => ({ lines: [{ price: t.fill ?? t.ticket.entry, color: on ? LINE.entry : LINE.waiting, label: on ? "ENTRY" : "ORDER", dashed: !on }], since: t.filledAt ?? t.at, entryAt: t.filledAt }) });

export const MENU: Buttons = [
  [
    { text: "Positions", callback_data: "pp" },
    { text: "Orders", callback_data: "po" },
    { text: "Performance", callback_data: "pf" },
  ],
];

const failed = (err: unknown) => console.error("[propr-told]", String((err as Error)?.message ?? err).slice(0, 200));

/** One trade: its chart with the details under it, or the details alone when there is no chart to be had. */
export async function sendTrade(d: ProprLive, t: LiveTrade, readAt: number, now = Date.now()): Promise<void> {
  const [names, pic] = await Promise.all([coachNames(), tradePng(d, t, now, isOld(readAt, now)).catch((err) => (failed(err), null))]);
  const text = tradeText(d, t, names, now, t.state === "done" ? undefined : pic?.last, undefined, readAt);
  if (pic) {
    try {
      await telegramForm("sendPhoto", { caption: text, parse_mode: "HTML", reply_markup: { inline_keyboard: withLink(t) } }, { photo: pic.png });
      return;
    } catch (err) {
      failed(err);
    }
  }
  await sendTelegram(text, { html: true, buttons: withLink(t) });
}

/** The result so far as a line, a point a closed trade. Null while there are too few for one. */
export function resultPng(d: ProprLive): Buffer | null {
  const ended = endedOf(d).reverse();
  if (ended.length < 2) return null;
  let sum = 0;
  const points = [0, ...ended.map((t) => (sum += t.pnl ?? 0))];
  return curvePng({ title: `PROPR · ${ended.length} closed · ${fmtMoney(sum)}`, points });
}

/**
 * News of the account, at once and in words, as it has always been. When it is of a trade, the chart and details are
 * then put into the same message, which does not sound a second time; should that fail, the words stand. About a
 * market only, its chart goes under the same words.
 */
export function tellPropr(text: string, about?: LiveTrade | AlertChart): void {
  const news = `Propr: ${text}`;
  if (about && "ticket" in about) {
    const sent = (id: number) => void addChart(id, text, about).catch(failed);
    void sendTelegram(news, { buttons: withLink(about), sent }).catch(() => false);
  } else void sendTelegram(news, { buttons: MENU, chart: about }).catch(() => false);
}
const withLink = (t: LiveTrade): Buttons => [...chartRow({ coin: t.ticket.coin }), ...MENU];
async function addChart(id: number, news: string, t: LiveTrade): Promise<void> {
  const now = Date.now();
  const [names, pic] = await Promise.all([coachNames(), tradePng(null, t, now)]);
  if (!pic) return;
  const media = { type: "photo", media: "attach://photo", caption: tradeText(null, t, names, now, pic.last, news), parse_mode: "HTML" };
  await telegramForm("editMessageMedia", { message_id: id, media, reply_markup: { inline_keyboard: withLink(t) } }, { photo: pic.png });
}
