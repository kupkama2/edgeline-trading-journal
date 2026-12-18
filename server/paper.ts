/**
 * Prices for the paper account (shared/paper.ts): the bars and the live price of a fixed handful of markets.
 *
 * Reads only, for anyone signed in, a demo visitor included. The account itself is kept in the visitor's
 * browser: there is nothing here to write to. Because a stranger may ask, the market and the timeframe are
 * each one of a short list, the window is always the same number of bars to now, and the bars come from the
 * series the server already keeps in memory for its charts (server/bar-store.ts), which asks the venue no
 * more often than a timeframe is worth however many visitors are polling.
 */
import type { Express } from "express";
import { PAPER_BARS, PAPER_MARKETS, PAPER_TFS, PAPER_TF_MS, type PaperMarket, type PaperTf } from "@shared/paper";
import { readCandlesAt } from "./candles";
import { fetchAllMids } from "./hyperliquid";

/** The live prices are asked for at most this often, whoever asks. */
const MARKS_MS = 3_000;
let marks: { at: number; read: Promise<Record<string, number>> } | null = null;

function paperMarks(now = Date.now()): Promise<Record<string, number>> {
  if (marks && now - marks.at < MARKS_MS) return marks.read;
  const read = fetchAllMids().then((all) => {
    const out: Record<string, number> = {};
    for (const m of PAPER_MARKETS) if (Number.isFinite(all[m]) && all[m] > 0) out[m] = all[m];
    return out;
  });
  marks = { at: now, read };
  // A read that failed is not kept for the next asker.
  read.catch(() => {
    if (marks?.read === read) marks = null;
  });
  return read;
}

export function registerPaperRoutes(app: Express): void {
  /** One market's last bars to now, on one timeframe. */
  app.get("/api/paper/candles", async (req, res) => {
    const market = String(req.query.market ?? "") as PaperMarket;
    const tf = String(req.query.tf ?? "") as PaperTf;
    if (!PAPER_MARKETS.includes(market) || !PAPER_TFS.includes(tf)) return res.status(400).json({ message: "Not a paper market" });
    const now = Date.now();
    const barMs = PAPER_TF_MS[tf];
    try {
      // The bar boundary, so every asker cuts the same window from the kept series.
      const from = Math.floor(now / barMs) * barMs - (PAPER_BARS - 1) * barMs;
      const read = await readCandlesAt({ symbol: market, market: "futures", venue: "hyperliquid" }, tf, from, now, PAPER_BARS + 1, true, true);
      res.json({ market, tf, barMs, at: now, candles: read.candles.map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c })) });
    } catch (err: any) {
      res.status(502).json({ message: `No prices for ${market} right now`, detail: String(err?.message ?? err).slice(0, 120) });
    }
  });

  /** The live price of each paper market. */
  app.get("/api/paper/marks", async (_req, res) => {
    try {
      res.json({ at: Date.now(), marks: await paperMarks() });
    } catch (err: any) {
      res.status(502).json({ message: "No live prices right now", detail: String(err?.message ?? err).slice(0, 120) });
    }
  });
}
