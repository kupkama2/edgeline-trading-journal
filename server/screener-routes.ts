/**
 * The screener's routes: the latest run for the table, lines for the
 * chart, a coin for the drawer, the settings, a refresh, and the news a
 * click asks for. Everything but the cron hook sits behind the login
 * (registerRoutes runs after the /api guard); the cron hook is registered
 * in index.ts ahead of the guard and takes its own token instead.
 *
 * The run and the series are served from memory (server/screener.ts
 * keeps them); the only query a page view makes is for the settings.
 */
import type { Express, Request, Response, NextFunction } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import {
  COOLDOWN_MS,
  latestScreenerRun,
  measuredSeries,
  refreshAllowed,
  runScreener,
  saveScreenerSettings,
  screenerSettings,
  screenerStatus,
  storedSeries,
  pinCoin,
  scanCoin,
  unpinCoin,
  type ScreenerRun,
} from "./screener";
import { screenerStore } from "./storage";
import { blockCandles, CHART_SPANS, CHART_WINDOW_MS, exitPlan, NOT_AN_ALT, ratioSeries, readScreenerSettings, rebasedLine, TF_SPEC, TIMEFRAMES, type ScreenerSettings, type Timeframe } from "@shared/screener";

const fmtUsd = (x: number | null | undefined) => {
  if (x == null || !Number.isFinite(x)) return "—";
  const a = Math.abs(x);
  return a >= 1e9 ? `$${(x / 1e9).toFixed(1)}B` : a >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(x / 1e3).toFixed(0)}K` : `$${x.toFixed(0)}`;
};

const tfParam = (v: unknown): Timeframe => (TIMEFRAMES.includes(v as Timeframe) ? (v as Timeframe) : "4h");
const COIN = /^[A-Za-z0-9:_-]{1,24}$/;

/**
 * What a demo visitor may read of the screener: the owner's latest run and
 * what was stored with it. Only reads that answer from the database — the
 * table, the chart's lines, a coin's stored candles, the AI summary and the
 * two track records. Nothing that asks the venue (the one-market scan, the
 * search's lookup), nothing that starts a run, and nothing that writes.
 */
const DEMO_READS = /^\/(status|settings|series|bias|ai|ai\/track|track|coin\/[A-Za-z0-9:_%-]{1,40})?\/?$/;

/** The owner passes; a demo visitor passes for the reads above; to everyone else the screener is not there. */
export function screenerGate(req: Request, res: Response, next: NextFunction): void {
  if (req.account?.isOwner === true) return next();
  if ((req as any).session?.demo === true && req.method === "GET" && DEMO_READS.test(req.path)) return next();
  res.status(404).json({ message: "Not found" });
}

/**
 * The settings as the asker may see them. A demo visitor shares the owner's
 * run, which is the point of the demo, but not what the owner risks a trade
 * or which coins they have pinned: those read as the defaults.
 */
async function settingsFor(req: Request) {
  const mine = await screenerSettings();
  if ((req as any).session?.demo !== true) return mine;
  const plain = readScreenerSettings({});
  return { ...mine, riskDollars: plain.riskDollars, pinned: plain.pinned };
}

/** A run as the asker may see it: it keeps the settings it was made with and marks the pinned coins, and those are the owner's. */
function runFor(req: Request, run: ScreenerRun | null, settings: ScreenerSettings): ScreenerRun | null {
  if (!run || (req as any).session?.demo !== true) return run;
  return { ...run, settings: { ...run.settings, riskDollars: settings.riskDollars, pinned: settings.pinned }, rows: run.rows.map(({ pinned: _owner, ...row }) => row) };
}

export function registerScreenerRoutes(app: Express): void {
  // The owner's tool: to anyone else none of this exists. The cron hook is registered earlier, with its own token.
  app.use("/api/screener", screenerGate);
  /** The latest run, the settings and whether a refresh may be asked for. */
  app.get("/api/screener", async (req, res) => {
    const [run, settings] = await Promise.all([latestScreenerRun(), settingsFor(req)]);
    res.json({ run: runFor(req, run, settings), settings, status: screenerStatus(run?.at), cooldownMs: COOLDOWN_MS });
  });

  /** The AI's latest read of a run, and whether another may be asked for. */
  app.get("/api/screener/ai", async (_req, res) => {
    const { latestAiRead, aiStatus } = await import("./screener-ai");
    res.json({ latest: await latestAiRead(), status: aiStatus() });
  });

  /** How the read's calls did: each priced at 4 hours, a day, three days and now, and the summary per stance. */
  app.get("/api/screener/ai/track", async (_req, res) => {
    const { aiTrackRecord } = await import("./screener-ai");
    res.json(await aiTrackRecord());
  });

  /** How the screener's own flags did against BTC a day, three days and a week on. */
  app.get("/api/screener/track", async (_req, res) => {
    const { flagTrackRecord } = await import("./screener");
    res.json(await flagTrackRecord());
  });

  /** Ask for a read of the latest run now: at most every half hour, and answered at once — the page hears "screener" when it lands. It reads the run there is and starts none: its age goes with it. */
  app.post("/api/screener/ai", async (_req, res) => {
    const { analyzeRun, aiStatus, AI_COOLDOWN_MS } = await import("./screener-ai");
    const st = aiStatus();
    if (!st.enabled) return res.status(400).json({ message: "No ANTHROPIC_API_KEY on the server." });
    if (st.running) return res.status(429).json({ message: "A read is already on." });
    if (st.nextAllowedAt && Date.now() < new Date(st.nextAllowedAt).getTime()) return res.status(429).json({ message: `Asked less than ${AI_COOLDOWN_MS / 60_000} minutes ago.`, retryAt: st.nextAllowedAt });
    const run = await latestScreenerRun();
    if (!run) return res.status(409).json({ message: "No run yet; update the screener first." });
    void analyzeRun(run);
    res.json({ started: true });
  });

  /** Just the status, for the progress line while a run is on: no query, a few hundred bytes. */
  app.get("/api/screener/status", async (_req, res) => {
    const run = await latestScreenerRun();
    res.json(screenerStatus(run?.at));
  });

  /** An update now, the only thing that starts a run: crypto, or every market when asked. Answers at once; the page hears "screener" when it lands. */
  app.post("/api/screener/run", async (req, res) => {
    const body = z.object({ markets: z.enum(["crypto", "all"]).default("crypto") }).safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json({ message: "Which markets: crypto or all?" });
    const run = await latestScreenerRun();
    const allowed = refreshAllowed(run?.at);
    if (!allowed.ok) {
      return res.status(429).json({ message: allowed.retryAt ? "Updated less than five minutes ago." : "A run is on.", retryAt: allowed.retryAt, status: screenerStatus(run?.at) });
    }
    runScreener({ force: true, markets: body.data.markets }).catch(() => {});
    res.json({ started: true, status: screenerStatus(run?.at) });
  });

  app.get("/api/screener/settings", async (req, res) => res.json(await settingsFor(req)));
  app.put("/api/screener/settings", async (req, res) => {
    const body = z.object({ minVolume: z.number().optional(), rvolMin: z.number().optional(), stopLookback: z.number().optional(), riskDollars: z.number().optional(), oiJumpMin: z.number().optional(), minVolumeBooks: z.number().optional(), liqMap: z.boolean().optional() }).strict().safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Invalid settings", issues: body.error.issues });
    res.json(await saveScreenerSettings(body.data));
  });

  /** The day's bias for BTC, the stock indices and the metals: read from stored daily candles, so a demo visitor may see it too. */
  app.get("/api/screener/bias", async (req, res) => {
    const { biasBoard } = await import("./screener-bias");
    // Someone is looking at the panel: its few daily reads wait beside the charts, not behind a run.
    res.json(await biasBoard({ askVenue: (req as any).session?.demo !== true, lane: "beside" }));
  });

  /** The lines: each coin's RS ratio rebased to 0% at the window's start, on the timeframe's base series as measured. */
  app.get("/api/screener/series", async (req, res) => {
    const tf = tfParam(req.query.tf);
    const coins = String(req.query.coins ?? "")
      .split(",")
      .map((c) => c.trim())
      .filter((c) => COIN.test(c) && c !== "BTC")
      .slice(0, 40);
    // The chart's own span, when one is picked: what it shows, on the hourly bars. The table keeps the timeframe.
    const span = CHART_SPANS.find((x) => x.id === req.query.span) ?? null;
    const base = span ? "1h" : TF_SPEC[tf].base;
    const windowMs = span ? span.ms : CHART_WINDOW_MS[tf];
    const run = await latestScreenerRun();
    const to = run?.barsTo ?? Date.now();
    const btc = measuredSeries(await storedSeries("BTC"), to);
    const now = Math.max(0, ...btc[base].map((c) => c.t));
    const lines: Record<string, { t: number; pct: number }[]> = {};
    // Each line against what its row was measured against: a stock's against the index, not BTC.
    const yards = new Map<string, ReturnType<typeof measuredSeries>>([["BTC", btc]]);
    const yardOf = async (name: string) => {
      if (!yards.has(name)) yards.set(name, measuredSeries(await storedSeries(name), to));
      const y = yards.get(name)!;
      return y[base].length ? y : btc;
    };
    for (const coin of coins) {
      const alt = measuredSeries(await storedSeries(coin), to);
      if (alt[base].length === 0) continue;
      const yard = await yardOf(run?.rows.find((r) => r.coin === coin)?.benchmark ?? "BTC");
      lines[coin] = rebasedLine(ratioSeries(alt[base], yard[base]), windowMs, now);
    }
    res.json({ tf, span: span?.id ?? null, now, lines });
  });

  /** Why a coin is or is not in the table: typed into the search box and found nowhere. */
  app.get("/api/screener/lookup/:coin", async (req, res) => {
    const asked = String(req.params.coin).trim();
    if (!COIN.test(asked)) return res.status(400).json({ message: "No such coin" });
    const [run, settings, snap] = await Promise.all([latestScreenerRun(), screenerSettings(), screenerStore.latestSnapshot()]);
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const row = run?.rows.find((r) => same(r.coin, asked)) ?? null;
    if (row) return res.json({ asked, coin: row.coin, where: "table", reason: row.error ? `In the table, but its last read failed: ${row.error}` : "In the table." });
    if (NOT_AN_ALT.test(asked)) return res.json({ asked, coin: asked.toUpperCase(), where: "excluded", reason: "BTC and the dollar-pegged coins are not alts; the screener measures the rest against BTC." });
    const listed = snap?.coins.find((c) => same(c.coin, asked)) ?? null;
    if (listed) {
      // A builder book's market has its own, lower line.
      const line = listed.coin.includes(":") ? settings.minVolumeBooks : settings.minVolume;
      const under = (listed.volume ?? 0) < line;
      const pinned = settings.pinned.includes(listed.coin);
      return res.json({
        asked,
        coin: listed.coin,
        where: under ? "under-volume" : "not-read",
        volume: listed.volume,
        minVolume: settings.minVolume,
        pinned,
        canPin: !pinned,
        reason: pinned
          ? `Pinned: it can go on the chart now, and every ${listed.coin.includes(":") ? "All markets update" : "update"} reads it from the next one on, whatever its volume.`
          : under
            ? `Listed on Hyperliquid, but its 24h volume at the last run was ${fmtUsd(listed.volume)}, under the ${fmtUsd(line)} line. Add it to the chart to compare it anyway; it is read in every ${listed.coin.includes(":") ? "All markets update" : "update"} from then on.`
            : `Listed on Hyperliquid with ${fmtUsd(listed.volume)} of 24h volume, but not in the last run — it was listed after the run started, or was delisted. Add it to the chart, or update.`,
      });
    }
    return res.json({
      asked,
      coin: null,
      where: "not-listed",
      reason: asked.includes(":")
        ? "Stocks and the other markets are read when All markets is updated. Scan one market reads it now."
        : snap
        ? `Not on Hyperliquid's perp list at the last look (${new Date(snap.at).toISOString().slice(0, 16).replace("T", " ")}Z). Tokens often trade under another name — Lighter is LIT.`
        : "No run yet; update first.",
    });
  });

  /** Pin a coin found by the search: its candles read now, and read in every run whatever its volume. */
  app.post("/api/screener/pin/:coin", async (req, res) => {
    const coin = String(req.params.coin).trim();
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    try {
      res.json(await pinCoin(coin));
    } catch (err: any) {
      res.status(err?.status ?? 502).json({ message: String(err?.message ?? err).slice(0, 200) });
    }
  });
  app.delete("/api/screener/pin/:coin", async (req, res) => {
    const coin = String(req.params.coin).trim();
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    res.json(await unpinCoin(coin));
  });

  /** Any listed coin on every timeframe: the run's row, or measured now for one the run did not read. */
  app.get("/api/screener/scan/:coin", async (req, res) => {
    const coin = String(req.params.coin).trim();
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    try {
      res.json(await scanCoin(coin));
    } catch (err: any) {
      res.status(err?.status ?? 502).json({ message: String(err?.message ?? err).slice(0, 200) });
    }
  });

  /** One coin for the drawer: price and ratio on the timeframe, volume, the exit plan, the arithmetic, and the funding/OI history. */
  /**
   * The coin's signals in a few lines, written by a model: what the drawer
   * opens on. The owner's only (the demo's reads do not reach it), since
   * every first look at a coin in a run is a request that costs.
   */
  app.get("/api/screener/coin/:coin/summary", async (req, res) => {
    const coin = String(req.params.coin);
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    const run = await latestScreenerRun();
    const row = run?.rows.find((r) => r.coin === coin && !r.error);
    if (!run || !row) return res.status(404).json({ message: "That coin is not in the latest run." });
    try {
      const { summarizeCoin } = await import("./screener-ai");
      res.json(await summarizeCoin(run, row));
    } catch (err: any) {
      const message = String(err?.message ?? err);
      res.status(/No ANTHROPIC_API_KEY/.test(message) ? 400 : 502).json({ message: /authentication_error|invalid x-api-key|\b401\b/i.test(message) ? "Anthropic refused the server's API key." : message.slice(0, 200) });
    }
  });

  app.get("/api/screener/coin/:coin", async (req, res) => {
    const coin = String(req.params.coin);
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    const tf = tfParam(req.query.tf);
    const [latest, settings, altStored] = await Promise.all([latestScreenerRun(), settingsFor(req), storedSeries(coin)]);
    const run = runFor(req, latest, settings);
    const to = run?.barsTo ?? Date.now();
    const alt = measuredSeries(altStored, to);
    const row = run?.rows.find((r) => r.coin === coin) ?? null;
    // The ratio is against what the row was measured against: BTC, or for a stock the index the run used.
    const benchmark = row?.benchmark ?? "BTC";
    const btc = measuredSeries(await storedSeries(benchmark), to);
    const base = TF_SPEC[tf].base;
    const L = TF_SPEC[tf].bars;
    const ratio = ratioSeries(alt[base], btc[base]);
    // Blocks counted back from the last bar, like the metrics: the newest block ends on the newest bar.
    const blocks: { t: number; r: number; v: number }[] = [];
    for (let end = ratio.length - 1; end - L + 1 >= 0; end -= L) {
      const b = ratio.slice(end - L + 1, end + 1);
      blocks.push({ t: b[0].t, r: b[b.length - 1].r, v: b.reduce((s, x) => s + x.v, 0) });
    }
    blocks.reverse();
    const metrics = row?.tf[tf] ?? { rs: null, accel: null, breakout: null, rvol: null, breakoutLevel: null };
    const mark = row?.mark ?? alt[base][alt[base].length - 1]?.c ?? null;
    const plan = exitPlan(alt[base], tf, mark, metrics, ratio[ratio.length - 1]?.r ?? null, settings);
    // The arithmetic behind the timeframe's RS change, so it can be checked against the candles by hand.
    const nowI = ratio.length - 1;
    const thenI = nowI - L;
    const closeAt = (series: typeof alt, t: number) => series[base].find((c) => c.t === t)?.c ?? null;
    const audit =
      nowI >= 0 && thenI >= 0
        ? {
            tf,
            lookbackBars: L,
            base,
            now: { t: ratio[nowI].t, alt: closeAt(alt, ratio[nowI].t), btc: closeAt(btc, ratio[nowI].t), ratio: ratio[nowI].r },
            then: { t: ratio[thenI].t, alt: closeAt(alt, ratio[thenI].t), btc: closeAt(btc, ratio[thenI].t), ratio: ratio[thenI].r },
            rs: ratio[nowI].r / ratio[thenI].r - 1,
          }
        : null;
    const since = new Date(Date.now() - 60 * 86400_000).toISOString();
    res.json({
      coin,
      tf,
      barsTo: to,
      benchmark,
      row,
      mark,
      stopLookback: settings.stopLookback,
      price: blockCandles(alt[base], tf),
      ratio: blocks,
      plan,
      audit,
      snapshots: await screenerStore.snapshotsFor(coin, since),
    });
  });

  /** The news, only when asked: links always; a read with web search when a key is set, remembered an hour per ticker. */
  app.post("/api/screener/news/:coin", async (req: Request, res: Response) => {
    const coin = String(req.params.coin);
    if (!COIN.test(coin)) return res.status(400).json({ message: "No such coin" });
    const ticker = coin.replace(/^k/, "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    const links = [
      { label: "CoinGecko", url: `https://www.coingecko.com/en/search?query=${encodeURIComponent(ticker)}` },
      { label: `X: $${ticker}`, url: `https://x.com/search?q=${encodeURIComponent("$" + ticker)}&f=live` },
      { label: "Unlocks (DefiLlama)", url: "https://defillama.com/unlocks" },
    ];
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) return res.json({ coin, links, summary: null, sources: [], reason: "No ANTHROPIC_API_KEY on the server." });
    const hit = newsCache.get(ticker);
    if (hit && Date.now() - hit.at < NEWS_TTL_MS) return res.json({ coin, links, ...hit.out, cached: true });
    try {
      const out = await newsRead(key, ticker);
      newsCache.set(ticker, { at: Date.now(), out });
      // Keyed by whatever was typed: the oldest go past a few dozen.
      while (newsCache.size > 50) newsCache.delete(newsCache.keys().next().value as string);
      res.json({ coin, links, ...out });
    } catch (err: any) {
      res.json({ coin, links, summary: null, sources: [], reason: String(err?.message ?? err).slice(0, 200) });
    }
  });
}

/* ------------------------------- the news read ------------------------------- */

let client: Anthropic | undefined;
const NEWS_TTL_MS = 60 * 60_000;
const newsCache = new Map<string, { at: number; out: Awaited<ReturnType<typeof newsRead>> }>();

/** Three bullets on the last seven days and any unlock ahead, with the pages they came from. */
async function newsRead(apiKey: string, ticker: string): Promise<{ summary: string[]; sources: { url: string; title: string | null }[]; reason: null }> {
  if (!client) client = new Anthropic({ apiKey });
  const today = new Date().toISOString().slice(0, 10);
  const res = await client.messages.create({
    model: "claude-opus-5",
    max_tokens: 2048,
    tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
    messages: [
      {
        role: "user",
        content: `Today is ${today}. Search the web for news about the crypto token "${ticker}" from the last 7 days, and for any upcoming token unlock or emission event for it. Then answer with exactly three bullet points, each one sentence, plain text, no headings: the most important news of the week, the second most important, and any upcoming unlock (date and size) or "No unlock found". Say nothing you did not find.`,
      },
    ],
  });
  // The answer is the text after the last search result: before it comes a line saying it will search. And the
  // text arrives in pieces, one per cited span, which belong together: joined with newlines, a bullet was cut in
  // two at every citation and the first three "lines" were the preamble and two halves of one bullet.
  const lastResult = res.content.map((b) => b.type as string).lastIndexOf("web_search_tool_result");
  const text = res.content
    .slice(lastResult + 1)
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  const sources = new Map<string, string | null>();
  for (const b of res.content) {
    if (b.type !== "text") continue;
    for (const c of (b as any).citations ?? []) {
      if (c?.type === "web_search_result_location" && typeof c.url === "string" && /^https?:\/\//i.test(c.url)) sources.set(c.url, typeof c.title === "string" ? c.title.slice(0, 120) : null);
    }
  }
  const summary = text
    .split(/\n+/)
    .map((l) => l.replace(/^\s*[-•*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 3);
  return { summary, sources: Array.from(sources, ([url, title]) => ({ url, title })), reason: null };
}
