/**
 * Telegram: the owner is told when a trade opens or ends, and when a price alert of theirs is reached.
 *
 * One bot, one chat, both from the environment (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID); without them nothing is
 * sent and nothing fails. Only the owner's trades are told: the chat is theirs. A message that cannot be
 * delivered is logged and dropped, never retried into a burst and never an error for whoever wrote the trade.
 */
import type { Express, Request, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { fetch as undiciFetch } from "undici";
import { priceAlerts } from "@shared/schema";
import { alertHit, alertSide, alertText, closedText, openedText, type ToldTrade } from "@shared/telegram-text";
import { accounts, db, onTradeTold } from "./storage";
import { fetchAllMids } from "./hyperliquid";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
const CHAT = process.env.TELEGRAM_CHAT_ID?.trim() || "";
export const telegramOn = (): boolean => !!TOKEN && !!CHAT;

export async function sendTelegram(text: string): Promise<boolean> {
  if (!telegramOn()) return false;
  try {
    const res = await undiciFetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT, text: text.slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) console.error(`[telegram] HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.ok;
  } catch (err: any) {
    // The address holds the token: only the error's own words are logged.
    console.error("[telegram]", String(err?.name ?? "error"), String(err?.cause?.code ?? ""));
    return false;
  }
}

let owner: { at: number; id: number | null } | null = null;
async function ownerId(): Promise<number | null> {
  if (owner && Date.now() - owner.at < 600_000) return owner.id;
  const row = await accounts.owner().catch(() => null);
  owner = { at: Date.now(), id: row?.id ?? null };
  return owner.id;
}

/** A message for the owner about something of theirs (a Terminal rule that fired); others' are not told: the chat is the owner's. */
export async function tellOwner(userId: number, text: string): Promise<boolean> {
  if (!telegramOn() || (await ownerId()) !== userId) return false;
  return sendTelegram(text);
}

/** A trade of the owner's that just opened or just ended. Called from the one place trades are written. */
export function tellTrade(userId: number, what: "opened" | "closed", t: ToldTrade & { paper?: boolean | null }): void {
  if (!telegramOn() || t.paper) return;
  void ownerId().then((id) => {
    if (id === userId) void sendTelegram(what === "opened" ? openedText(t) : closedText(t));
  });
}

/* ------------------------------ price alerts ------------------------------ */

let ticking = false;
let noneWaiting = false;
/** Counts alerts made: a tick that found none sleeps only if none was made while it looked. */
let made = 0;
/** Every waiting alert against the venue's mids; one that is reached is told once and kept as fired. */
export async function checkAlerts(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    // None waiting: the database is not asked again until one is made (it can then sleep).
    if (noneWaiting) return;
    const before = made;
    const waiting = await db.select().from(priceAlerts).where(isNull(priceAlerts.firedAt));
    if (!waiting.length) {
      if (made === before) noneWaiting = true;
      return;
    }
    const books = Array.from(new Set(waiting.map((a) => (a.coin.includes(":") ? a.coin.slice(0, a.coin.indexOf(":")) : ""))));
    const mids: Record<string, number> = {};
    for (const dex of books) Object.assign(mids, await fetchAllMids(dex || undefined).catch(() => ({})));
    for (const a of waiting) {
      const mid = mids[a.coin];
      if (!Number.isFinite(mid) || !alertHit({ price: a.price, side: a.side as "above" | "below" }, mid)) continue;
      await db.update(priceAlerts).set({ firedAt: new Date().toISOString() }).where(eq(priceAlerts.id, a.id));
      // The chat is the owner's: another member's alert is marked reached, never sent there.
      await tellOwner(a.userId, alertText({ id: a.id, coin: a.coin, price: a.price, side: a.side as "above" | "below", text: a.text }, mid));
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

/** Under /api/terminal, so behind the Terminal's own guard. */
export function registerAlertRoutes(app: Express): void {
  onTradeTold(tellTrade);
  const mine = (req: Request) => eq(priceAlerts.userId, req.userId!);
  app.get("/api/terminal/alerts", async (req: Request, res: Response) => {
    const rows = await db.select().from(priceAlerts).where(and(mine(req), isNull(priceAlerts.firedAt)));
    res.json({ telegram: telegramOn(), alerts: rows.map((a) => ({ id: a.id, coin: a.coin, price: a.price, side: a.side, text: a.text })) });
  });
  app.post("/api/terminal/alerts", async (req: Request, res: Response) => {
    const p = z.object({ coin: z.string().min(1).max(40), price: z.number().positive(), last: z.number().positive(), text: z.string().max(300).default("") }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: "An alert needs a market and a price." });
    const [row] = await db
      .insert(priceAlerts)
      .values({ userId: req.userId!, coin: p.data.coin, price: p.data.price, side: alertSide(p.data.price, p.data.last), text: p.data.text.trim(), createdAt: new Date().toISOString() })
      .returning();
    made++;
    noneWaiting = false;
    res.json({ id: row.id, telegram: telegramOn() });
  });
  app.delete("/api/terminal/alerts/:id", async (req: Request, res: Response) => {
    await db.delete(priceAlerts).where(and(mine(req), eq(priceAlerts.id, Number(req.params.id))));
    res.json({ ok: true });
  });
  /** A message to the chat on demand: the way to see that the bot and the chat id are right. */
  app.post("/api/terminal/alerts/test", async (req: Request, res: Response) => {
    if (!telegramOn()) return res.status(400).json({ message: "Telegram is not set up on the server: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID." });
    if ((await ownerId()) !== req.userId) return res.status(403).json({ message: "The Telegram chat is the owner's." });
    res.json({ ok: await sendTelegram("Edgeline can reach you here.") });
  });
}
