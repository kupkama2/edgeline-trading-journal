/**
 * The chart that goes with a Telegram message about a market: a link that opens it in the Terminal, and a picture
 * with what the message is about and the price now. Neither may hold up or lose the message: the link is made
 * without asking anyone, the picture is added once the words are out.
 */
import { BAR_MS, readCandles, type Interval } from "./binance";
import { keptCandles } from "./call-sheet-prices";
import { fmtPx, tradeChartPng, type PngBox, type PngCandle, type PngLine } from "./chart-png";
import { hlMarket } from "./hl-trade";
import { readHlCandles } from "./hyperliquid";
import { chartPath } from "@shared/chart-link";
import type { AlertFeed } from "@shared/telegram-text";

export interface AlertDrawing {
  lines?: PngLine[];
  boxes?: PngBox[];
  /** Ms: the picture reaches back to before this, as far as four-hour bars go. */
  since?: number | null;
  /** Ms: marked on the picture, where a trade began. */
  entryAt?: number | null;
  tf?: AlertTf;
  /** The price the message gives as now; the last candle's close without one. */
  now?: number | null;
}
export interface AlertChart {
  coin: string;
  /** Whose prices; Hyperliquid's when not said. */
  feed?: AlertFeed;
  /** What to draw, asked only once the message is out: whatever goes wrong in it costs the picture alone. */
  draw?: () => AlertDrawing;
}

export const LINE = { entry: "#e5e7eb", waiting: "#9ca3af", stop: "#2962ff", target: "#f5c542", alert: "#e5e7eb" } as const;
/** The lines of a trade by its prices; one it does not have is left out. */
export const planLines = (p: { entry?: number | null; stop?: number | null; target?: number | null }): PngLine[] =>
  (["entry", "stop", "target"] as const).flatMap((k) => (p[k] != null && p[k]! > 0 ? [{ price: p[k]!, color: LINE[k], label: k.toUpperCase() }] : []));

/**
 * Where Edgeline is reached from outside: its own address, or the one Render gives every web service. Only a public
 * https one: Telegram refuses a whole message for a button it cannot open.
 */
function site(): string | null {
  for (const raw of [process.env.PUBLIC_URL, process.env.RENDER_EXTERNAL_URL]) {
    const url = raw?.trim().replace(/\/+$/, "") ?? "";
    if (/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(url)) return url;
  }
  return null;
}
/** The button under the message, as a row of its own; none where the site has no public address. */
export function chartRow(c: Pick<AlertChart, "coin" | "feed">): { text: string; url: string }[][] {
  const at = site();
  return at ? [[{ text: "Open chart", url: `${at}/#${chartPath(c.coin, c.feed)}` }]] : [];
}

/** The timeframes every one of the sources has. */
type AlertTf = Exclude<Interval, "1m">;
const TFS: AlertTf[] = ["15m", "1h", "4h"];
/** Bars on the picture. */
const BARS = 140;
export const tfSince = (since: number | null | undefined, now: number): AlertTf => TFS.find((tf) => since == null || now - since < BAR_MS[tf] * 100) ?? "4h";

async function candlesOf(c: AlertChart, tf: AlertTf, now: number): Promise<PngCandle[]> {
  const from = now - BAR_MS[tf] * BARS;
  if (c.feed === "sheet") {
    // The delayed futures as they are kept: without their highs and lows there are no candles to draw.
    const doc = (await keptCandles(c.coin, tf === "4h" ? "1h" : tf, now)).doc;
    if (!doc?.o || !doc.h || !doc.l) return [];
    return doc.t.map((t, i) => ({ t: t * 1000, o: doc.o![i], h: doc.h![i], l: doc.l![i], c: doc.c[i] })).filter((k) => k.t >= from);
  }
  if (c.feed === "binance") {
    const { candles } = await readCandles({ symbol: c.coin, market: "futures" }, tf, from, now, BARS + 10);
    // Where Binance refuses this server its archive answers, a day behind: no picture of now.
    return candles.length && now - candles[candles.length - 1].t < BAR_MS[tf] * 3 ? candles : [];
  }
  const coin = await hlMarket(c.coin).then((m) => m.coin, () => c.coin);
  // Read behind what trades wait for.
  return (await readHlCandles(coin, tf, from, now, BARS + 10, "chart")).candles;
}

/** The picture, or null when there are no candles for it. */
export async function alertPng(c: AlertChart, now = Date.now()): Promise<Buffer | null> {
  const d = c.draw?.() ?? {};
  const wanted = d.tf ?? tfSince(d.since, now);
  // The delayed futures come no longer than an hour, but for the day.
  const tf = c.feed === "sheet" && wanted === "4h" ? "1h" : wanted;
  const candles = await candlesOf(c, tf, now);
  if (!candles.length) return null;
  const last = d.now != null && d.now > 0 ? d.now : candles[candles.length - 1].c;
  return tradeChartPng({ title: `${c.coin.replace(/^[^:]+:/, "")} · ${tf} · ${fmtPx(last)}`, candles, lines: d.lines ?? [], boxes: d.boxes, entryAt: d.entryAt, now: last });
}
