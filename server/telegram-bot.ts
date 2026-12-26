/**
 * The Telegram chat answers back: "positions" lists the owner's open trades, each with a button for its chart
 * (drawn here, with its entries, stop and targets) and one to close it at market on Hyperliquid, asked twice.
 *
 * Read by long polling, so nothing has to be reachable from outside. Only the owner's chat (TELEGRAM_CHAT_ID) is
 * listened to; anything else is ignored without an answer. A position on another venue gets its chart and no
 * close button: only Hyperliquid can be closed from here.
 */
import { fetch as undiciFetch, FormData } from "undici";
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
import { telegramOn } from "./telegram";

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
const say = (text: string, keyboard?: { text: string; callback_data: string }[][]) =>
  api("sendMessage", { chat_id: CHAT, text: text.slice(0, 3500), disable_web_page_preview: true, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) });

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
  const limits = waiting.filter((w) => w.id === t.id || (set && (w as any).setId === set)).sort((a, b) => (t.direction === "short" ? a.entryPrice - b.entryPrice : b.entryPrice - a.entryPrice));
  const open = t.status === "open";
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
  parseExtraTargets(t.extraTargets).forEach((p, i) => lines.push({ price: p, color: "#f5c542", label: `TP${i + 2}`, dashed: true }));
  const from = Math.min(...[t, ...limits].map((x) => new Date(x.entryTime).getTime()).filter(Number.isFinite));
  const boxes: PngBox[] = [{ from, entry, stop, target: t.initialTarget ?? null, waiting: !open }];
  return { lines, boxes };
}

async function sendChart(tradeId: number): Promise<void> {
  const mine = await ownerTrades();
  const t = mine?.open.find((x) => x.id === tradeId) ?? mine?.waiting.find((x) => x.id === tradeId);
  if (!mine || !t) return void (await say("That trade is no longer open."));
  const coin = coinOf(t);
  const now = Date.now();
  const entryAt = new Date(t.entryTime).getTime();
  const tf = intervalFor(entryAt, now);
  const read = await readHlCandles(coin, tf, now - BAR_MS[tf] * 140, now, 200).catch(() => null);
  const mid = (await midsFor([coin]))[coin];
  const r = standingR(t, mid);
  const title = `${t.symbol} ${t.direction} · ${tf}${r != null ? ` · ${fmtR(r)}` : ""}`;
  const png = tradeChartPng({ title, candles: read?.candles ?? [], ...tradeLines(t, mine.waiting), entryAt: t.status === "open" ? entryAt : null });
  const form = new FormData();
  form.set("chat_id", CHAT);
  form.set("caption", `${t.symbol} ${t.direction} · entry ${fmtPx(t.entryPrice)}${mid != null ? ` · now ${fmtPx(mid)}` : ""}`);
  form.set("photo", new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }), `${t.symbol}.png`);
  const res = await undiciFetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: "POST", body: form, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) console.error(`[telegram-bot] photo: HTTP ${res.status}`);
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

/* ---------------------------------- listening -------------------------------- */

const HELP = "/positions: what is open (a chart and a close button each) and what is waiting for a fill (a chart each)";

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
    } else if (kind === "n") await api("editMessageText", { chat_id: CHAT, message_id: cb.message.message_id, text: "Left open." }).catch(() => {});
    return;
  }
  const m = u?.message;
  if (!m || String(m.chat?.id ?? "") !== CHAT) return;
  const text = String(m.text ?? "").trim().toLowerCase().replace(/^\//, "").replace(/@\w+$/, "");
  if (/^(positions?|pos|open|trades)\b/.test(text)) await sendPositions();
  else if (/^(help|start)\b/.test(text)) await say(HELP);
}

/** Its name and its command menu, set once a start: "Edgeline", and /positions under the menu button. */
async function setUpProfile(): Promise<void> {
  try {
    await api("setMyCommands", { commands: [{ command: "positions", description: "Open and waiting trades: chart and close" }] });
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
