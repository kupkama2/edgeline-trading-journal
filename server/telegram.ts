/**
 * Telegram: the owner is told when a trade opens or ends, and when a price alert of theirs is reached.
 *
 * One bot, one chat, both from the environment (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID); without them nothing is
 * sent and nothing fails. Only the owner's trades are told: the chat is theirs. A message that cannot be
 * delivered within a few tries is logged and dropped, never an error for whoever wrote the trade.
 */
import type { Express, Request, Response } from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { FormData, fetch as undiciFetch } from "undici";
import { priceAlerts, trades } from "@shared/schema";
import { TF_MS, alertHit, alertSide, alertText, closeHit, closedText, openedText, wickHit, type AlertCloseTf, type AlertFeed, type ToldTrade } from "@shared/telegram-text";
import type { CandleDoc } from "@shared/call-sheet";
import { cut } from "@shared/propr-told";
import { alertPng, chartRow, planLines, tfSince, LINE, type AlertChart } from "./alert-chart";
import { parsePricePair } from "@shared/price-pair";
import { parseTerminalRef } from "@shared/terminal";
import { currentStop } from "@shared/stops";
import { accounts, db, onTradeTold } from "./storage";
import { fetchAllMids, readHlCandles } from "./hyperliquid";
import { fetchPerpPrice } from "./binance";
import { keptCandles, refreshSymbol } from "./call-sheet-prices";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
const CHAT = process.env.TELEGRAM_CHAT_ID?.trim() || "";
export const telegramOn = (): boolean => !!TOKEN && !!CHAT;

/** Rows of buttons under a message; a button says `callback_data` back when it is pressed, or opens its `url`. */
export type Buttons = ({ text: string; callback_data: string } | { text: string; url: string })[][];

/** Everything one message may take, tries and pauses together: the stop guard and the rules wait for it. */
const SEND_WITHIN_MS = 8_000;
/** The pauses before the tries after the first. */
const AGAIN_AFTER_MS = [500, 1_500, 3_000];

/**
 * Sends one message. A connection that failed is tried again within the same eight seconds; an answer from
 * Telegram is final, but for a link it will not have and a wait it asks for. A connection lost after Telegram took the message sends it twice, which
 * is better than a stop or a fill never told. `sent` is given the message's number, to add to it later. `chart` is
 * the market it is about: a link under the words, and its picture put into the same message once they are out.
 */
export async function sendTelegram(text: string, more: { html?: boolean; buttons?: Buttons; sent?: (id: number) => void; chart?: AlertChart } = {}): Promise<boolean> {
  if (!telegramOn()) return false;
  const until = Date.now() + SEND_WITHIN_MS;
  const buttons: Buttons = [...(more.chart ? chartRow(more.chart) : []), ...(more.buttons ?? [])];
  const bodyWith = (buttons: Buttons) => JSON.stringify({ chat_id: CHAT, text: more.html ? cut(text) : text.slice(0, 3500), disable_web_page_preview: true, ...(more.html ? { parse_mode: "HTML" } : {}), ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}) });
  let body = bodyWith(buttons);
  for (let tries = 0; ; tries++) {
    try {
      const res = await undiciFetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      });
      const no = res.ok ? "" : await res.text().catch(() => "");
      if (!res.ok) console.error(`[telegram] HTTP ${res.status}: ${no.slice(0, 200)}`);
      // A link Telegram will not have must not cost the words: once more without it.
      const plain = buttons.map((row) => row.filter((b) => !("url" in b))).filter((row) => row.length);
      if (res.status === 400 && body !== bodyWith(plain)) {
        body = bodyWith(plain);
        continue;
      }
      if (res.status === 429) {
        // Too many at once, now that a picture is a request too: when it says how long to wait and there is time for it, it is waited.
        const wait = Number(/"retry_after":\s*(\d+)/.exec(no)?.[1]) * 1000;
        if (wait > 0 && Date.now() + wait < until) {
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
      }
      if (res.ok && (more.sent || more.chart)) {
        // It is sent whatever becomes of this: an answer cut short only means nothing is added to it.
        const id = Number(((await res.json().catch(() => null)) as any)?.result?.message_id);
        if (id > 0) more.sent?.(id);
        if (id > 0 && more.chart) void addPicture(id, text, more.chart, JSON.parse(body).reply_markup).catch((err) => console.error("[telegram] chart:", String(err?.message ?? err).slice(0, 200)));
      }
      return res.ok;
    } catch (err: any) {
      const pause = AGAIN_AFTER_MS[tries];
      if (pause != null && Date.now() + pause < until) {
        await new Promise((r) => setTimeout(r, pause));
        continue;
      }
      // The address holds the token: only the error's own words are logged.
      console.error("[telegram] not sent:", String(err?.name ?? "error"), String(err?.cause?.code ?? ""));
      return false;
    }
  }
}

/** The most Telegram takes under a picture. */
const CAPTION = 1024;
/** The picture into a message already sent, which does not sound again. Without one, or with too many words for it, the words and the link stand. */
async function addPicture(id: number, text: string, chart: AlertChart, reply_markup: unknown): Promise<void> {
  if (text.length > CAPTION) return;
  const photo = await alertPng(chart);
  if (photo) await telegramForm("editMessageMedia", { message_id: id, media: { type: "photo", media: "attach://photo", caption: text }, ...(reply_markup ? { reply_markup } : {}) }, { photo });
}

/** A request that carries pictures: the rest of its fields beside them, objects as JSON. Throws when Telegram says no. */
export async function telegramForm(method: string, fields: Record<string, unknown>, files: Record<string, Buffer>): Promise<void> {
  const form = new FormData();
  form.set("chat_id", CHAT);
  for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === "string" ? v : JSON.stringify(v));
  for (const [k, png] of Object.entries(files)) form.set(k, new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }), `${k}.png`);
  const res = await undiciFetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`telegram ${method}: ${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`);
}

let owner: { at: number; id: number | null } | null = null;
/** Undefined when the database did not say and it was not known before: asked again next time, never remembered as nobody. */
async function ownerId(): Promise<number | null | undefined> {
  if (owner && Date.now() - owner.at < 600_000) return owner.id;
  try {
    owner = { at: Date.now(), id: (await accounts.owner())?.id ?? null };
  } catch (err) {
    console.error("[telegram] owner:", String((err as Error)?.message ?? err).slice(0, 200));
  }
  return owner?.id;
}

/** A message for the owner about something of theirs (a Terminal rule that fired); others' are not told: the chat is the owner's. */
export async function tellOwner(userId: number, text: string, chart?: AlertChart): Promise<boolean> {
  if (!telegramOn() || (await ownerId()) !== userId) return false;
  return sendTelegram(text, { chart });
}

/** A trade of the owner's that just opened or just ended. Called from the one place trades are written. */
type Told = ToldTrade & { id?: number; symbol: string; paper?: boolean | null; stopMoves?: string | null; exitTime?: string | null; pricePair?: string | null; terminal?: string | null; externalId?: string | null; entryTime?: string | null };
/** The journal's trade on its chart; none for one whose market is not known to be charted here (a stock, a contract). */
export function journalChart(t: Told): AlertChart | undefined {
  // The tracker's own note of where it trades, else the pair its prices are from; Hyperliquid's main book has no pair written down.
  const ref = parseTerminalRef(t.terminal ?? null);
  const pair = parsePricePair(t.pricePair);
  const on = ref ?? (pair && (pair.venue === "hyperliquid" || pair.market === "futures") ? pair : /^hl(-order)?:/.test(t.externalId ?? "") ? { venue: "hyperliquid", symbol: t.symbol } : null);
  if (!on) return undefined;
  const began = Date.parse(t.entryTime ?? "") || null;
  return {
    coin: on.symbol,
    feed: on.venue === "hyperliquid" ? "hyperliquid" : "binance",
    draw: () => {
      // The stop as it stood last, not the one it began with: "stop hit" is said of that one.
      const stop = currentStop({ ...t, initialStop: t.initialStop ?? null, stopMoves: t.stopMoves ?? null });
      const lines = planLines({ entry: t.entryPrice, stop, target: t.initialTarget });
      if (t.exitPrice != null) lines.push({ price: t.exitPrice, color: LINE.entry, label: "EXIT", dashed: true });
      const boxes = began == null ? [] : [{ from: began, to: Date.parse(t.exitTime ?? "") || null, entry: t.entryPrice, stop, target: t.initialTarget ?? null }];
      return { lines, boxes, since: began, entryAt: began };
    },
  };
}
export function tellTrade(userId: number, what: "opened" | "closed", t: Told): void {
  if (!telegramOn() || t.paper) return;
  const chart = journalChart(t);
  void ownerId().then((id) => {
    if (id === userId) void sendTelegram(what === "opened" ? openedText(t) : closedText(t), chart ? { chart } : t.id ? { buttons: [[{ text: `📈 ${t.symbol}`, callback_data: `g:${t.id}` }]] } : {});
  });
}

/* ------------------------------ price alerts ------------------------------ */

let ticking = false;
let noneWaiting = false;
/** Per market and timeframe, the candle boundary last checked: a close alert asks the venue once per candle. */
const closeSeen = new Map<string, number>();
/** Counts alerts made: a tick that found none sleeps only if none was made while it looked. */
let made = 0;

/** How long a look waits for the markets that are not Hyperliquid's: a source that hangs must not hold up the rest. */
const OTHERS_WITHIN_MS = 4_000;
/** The delayed futures move every few minutes: read once a minute, not at every look. */
const SHEET_EVERY_MS = 60_000;
const SHEET_KEPT_S = 6 * 60;
const sheetSeen = new Map<string, number>();
/** Binance's last prices as they came in: an answer too late for one look serves the next. */
const PERP_FRESH_MS = 30_000;
const perpSeen = new Map<string, { at: number; last: number }>();
const perpAsking = new Set<string>();
const REFUSED_EVERY_MS = 10 * 60_000;
let refusedAt = 0;
async function readPerp(coin: string): Promise<void> {
  if (perpAsking.has(coin)) return;
  perpAsking.add(coin);
  try {
    // The time it was asked for: a slow answer is not newer than an alert made while it was on its way.
    const at = Date.now();
    const last = await fetchPerpPrice(coin);
    if (last != null) perpSeen.set(coin, { at, last });
  } finally {
    perpAsking.delete(coin);
  }
}
const barsOf = (doc: CandleDoc | null) => (doc?.t ?? []).map((t, i) => ({ t: t * 1000, c: doc!.c[i], h: doc!.h?.[i] ?? doc!.c[i], l: doc!.l?.[i] ?? doc!.c[i] }));

/** The last futures candle there is, read again now so none already on the chart is newer; the one just kept when the source does not answer. An older one would set the alert against a price long gone. */
async function lastSheetBar(coin: string) {
  const within = async <T,>(run: Promise<T>): Promise<T | null> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), OTHERS_WITHIN_MS)));
    return Promise.race([run.catch(() => null), late]).finally(() => clearTimeout(timer));
  };
  const doc = (await within(refreshSymbol(coin, "5m")))?.doc ?? (await within(keptCandles(coin, "5m")))?.doc ?? null;
  if (!doc || Date.now() / 1000 - (doc.fetchedAt ?? 0) > SHEET_KEPT_S) return null;
  return barsOf(doc).pop() ?? null;
}
type Waiting = typeof priceAlerts.$inferSelect;

/**
 * The alerts on the Terminal's other charts, and the price each was reached at: a Binance perpetual by its last
 * price, an index future by its delayed candles. One that could not be read in time is looked at again next time.
 */
async function reachedElsewhere(waiting: Waiting[], now: number): Promise<Map<number, number>> {
  const hit = new Map<number, number>();
  const of = (feed: AlertFeed) => {
    const by = new Map<string, Waiting[]>();
    for (const a of waiting) if (a.feed === feed) by.set(a.coin, [...(by.get(a.coin) ?? []), a]);
    return Array.from(by);
  };
  const perps = of("binance");
  const reads = [
    ...perps.map(([coin]) => readPerp(coin)),
    ...of("sheet").map(async ([coin, list]) => {
      if (now - (sheetSeen.get(coin) ?? 0) < SHEET_EVERY_MS) return;
      sheetSeen.set(coin, now);
      const doc = (await keptCandles(coin, "5m", now)).doc;
      const bars = barsOf(doc);
      for (const a of list) {
        const at = wickHit({ price: a.price, side: a.side as "above" | "below" }, bars, { t: Date.parse(a.seenTo ?? a.createdAt) || now, ex: a.seenEx });
        if (at != null) hit.set(a.id, at);
      }
    }),
  ];
  if (!reads.length) return hit;
  let timer: NodeJS.Timeout | undefined;
  const logged = reads.map((r) =>
    r.catch((err: any) => {
      if (Date.now() - refusedAt < REFUSED_EVERY_MS) return;
      refusedAt = Date.now();
      console.error("[alerts] a price was not read:", String(err?.message ?? err).slice(0, 200));
    }),
  );
  await Promise.race([Promise.all(logged), new Promise((r) => (timer = setTimeout(r, OTHERS_WITHIN_MS)))]);
  clearTimeout(timer);
  for (const [coin, list] of perps) {
    const seen = perpSeen.get(coin);
    if (!seen || Date.now() - seen.at > PERP_FRESH_MS) continue;
    // A price from before the alert was made says nothing about it.
    for (const a of list) if (seen.at >= (Date.parse(a.createdAt) || 0) && alertHit({ price: a.price, side: a.side as "above" | "below" }, seen.last)) hit.set(a.id, seen.last);
  }
  // A copy: a read that comes in late must not add to what this look already went through.
  return new Map(hit);
}

/** Every waiting alert against its market's price; one that is reached is told once and kept as fired. */
export async function checkAlerts(now = Date.now()): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    // None waiting: the database is not asked again until one is made (it can then sleep).
    if (noneWaiting) return;
    const before = made;
    let waiting = await db.select().from(priceAlerts).where(isNull(priceAlerts.firedAt));
    if (!waiting.length) {
      if (made === before) noneWaiting = true;
      return;
    }
    // A trade's alerts go with the trade: once it is no longer open or waiting, they are dropped unsaid.
    const tradeIds = Array.from(new Set(waiting.map((a) => a.tradeId).filter((x): x is number => x != null)));
    if (tradeIds.length) {
      const live = new Set((await db.select({ id: trades.id }).from(trades).where(and(inArray(trades.id, tradeIds), inArray(trades.status, ["open", "pending"])))).map((t) => t.id));
      const gone = waiting.filter((a) => a.tradeId != null && !live.has(a.tradeId)).map((a) => a.id);
      if (gone.length) await db.delete(priceAlerts).where(inArray(priceAlerts.id, gone));
      waiting = waiting.filter((a) => a.tradeId == null || live.has(a.tradeId));
    }
    // An alert is told once: with no telling whose chat it is, it waits for the next look rather than being spent unsaid.
    if (telegramOn() && (await ownerId()) === undefined) return;
    const onHl = waiting.filter((a) => a.feed === "hyperliquid");
    const elsewhere = await reachedElsewhere(waiting, now);
    const books = Array.from(new Set(onHl.map((a) => (a.coin.includes(":") ? a.coin.slice(0, a.coin.indexOf(":")) : ""))));
    const mids: Record<string, number> = {};
    for (const dex of books) Object.assign(mids, await fetchAllMids(dex || undefined).catch(() => ({})));
    // Close alerts: each market and timeframe read once, and only when a candle has closed since the last look.
    const candles = new Map<string, { t: number; c: number }[]>();
    for (const a of onHl) {
      const tf = a.closeTf as AlertCloseTf | null;
      if (!tf || !(tf in TF_MS)) continue;
      const key = `${a.coin}|${tf}`;
      const boundary = Math.floor(now / TF_MS[tf]);
      if (candles.has(key) || closeSeen.get(key) === boundary) continue;
      try {
        const read = await readHlCandles(a.coin, tf as any, now - TF_MS[tf] * 3, now, 5);
        candles.set(key, read.candles.map((k) => ({ t: k.t, c: k.c })));
        closeSeen.set(key, boundary);
      } catch {
        /* asked again on the next tick */
      }
    }
    for (const a of waiting) {
      const mid = a.feed === "hyperliquid" ? mids[a.coin] : elsewhere.get(a.id) ?? NaN;
      const side = a.side as "above" | "below";
      let at: number | null = null;
      if (a.feed !== "hyperliquid") at = elsewhere.get(a.id) ?? null;
      else if (a.closeTf) {
        const ks = candles.get(`${a.coin}|${a.closeTf}`);
        if (ks) at = closeHit({ price: a.price, side }, a.closeTf as AlertCloseTf, ks, Date.parse(a.createdAt) || 0, now);
      } else if (Number.isFinite(mid) && alertHit({ price: a.price, side }, mid)) at = mid;
      if (at == null) continue;
      await db.update(priceAlerts).set({ firedAt: new Date(now).toISOString() }).where(eq(priceAlerts.id, a.id));
      // The chat is the owner's: another member's alert is marked reached, never sent there.
      const last = Number.isFinite(mid) ? mid : at;
      const chart: AlertChart = {
        coin: a.coin,
        feed: a.feed as AlertFeed,
        // Back to where it was set, so what it was set on is on the picture; one that waits for a close, in its own candles.
        draw: () => ({ tf: a.closeTf && a.closeTf in TF_MS ? (a.closeTf as AlertCloseTf) : tfSince(Date.parse(a.createdAt) || null, now), lines: [{ price: a.price, color: LINE.alert, label: a.text.trim().replace(/[–—]/g, "-").slice(0, 24).trim() || "ALERT" }], now: last }),
      };
      await tellOwner(a.userId, alertText({ id: a.id, coin: a.coin, price: a.price, side, text: a.text, closeTf: a.closeTf, feed: a.feed }, last), chart);
    }
  } catch (err: any) {
    console.error("[alerts]", String(err?.message ?? err).slice(0, 200));
  } finally {
    ticking = false;
  }
}

export function startAlertWatch(everyMs = 15_000): void {
  setInterval(() => void checkAlerts(), everyMs).unref();
}

export interface AlertRow {
  id: number;
  coin: string;
  price: number;
  side: "above" | "below";
  text: string;
  tradeId: number | null;
  closeTf: string | null;
  by: string;
  /** Whose price it watches. */
  feed: AlertFeed;
}
const rowOf = (a: typeof priceAlerts.$inferSelect): AlertRow => ({ id: a.id, coin: a.coin, price: a.price, side: a.side as "above" | "below", text: a.text, tradeId: a.tradeId ?? null, closeTf: a.closeTf ?? null, by: a.madeBy, feed: a.feed as AlertFeed });

/** The alerts still waiting, the owner's own. */
export async function listAlerts(userId: number): Promise<AlertRow[]> {
  return (await db.select().from(priceAlerts).where(and(eq(priceAlerts.userId, userId), isNull(priceAlerts.firedAt)))).map(rowOf);
}

/** A new alert: its side set from where the price is now, so it fires on the way there. */
export async function addAlert(userId: number, a: { coin: string; price: number; last: number; text?: string; tradeId?: number | null; closeTf?: AlertCloseTf | null; by?: string; feed?: AlertFeed; seen?: { t: number; h: number; l: number } | null }): Promise<AlertRow> {
  const side = alertSide(a.price, a.last);
  const [row] = await db
    .insert(priceAlerts)
    .values({ userId, coin: a.coin, price: a.price, side, text: (a.text ?? "").trim(), createdAt: new Date().toISOString(), tradeId: a.tradeId ?? null, closeTf: a.closeTf ?? null, madeBy: a.by ?? "", feed: a.feed ?? "hyperliquid", seenTo: a.seen ? new Date(a.seen.t).toISOString() : null, seenEx: a.seen ? (side === "above" ? a.seen.h : a.seen.l) : null })
    .returning();
  made++;
  noneWaiting = false;
  return rowOf(row);
}

export async function removeAlerts(userId: number, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  return (await db.delete(priceAlerts).where(and(eq(priceAlerts.userId, userId), inArray(priceAlerts.id, ids))).returning({ id: priceAlerts.id })).length;
}

/** Under /api/terminal, so behind the Terminal's own guard. */
export function registerAlertRoutes(app: Express): void {
  onTradeTold(tellTrade);
  app.get("/api/terminal/alerts", async (req: Request, res: Response) => {
    res.json({ telegram: telegramOn(), alerts: await listAlerts(req.userId!) });
  });
  app.post("/api/terminal/alerts", async (req: Request, res: Response) => {
    const p = z.object({ coin: z.string().min(1).max(40), feed: z.enum(["hyperliquid", "binance", "sheet"]).default("hyperliquid"), price: z.number().positive(), last: z.number().positive(), text: z.string().max(300).default("") }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: "An alert needs a market and a price." });
    // A Binance chart can be drawn by the browser alone where Binance refuses this server: an alert here would never be told.
    if (p.data.feed === "binance" && (await fetchPerpPrice(p.data.coin).catch(() => null)) == null) return res.status(502).json({ message: "Binance does not give this server the price, so the alert could not be watched." });
    const seen = p.data.feed === "sheet" ? await lastSheetBar(p.data.coin) : null;
    if (p.data.feed === "sheet" && !seen) return res.status(502).json({ message: "The futures source does not answer, so the alert could not be watched." });
    const row = await addAlert(req.userId!, { coin: p.data.coin, seen, feed: p.data.feed, price: p.data.price, last: seen?.c ?? p.data.last, text: p.data.text });
    res.json({ id: row.id, telegram: telegramOn() });
  });
  app.delete("/api/terminal/alerts/:id", async (req: Request, res: Response) => {
    await removeAlerts(req.userId!, [Number(req.params.id)]);
    res.json({ ok: true });
  });
  /** A message to the chat on demand: the way to see that the bot and the chat id are right. */
  app.post("/api/terminal/alerts/test", async (req: Request, res: Response) => {
    if (!telegramOn()) return res.status(400).json({ message: "Telegram is not set up on the server: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID." });
    if ((await ownerId()) !== req.userId) return res.status(403).json({ message: "The Telegram chat is the owner's." });
    res.json({ ok: await sendTelegram("Edgeline can reach you here.") });
  });
}
