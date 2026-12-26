/**
 * The Telegram chat answers back: "positions" lists the owner's open trades, each with a button for its chart
 * (drawn here, with its entries, stop and targets) and one to close it at market on Hyperliquid, asked twice.
 *
 * Read by long polling, so nothing has to be reachable from outside. Only the owner's chat (TELEGRAM_CHAT_ID) is
 * listened to; anything else is ignored without an answer. A position on another venue gets its chart and no
 * close button: only Hyperliquid can be closed from here.
 *
 * The Propr account is shown on demand too: what is on, the orders, the results, and any one trade with its chart
 * (server/propr-told.ts). Shown only: nothing on it can be changed from the chat.
 */
import { fetch as undiciFetch } from "undici";
import type { TradeWithTags } from "@shared/schema";
import { currentStop } from "@shared/stops";
import { parseExtraTargets } from "@shared/trade-helpers";
import { BAR_MS, type Interval } from "./binance";
import { accounts, storageFor } from "./storage";
import { fetchAllMids, readHlCandles } from "./hyperliquid";
import { closeFor, coinOf } from "./terminal-hl";
import { fmtPx, tradeChartPng, type PngBox, type PngLine } from "./chart-png";
import { fmtMoney, positionQty } from "@shared/metrics";
import { waitingSets } from "@shared/trade-sets";
import { telegramForm, telegramOn, type Buttons } from "./telegram";
import { MENU, coachNames, resultPng, sendTrade, tradeKey } from "./propr-told";
import { proprReadAt, readLive } from "./propr-live";
import { ageOf, bare, byHand, cut, endedOf, handLine, HISTORY, historyText, nameOf, nearestFirst, openOf, ordersText, performanceText, positionsText, restingOf, tradesNamed } from "@shared/propr-told";
import type { LiveTrade, ProprLive } from "@shared/propr-live";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
const CHAT = process.env.TELEGRAM_CHAT_ID?.trim() || "";

async function api(method: string, body: object, timeoutMs = 10_000): Promise<any> {
  const res = await undiciFetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) throw Object.assign(new Error(`telegram ${method}: ${res.status} ${String(json?.description ?? "").slice(0, 120)}`), { status: res.status });
  return json.result;
}
const say = (text: string, keyboard?: Buttons, html = false) =>
  api("sendMessage", { chat_id: CHAT, text: html ? cut(text) : text.slice(0, 3500), disable_web_page_preview: true, ...(html ? { parse_mode: "HTML" } : {}), ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) });

/* ---------------------------------- reading --------------------------------- */

const fmtR = (r: number) => `${r >= 0 ? "+" : ""}${r.toFixed(1)}R`;

/** Where a trade stands at the price now, in R of its first stop. */
export function standingR(t: { direction: string; entryPrice: number; initialStop?: number | null }, mid: number | null | undefined): number | null {
  if (mid == null || t.initialStop == null) return null;
  const risk = Math.abs(t.entryPrice - t.initialStop);
  if (!(risk > 0)) return null;
  return ((t.direction === "short" ? -1 : 1) * (mid - t.entryPrice)) / risk;
}

async function ownerTrades(): Promise<{ userId: number; open: TradeWithTags[]; waiting: TradeWithTags[]; hlAccounts: Set<string> } | null> {
  const owner = await accounts.owner().catch(() => null);
  if (!owner) return null;
  const s = storageFor(owner.id);
  // On or waiting only, asked for as that: the whole journal was read here on every press and thrown away.
  const all = await s.listOnOrWaiting();
  const hlAccounts = new Set((await s.listAccountSettings()).filter((a) => a.wallet).map((a) => a.name));
  return { userId: owner.id, open: all.filter((t) => t.status === "open"), waiting: all.filter((t) => t.status === "pending"), hlAccounts };
}

async function midsFor(coins: string[]): Promise<Record<string, number>> {
  const books = Array.from(new Set(coins.map((c) => (c.includes(":") ? c.slice(0, c.indexOf(":")) : ""))));
  const out: Record<string, number> = {};
  for (const b of books) Object.assign(out, await fetchAllMids(b || undefined).catch(() => ({})));
  return out;
}

async function sendPositions(): Promise<void> {
  const mine = await ownerTrades();
  if (!mine) return void (await say("No owner account."));
  if (!mine.open.length && !mine.waiting.length) return void (await say("Nothing open, nothing waiting."));
  const mids = await midsFor([...mine.open, ...mine.waiting].map(coinOf));
  const lines: string[] = [];
  const keyboard: { text: string; callback_data: string }[][] = [];
  for (const t of mine.open) {
    const r = standingR(t, mids[coinOf(t)]);
    lines.push(`${t.direction === "short" ? "▼" : "▲"} ${t.symbol} ${r == null ? "—" : fmtR(r)}`);
    const row = [{ text: `📈 ${t.symbol}`, callback_data: `g:${t.id}` }];
    if (t.account && mine.hlAccounts.has(t.account)) row.push({ text: `✖ Close ${t.symbol}`, callback_data: `c:${t.id}` });
    keyboard.push(row);
  }
  if (!mine.open.length) lines.push("Nothing open.");
  // Waiting: a ladder is one line, its limits counted, how far price is from the nearest.
  const sets = waitingSets(mine.waiting);
  if (sets.length) lines.push("", `Waiting · ${sets.length}`);
  for (const set of sets) {
    const mid = mids[coinOf(set.trades[0])];
    const near = [...set.trades].sort((a, b) => (mid == null ? 0 : Math.abs(a.entryPrice - mid) - Math.abs(b.entryPrice - mid)))[0];
    const away = mid != null && mid > 0 ? (Math.abs(near.entryPrice - mid) / mid) * 100 : null;
    const n = set.trades.length;
    lines.push(`${near.direction === "short" ? "▼" : "▲"} ${near.symbol}${n > 1 ? ` ×${n}` : ""} ${away == null ? "—" : `${away.toFixed(away < 1 ? 2 : 1)}%`}${set.risk != null ? ` · ${fmtMoney(Math.round(set.risk))}` : ""}`);
    keyboard.push([{ text: `📈 ${near.symbol}${n > 1 ? ` ×${n}` : ""} (waiting)`, callback_data: `g:${near.id}` }]);
  }
  await say(lines.join("\n"), keyboard);
}

/* ---------------------------------- the chart -------------------------------- */

/** The finest timeframe whose last 140 bars still reach back before the trade began. */
function intervalFor(entryAt: number, now: number): Interval {
  for (const tf of ["15m", "1h", "4h", "1d"] as Interval[]) if (now - entryAt < BAR_MS[tf] * 110) return tf;
  return "1d";
}

/**
 * What the chart draws, as the Terminal does: the trade's box (red to the stop, green to the target) from where it
 * began, its stop as it stands and its targets; for a ladder, each limit still waiting and the average entry.
 */
export function tradeLines(t: TradeWithTags, waiting: TradeWithTags[]): { lines: PngLine[]; boxes: PngBox[] } {
  const set = (t as any).setId;
  const ended = t.status === "closed";
  const limits = (ended ? [] : waiting).filter((w) => w.id === t.id || (set && (w as any).setId === set)).sort((a, b) => (t.direction === "short" ? a.entryPrice - b.entryPrice : b.entryPrice - a.entryPrice));
  const open = t.status === "open" || ended;
  const sizes = limits.map((w) => positionQty(w as any));
  const units = sizes.reduce((a, x) => a + x, 0);
  const avg = !open && limits.length > 1 && units > 0 ? limits.reduce((a, w, i) => a + w.entryPrice * sizes[i], 0) / units : null;
  const entry = open ? t.entryPrice : (avg ?? t.entryPrice);
  const stop = currentStop(t);
  const lines: PngLine[] = [];
  if (open) lines.push({ price: t.entryPrice, color: "#e5e7eb", label: "ENTRY" });
  else if (avg != null) lines.push({ price: avg, color: "#e5e7eb", label: "AVG" });
  limits.filter((w) => w.id !== t.id || !open).forEach((w, i) => lines.push({ price: w.entryPrice, color: "#9ca3af", label: limits.length > 1 && !open ? String(i + 1) : open ? "LIMIT" : "ENTRY", dashed: open || limits.length > 1 }));
  if (stop != null) lines.push({ price: stop, color: "#2962ff", label: "STOP" });
  if (t.initialTarget != null) lines.push({ price: t.initialTarget, color: "#f5c542", label: "TARGET" });
  if (ended && t.exitPrice != null) lines.push({ price: t.exitPrice, color: "#e5e7eb", label: "EXIT", dashed: true });
  parseExtraTargets(t.extraTargets).forEach((p, i) => lines.push({ price: p, color: "#f5c542", label: `TP${i + 2}`, dashed: true }));
  const from = Math.min(...[t, ...limits].map((x) => new Date(x.entryTime).getTime()).filter(Number.isFinite));
  const boxes: PngBox[] = [{ from, ...(ended && t.exitTime ? { to: new Date(t.exitTime).getTime() } : {}), entry, stop, target: t.initialTarget ?? null, waiting: !open }];
  return { lines, boxes };
}

async function sendChart(tradeId: number): Promise<void> {
  const mine = await ownerTrades();
  const t = mine?.open.find((x) => x.id === tradeId) ?? mine?.waiting.find((x) => x.id === tradeId) ?? (mine ? await storageFor(mine.userId).getTrade(tradeId) : undefined);
  if (!mine || !t) return void (await say("That trade is no longer in the journal."));
  const coin = coinOf(t);
  const ended = t.status === "closed" && t.exitTime ? new Date(t.exitTime).getTime() : null;
  // One that ended is drawn to a little after its end, not to now.
  const now = ended == null ? Date.now() : Math.min(Date.now(), ended + Math.max(3_600_000, (ended - new Date(t.entryTime).getTime()) * 0.15));
  const entryAt = new Date(t.entryTime).getTime();
  const tf = intervalFor(entryAt, now);
  const read = await readHlCandles(coin, tf, now - BAR_MS[tf] * 140, now, 200).catch(() => null);
  const mid = ended == null ? (await midsFor([coin]))[coin] : t.exitPrice;
  const r = standingR(t, mid);
  const title = `${t.symbol} ${t.direction} · ${tf}${r != null ? ` · ${fmtR(r)}` : ""}`;
  const png = tradeChartPng({ title, candles: read?.candles ?? [], ...tradeLines(t, mine.waiting), entryAt: t.status === "pending" ? null : entryAt });
  const stop = currentStop(t);
  const caption = [
    `${t.direction === "short" ? "▼" : "▲"} ${t.symbol} ${t.direction}${r != null ? ` · ${fmtR(r)}` : ""}`,
    `Entry ${fmtPx(t.entryPrice)}${mid != null ? ` · ${ended == null ? "now" : "exit"} ${fmtPx(mid)}` : ""}`,
    [stop != null ? `Stop ${fmtPx(stop)}` : "", t.initialTarget != null ? `${stop != null ? "target" : "Target"} ${fmtPx(t.initialTarget)}` : ""].filter(Boolean).join(" · "),
    t.account ?? "",
  ].filter(Boolean).join("\n");
  await telegramForm("sendPhoto", { caption }, { photo: png }).catch((err) => (console.error("[telegram-bot]", String(err?.message ?? err).slice(0, 200)), say(caption)));
}

/* ---------------------------------- closing ---------------------------------- */

async function askClose(tradeId: number): Promise<void> {
  const mine = await ownerTrades();
  const t = mine?.open.find((x) => x.id === tradeId);
  if (!mine || !t) return void (await say("That trade is no longer open."));
  await say(`Close ${t.symbol} ${t.direction} at market on Hyperliquid?`, [
    [
      { text: `Yes, close ${t.symbol}`, callback_data: `y:${t.id}` },
      { text: "No", callback_data: "n" },
    ],
  ]);
}

async function doClose(tradeId: number): Promise<void> {
  const mine = await ownerTrades();
  const t = mine?.open.find((x) => x.id === tradeId);
  if (!mine || !t) return void (await say("That trade is no longer open."));
  try {
    const out = await closeFor(mine.userId, t.id, 100);
    await say(`Closed ${t.symbol}${out.price != null ? ` at ${fmtPx(out.price)}` : ""}.`);
  } catch (err: any) {
    await say(`Not closed: ${String(err?.message ?? err).slice(0, 300)}`);
  }
}

/* ------------------------------------ Propr ---------------------------------- */

/** A button for the chart and details of each, three to a row, and the way to the rest under them. */
const picks = (list: LiveTrade[], most: number): Buttons => {
  const out: Buttons = [];
  list.slice(0, most).forEach((t, i) => (i % 3 ? out[out.length - 1] : out[out.push([]) - 1]).push({ text: `📈 ${nameOf(t)}`, callback_data: `pt:${tradeKey(t)}` }));
  return [...out, ...MENU];
};
/** The sender's record, or null once the chat has been told there is none to show. */
async function proprNow(): Promise<ProprLive | null> {
  const d = await readLive().catch((err) => (console.error("[telegram-bot] propr:", String(err?.message ?? err).slice(0, 200)), undefined));
  if (d?.account) return d;
  await say(d === undefined ? "The Propr record could not be read. Try again." : "No Propr account is set up.");
  return null;
}
async function sendPropr(): Promise<void> {
  const d = await proprNow();
  if (d) await say(positionsText(d, await coachNames(), proprReadAt(), Date.now()), picks(openOf(d), 12), true);
}
async function sendProprOrders(): Promise<void> {
  const d = await proprNow();
  if (!d) return;
  const orders = restingOf(d);
  const [names, mids] = await Promise.all([coachNames(), orders.length ? midsFor(orders.map((t) => t.ticket.coin)) : {}]);
  await say(ordersText(d, names, mids, proprReadAt(), Date.now()), picks(nearestFirst(d, mids), 12), true);
}
async function sendPerformance(): Promise<void> {
  const d = await proprNow();
  if (!d) return;
  const text = performanceText(d, await coachNames(), proprReadAt(), Date.now());
  const keyboard: Buttons = [[{ text: "Last closed", callback_data: "ph" }], ...MENU];
  const png = resultPng(d);
  // A caption holds 1,024 characters, a message four times that.
  if (png && text.length <= 1024) {
    try {
      return await telegramForm("sendPhoto", { caption: text, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } }, { photo: png });
    } catch (err: any) {
      console.error("[telegram-bot]", String(err?.message ?? err).slice(0, 200));
    }
  }
  await say(text, keyboard, true);
}
async function sendHistory(): Promise<void> {
  const d = await proprNow();
  if (d) await say(historyText(d, await coachNames()), picks(endedOf(d), HISTORY), true);
}
async function sendProprTrade(key: string): Promise<void> {
  const d = await proprNow();
  if (!d) return;
  const t = d.trades.find((x) => tradeKey(x) === key);
  await (t ? sendTrade(d, t, proprReadAt()) : say("That trade is no longer in the record.", MENU));
}
/** What a button of the Propr messages asks for. */
const PROPR = { pp: sendPropr, po: sendProprOrders, pf: sendPerformance, ph: sendHistory };

/** "BTC" or "trade BTC": the trades there, Propr's first, then the owner's own. False when the text names none. */
async function sendNamed(text: string): Promise<boolean> {
  const word = /^(?:trade\s+|chart\s+)?\$?([a-z0-9][a-z0-9:/_.-]{0,24})$/.exec(text)?.[1];
  if (!word) return false;
  const d = await readLive().catch((err) => (console.error("[telegram-bot] propr:", String(err?.message ?? err).slice(0, 200)), undefined));
  if (d === undefined) await say("The Propr record could not be read. Try again.");
  const hand = d ? byHand(d).filter((p) => bare(p.coin) === bare(word)) : [];
  // One that ended says nothing beside one that is on.
  const there = d ? tradesNamed(d, word).filter((t) => t.state !== "done" || !hand.length) : [];
  const mine = await ownerTrades().catch((err) => (console.error("[telegram-bot] journal:", String(err?.message ?? err).slice(0, 200)), null));
  const own = [...(mine?.open ?? []), ...(mine?.waiting ?? [])].filter((t) => [t.symbol, coinOf(t)].some((s) => bare(s) === bare(word)));
  // A waiting ladder is one chart, not one for each of its limits.
  const sets = new Set<string>();
  const one = own.filter((t) => !t.setId || (!sets.has(t.setId) && sets.add(t.setId))).slice(0, 3);
  // Ended on Propr says less than one that is on.
  for (const t of there.filter((x) => x.state !== "done" || !one.length)) await sendTrade(d!, t, proprReadAt());
  for (const t of one) await sendChart(t.id);
  if (hand.length) await say([...hand.map(handLine), ...ageOf(proprReadAt(), Date.now())].join("\n"), MENU, true);
  if (!mine) await say("Your own trades could not be read. Try again.");
  else if (d !== undefined && !hand.length && !there.length && !one.length) await say(`No trade on ${word.toUpperCase()}.`, MENU);
  return true;
}

/* ---------------------------------- listening -------------------------------- */

const HELP = [
  "/propr: what is on, today and in all",
  "/orders: Propr orders and calls still waiting",
  "/performance: results, limits, by coach",
  "/history: last closed trades",
  "/positions: your own trades, chart and close",
  "",
  "Or send a market, like BTC: the trade with its chart.",
].join("\n");

/** One update from the chat. Anything not from the owner's chat is dropped. */
export async function handleUpdate(u: any): Promise<void> {
  if (!CHAT) return;
  const cb = u?.callback_query;
  if (cb) {
    if (String(cb.message?.chat?.id ?? "") !== CHAT) return;
    await api("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
    const [kind, id] = String(cb.data ?? "").split(":");
    const n = Number(id);
    if (kind === "g" && n > 0) await sendChart(n);
    else if (kind === "c" && n > 0) await askClose(n);
    else if (kind === "y" && n > 0) {
      // The question is answered once: its buttons go, so a second tap cannot close twice.
      await api("editMessageReplyMarkup", { chat_id: CHAT, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await doClose(n);
    } else if (kind === "pt") await sendProprTrade(id);
    else if (kind in PROPR) await PROPR[kind as keyof typeof PROPR]();
    else if (kind === "n") await api("editMessageText", { chat_id: CHAT, message_id: cb.message.message_id, text: "Left open." }).catch(() => {});
    return;
  }
  const m = u?.message;
  if (!m || String(m.chat?.id ?? "") !== CHAT) return;
  const text = String(m.text ?? "").trim().toLowerCase().replace(/^\//, "").replace(/@\w+$/, "");
  if (/^propr\b/.test(text)) await sendPropr();
  else if (/^orders?\b/.test(text)) await sendProprOrders();
  else if (/^(performance|perf|stats|results?|pnl)\b/.test(text)) await sendPerformance();
  else if (/^(history|closed)\b/.test(text)) await sendHistory();
  else if (/^(positions?|pos|open|trades)\b/.test(text)) await sendPositions();
  else if (/^(help|start)\b/.test(text) || !(await sendNamed(text))) await say(HELP, MENU);
}

/** Its name and its command menu, set once a start. */
async function setUpProfile(): Promise<void> {
  try {
    await api("setMyCommands", {
      commands: [
        { command: "propr", description: "Propr: what is on, today and in all" },
        { command: "orders", description: "Propr: orders and calls still waiting" },
        { command: "performance", description: "Propr: results, limits, by coach" },
        { command: "history", description: "Propr: last closed trades" },
        { command: "positions", description: "Your own trades: chart and close" },
        { command: "help", description: "What can be asked" },
      ],
    });
    // Renaming is rate-limited: only when it differs.
    const now = await api("getMyName", {}).catch(() => null);
    if (now?.name !== "Edgeline") await api("setMyName", { name: "Edgeline" });
  } catch (err: any) {
    console.error("[telegram-bot] profile:", String(err?.message ?? err).slice(0, 200));
  }
}

let running = false;
/** Long polling until the process ends. A webhook set on the bot, or another reader, is logged and waited out. */
export function startTelegramBot(): void {
  if (running || !telegramOn() || process.env.VITEST) return;
  running = true;
  void setUpProfile();
  void (async () => {
    let offset = 0;
    let quietUntil = 0;
    for (;;) {
      try {
        const updates: any[] = await api("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "callback_query"] }, 40_000);
        for (const u of updates) {
          offset = Math.max(offset, Number(u.update_id) + 1);
          await handleUpdate(u).catch((err) => console.error("[telegram-bot]", String(err?.message ?? err).slice(0, 200)));
        }
      } catch (err: any) {
        if (Date.now() > quietUntil) {
          console.error("[telegram-bot] read:", String(err?.message ?? err).slice(0, 200));
          quietUntil = Date.now() + 10 * 60_000;
        }
        await new Promise((r) => setTimeout(r, err?.status === 409 ? 60_000 : 5_000));
      }
    }
  })();
}
