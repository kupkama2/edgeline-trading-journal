/**
 * The Astekz portfolio, read every hour.
 *
 * The public page's widget carries its own list of holdings, and prices it
 * from CoinGecko in the browser. The server fetches that widget, reads the
 * list as text (shared/astekz.ts), asks CoinGecko the same prices, and
 * keeps the day. One snapshot a day is kept, and each hour's read replaces
 * today's: a position opened or closed shows within the hour, as today's
 * change against yesterday. A read that fails leaves the last good one
 * standing and is remembered, so the page can say how old what it shows is
 * and why.
 *
 * Hourly because the portfolio is sometimes managed quickly, and it costs
 * one small page and two price calls a time. ASTEKZ_EVERY_MIN sets another
 * pace (never under ten minutes); a failure is retried no sooner than an
 * hour later. ASTEKZ=off turns it off.
 *
 * What a read shows bought or sold is written on the Call Sheet as trades
 * (shared/astekz-calls.ts), where the senders find it like any coach's.
 * ASTEKZ_CALLS=off leaves the page tracked only.
 */
import type { Express, Request, Response } from "express";
import { adminOnly } from "./admin";
import { astekzStore, callSheetStore } from "./storage";
import { applyCallWrites } from "./call-sheet-api";
import { notifyAll } from "./events";
import { parseLlamaPrices } from "@shared/portfolio";
import { astekzChanges, astekzCoinIds, astekzExchangePairs, exchangeKey, parseAstekzWidget, parseExchangeLast, parseSimplePrices, valueAstekz, type AstekzSnapshot } from "@shared/astekz";
import { ASTEKZ_SOURCE, astekzCalls, astekzWrite, type AstekzLots } from "@shared/astekz-calls";
import type { CoachTrade } from "@shared/call-sheet-view";

const WIDGET_URL = process.env.ASTEKZ_WIDGET_URL || "https://astekz.co.uk/portfolio-widget/index.html?embed=1";
export const ASTEKZ_PAGE = "https://astekz.co.uk/portfolio";
const COINGECKO = (process.env.COINGECKO_BASE || "https://api.coingecko.com").replace(/\/+$/, "");
const LLAMA = (process.env.LLAMA_BASE || "https://coins.llama.fi").replace(/\/+$/, "");
const RETRY_MS = 60 * 60_000;
/** How long a good read stands before the next one. */
const everyMs = () => Math.max(10, Number(process.env.ASTEKZ_EVERY_MIN) || 60) * 60_000;
export const astekzEnabled = (): boolean => (process.env.ASTEKZ ?? "on").toLowerCase() !== "off";

async function get(url: string, as: "text" | "json"): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: as === "json" ? "application/json" : "text/html", "Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0 (compatible; portfolio-reader)" } });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return as === "json" ? res.json() : res.text();
}

/** Read the page and price it, now. Throws with the reason when it cannot. */
export async function readAstekz(now = Date.now()): Promise<AstekzSnapshot> {
  const config = parseAstekzWidget(await get(WIDGET_URL, "text"));
  const ids = astekzCoinIds(config);
  const prices = ids.length ? await get(`${COINGECKO}/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd&precision=full`, "json").then(parseSimplePrices, () => new Map<string, number>()) : new Map<string, number>();
  // CoinGecko turns a busy shared address away: what it did not answer is asked of DefiLlama, which lists the same coins by the same ids.
  const missing = ids.filter((id) => !prices.has(id));
  if (missing.length) {
    const raw = await get(`${LLAMA}/prices/current/${missing.map((id) => `coingecko:${id}`).join(",")}`, "json").catch(() => null);
    parseLlamaPrices(raw).forEach((v, k) => prices.set(k.replace(/^coingecko:/, ""), v.price));
  }
  // The last trade on the exchange the page prefers; when it cannot be had, the coin's own price is the page's next choice too.
  for (const s of astekzExchangePairs(config)) {
    const last = await get(`${COINGECKO}/api/v3/exchanges/${s.exchange}/tickers?coin_ids=${encodeURIComponent(s.coinId!)}`, "json")
      .then((raw) => parseExchangeLast(raw, s))
      .catch(() => null);
    if (last != null) prices.set(exchangeKey(s), last);
  }
  return valueAstekz(config, prices, new Date(now).toISOString());
}

const LOTS = "astekzLots";
const snapOf = (body: string): AstekzSnapshot[] => {
  try {
    return [JSON.parse(body) as AstekzSnapshot];
  } catch {
    return [];
  }
};

/** Do what the record still has to write, each step against the trade as it is now, and then clear it. */
async function finishLots(d: AstekzLots, version: number): Promise<number> {
  for (const step of d.todo ?? []) {
    const row = await callSheetStore.get("trades", step.id, true);
    // Taken for one the owner deleted, a sale would never be written.
    if (!row && (await callSheetStore.has("trades", step.id))) throw new Error(`trades/${step.id} could not be read`);
    const w = astekzWrite(step, row ? { ...(JSON.parse(row.body) as CoachTrade), id: step.id } : null);
    if (w) await applyCallWrites([w]);
  }
  const { todo: _done, ...rest } = d;
  // Lost to another server that was at the same steps: it has cleared them.
  return (await callSheetStore.setAt("meta", LOTS, version, JSON.stringify(rest), new Date().toISOString())) ?? 0;
}

/**
 * Write what a read changed onto the Call Sheet. `kept` are the days stored before it, oldest first. Answers whether a
 * change waits for a second read.
 *
 * The record goes first, with what is to be written in it, and only over the version it was made from: of two servers
 * during a deploy one gets to. Cut short after that, the next read does the same steps, not new ones.
 */
export async function followAstekz(next: AstekzSnapshot, kept: { body: string }[]): Promise<boolean> {
  const row = await callSheetStore.get("meta", LOTS, true);
  let was = row ? (JSON.parse(row.body) as AstekzLots) : { lots: [] };
  if (!Array.isArray(was.lots)) throw new Error(`meta/${LOTS} is not readable`);
  let version = row?.version ?? 0;
  if (was.todo?.length) {
    if (!(version = await finishLots(was, version))) return true;
    was = { lots: was.lots };
  }
  const trades = new Map((await callSheetStore.list("trades")).flatMap((r): [string, CoachTrade][] => {
    try {
      return [[r.id, { ...(JSON.parse(r.body) as CoachTrade), id: r.id }]];
    } catch {
      return [];
    }
  }));
  // A sheet with no trades at all is not in use, or was not read: left for the next hour.
  if (!trades.size) return false;
  // A record missing beside its trades is not begun anew: every buy would be sent again.
  if (!row && Array.from(trades.values()).some((t) => t.source === ASTEKZ_SOURCE)) throw new Error(`meta/${LOTS} could not be read`);
  const { lots, unsettled } = astekzCalls(was, next, kept.flatMap((r) => snapOf(r.body)), trades, ASTEKZ_PAGE);
  if (JSON.stringify(lots) === JSON.stringify(was)) return unsettled;
  const saved = await callSheetStore.setAt("meta", LOTS, version, JSON.stringify(lots), new Date().toISOString());
  if (!saved) return true;
  if (!lots.todo) return unsettled;
  // The name, beside the coaches'. Only added to a list that was read.
  const names = await callSheetStore.get("meta", "sources", true);
  const sources = names ? (JSON.parse(names.body) as { sources?: Record<string, unknown> }).sources : null;
  if (sources && !sources[ASTEKZ_SOURCE]) await applyCallWrites([{ op: "update", collection: "meta", id: "sources", data: { sources: { ...sources, [ASTEKZ_SOURCE]: { name: "Astekz", short: "ASTK", group: "Independent" } } } }]);
  await finishLots(lots, saved);
  return unsettled;
}

let reading: Promise<{ ok: boolean; error: string | null }> | null = null;

/*
 * What the minute's tick already knows, so it does not ask the database
 * again: when the last good read was, and how long to leave a failed
 * attempt alone. Asked every minute, the two questions were a snapshot's
 * whole body fetched some fourteen hundred times a day to learn that
 * nothing was due. Both are only ever set from what the database or a read
 * just said.
 */
let lastGoodAt = 0;
let retryNotBefore = 0;
/** The last read showed a change that counts once a second one shows it too, or could not write one down: read again soon. */
let unsettled = false;
const AGAIN_MS = 10 * 60_000;

/** Read and keep today's snapshot; a failure is recorded and nothing stored is touched. One at a time. */
export function refreshAstekz(now = Date.now()): Promise<{ ok: boolean; error: string | null }> {
  if (reading) return reading;
  reading = (async () => {
    const at = new Date(now).toISOString();
    try {
      const snap = await readAstekz(now);
      const kept = await astekzStore.all();
      await astekzStore.save(at.slice(0, 10), at, JSON.stringify(snap));
      await astekzStore.tried(at, null);
      lastGoodAt = now;
      retryNotBefore = 0;
      // The read stands whatever comes of this: the next one catches up with what was not written.
      if ((process.env.ASTEKZ_CALLS ?? "on").toLowerCase() !== "off") unsettled = await followAstekz(snap, kept).catch((err) => (console.error(`[astekz] calls: ${String(err?.message ?? err).slice(0, 240)}`), true));
      return { ok: true, error: null };
    } catch (err: any) {
      const error = String(err?.message ?? err).slice(0, 240);
      console.error(`[astekz] ${error}`);
      await astekzStore.tried(at, error).catch(() => {});
      retryNotBefore = now + RETRY_MS;
      return { ok: false, error };
    } finally {
      reading = null;
      notifyAll("sigil");
    }
  })();
  return reading;
}

/** The clock's tick: a read once the last good one is an hour old, and not within the hour of a failed attempt. */
export async function astekzTick(now = Date.now()): Promise<boolean> {
  if (!astekzEnabled() || reading) return false;
  const due = (at: number) => now - at >= (unsettled ? Math.min(AGAIN_MS, everyMs()) : everyMs());
  if (!due(lastGoodAt) || now < retryNotBefore) return false;
  const days = await astekzStore.all(1);
  const stored = days[0] ? new Date(days[0].at).getTime() : 0;
  if (Number.isFinite(stored) && stored > lastGoodAt) lastGoodAt = stored;
  if (!due(lastGoodAt)) return false;
  const status = await astekzStore.status();
  if (status?.error && now - new Date(status.triedAt).getTime() < RETRY_MS) return void (retryNotBefore = new Date(status.triedAt).getTime() + RETRY_MS), false;
  void refreshAstekz(now);
  return true;
}

export async function astekzState(now = Date.now()) {
  const rows = await astekzStore.all();
  const days = rows
    .map((r) => {
      try {
        return { day: r.day, snap: JSON.parse(r.body) as AstekzSnapshot };
      } catch {
        return null;
      }
    })
    .filter((d): d is { day: string; snap: AstekzSnapshot } => !!d);
  const latest = days[days.length - 1] ?? null;
  const status = await astekzStore.status();
  return {
    enabled: astekzEnabled(),
    page: ASTEKZ_PAGE,
    latest: latest ? { day: latest.day, ...latest.snap } : null,
    history: days.map((d) => ({ date: d.day, valueUsd: d.snap.totalUsd, progressPct: d.snap.progressPct, pnlPct: d.snap.pnlPct, cashPct: d.snap.cashPct })),
    changes: astekzChanges(days),
    /** The last attempt, when it failed: what is shown is then older than it should be. */
    failed: status?.error ? { at: status.triedAt, error: status.error } : null,
    reading: !!reading,
    stale: latest ? now - new Date(latest.snap.at).getTime() > 36 * 3600_000 : false,
  };
}

export function registerAstekzRoutes(app: Express): void {
  app.use("/api/astekz", adminOnly);
  app.get("/api/astekz", async (_req: Request, res: Response) => {
    // The page being opened is as good a moment as the clock's: a read that is due is started.
    await astekzTick().catch(() => false);
    res.json(await astekzState());
  });
  /** Read it again now, whatever today already has. Answered when the read is done. */
  app.post("/api/astekz/refresh", async (_req: Request, res: Response) => {
    if (!astekzEnabled()) return res.status(400).json({ message: "The Astekz read is switched off on the server." });
    const r = await refreshAstekz();
    if (!r.ok) return res.status(502).json({ message: `The read failed: ${r.error}` });
    res.json(await astekzState());
  });
}
