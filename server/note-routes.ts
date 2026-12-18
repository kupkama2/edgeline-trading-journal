/** What the AI reads: screenshots into trades, and the notes and rationale behind them. */
import type { Express } from "express";
import { loggableError } from "./errors";
import { store } from "./request-store";
import { normalizeSetupRead } from "@shared/setup-read";
import {
  parseScreenshotSchema,
  analyzeRationaleSchema,
  readCloseSchema,
} from "@shared/schema";
import { normalizeCloseRead } from "@shared/close-read";
import { HIGHLIGHT_TAXONOMY } from "@shared/highlights";
import {
  FILL_LOG_PROMPT,
  HISTORY_PROMPT,
  POSITIONS_PROMPT,
  ordersPrompt,
  RATIONALE_PROMPT,
  SETUP_PROMPT,
  outcomePrompt,
  closeCardPrompt,
} from "./prompts";
import { readPositionsTable } from "@shared/positions-read";
import { costly, closeNotePrompt, extractJson, callLLM, readNoteOf, readStaleNotes } from "./llm";

function splitDataUrl(image: string): { mediaType: string; data: string } {
  const m = /^data:([^;]+);base64,([\s\S]*)$/.exec(image.trim());
  if (m) return { mediaType: m[1], data: m[2] };
  return { mediaType: "image/png", data: image.trim() };
}

export function registerNoteRoutes(app: Express): void {
  app.post("/api/parse-screenshot", async (req, res) => {
    if (costly(req, res)) return;
    const parsed = parseScreenshotSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid request", issues: parsed.error.issues });

    const { image, kind, context } = parsed.data;
    const { mediaType, data } = splitDataUrl(image);

    try {
      const prompt =
        kind === "setup"
          ? SETUP_PROMPT
          : kind === "orders"
            ? ordersPrompt(context ?? {})
            : kind === "close"
              ? closeCardPrompt(context ?? {})
              : kind === "fills"
                ? FILL_LOG_PROMPT
                : kind === "history"
                  ? HISTORY_PROMPT
                  : kind === "positions"
                    ? POSITIONS_PROMPT
                    : outcomePrompt(context ?? {});
      const text = await callLLM(prompt, { mediaType, data });
      const json = extractJson(text);

      if (kind === "orders") {
        // Drop rows the model couldn't read the essentials of rather than
        // surfacing half-rows the user then has to spot and delete.
        const rows = Array.isArray(json?.orders) ? json.orders : [];
        const usable = rows
          .filter(
            (o: any) =>
              o &&
              typeof o.entryPrice === "number" &&
              (o.direction === "long" || o.direction === "short"),
          )
          .map((o: any) => ({
            ...o,
            // Deliberately NOT normalised: /api/trades/import derives pointValue
            // from the ticker as written, and "MNQU6" folded to "NQ" here would
            // price a micro at $20 a point instead of $2. Roll-up happens on
            // commit, where the raw string is still available.
            symbol: o.symbol ? String(o.symbol).trim().toUpperCase() : null,
            sizeUnit: o.sizeUnit === "quote" ? "quote" : "base",
          }));
        return res.json({
          ok: true,
          kind,
          result: {
            orders: usable,
            skipped: rows.length - usable.length,
            // A Positions tab handed to the orders reader: the dialog
            // re-reads it with the positions reader instead.
            isPositionsTab: json?.isPositionsTab === true,
          },
        });
      }

      if (kind === "positions") {
        const rows = Array.isArray(json?.positions) ? json.positions : [];
        const positions = readPositionsTable(json);
        return res.json({ ok: true, kind, result: { positions, skipped: rows.length - positions.length } });
      }

      if (kind === "fills") {
        /*
         * Rows only — which trades they add up to is a question about the
         * running position, not about any row, and it is answered in shared
         * code where it can be tested. A row missing any of side, quantity,
         * price or time is dropped rather than passed on: the walk counts a
         * position through every row in turn, so one bad row does not produce
         * one bad trade, it produces a different set of trades from there on.
         */
        const rows = Array.isArray(json?.fills) ? json.fills : [];
        const num = (v: any) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        const usable = rows
          .filter((f: any) => {
            if (!f || !f.symbol || typeof f.time !== "string") return false;
            if (f.side !== "buy" && f.side !== "sell") return false;
            if (!(num(f.qty) ?? 0)) return false;
            const filled = f.status !== "cancelled" && f.status !== "working" && f.status !== "other";
            /*
             * A filled row is only usable with the price it traded at. A row
             * that did not fill is usable with a LEVEL instead — that is the
             * whole point of keeping it, since a cancelled take profit is the
             * only record of the target the trader set.
             */
            return filled ? (num(f.price) ?? 0) > 0 : num(f.limitPrice) != null || num(f.stopPrice) != null;
          })
          .map((f: any) => ({
            symbol: String(f.symbol).trim().toUpperCase(),
            side: f.side,
            kind: f.kind ? String(f.kind) : null,
            qty: f.qty,
            price: num(f.price) ?? 0,
            time: String(f.time),
            stopPrice: num(f.stopPrice),
            limitPrice: num(f.limitPrice),
            status:
              f.status === "cancelled" || f.status === "working" || f.status === "other"
                ? f.status
                : "filled",
          }));
        return res.json({
          ok: true,
          kind,
          result: {
            // The model's own verdict on what the screenshot is, carried
            // through rather than re-derived from whether any rows survived.
            // An execution log where every row was unreadable is still an
            // execution log, and falling back to the resting-orders reader
            // there would answer a question nobody asked.
            isExecutionLog: json?.isExecutionLog === true,
            fills: usable,
            skipped: rows.length - usable.length,
          },
        });
      }

      if (kind === "setup") {
        /*
         * The symbol is deliberately NOT rolled up here. The contract as
         * written ("MNQU6") is what tells a micro apart from an e-mini — $2 a
         * point versus $20 — and the point value is derived from it when the
         * trade is saved. Everything else is made safe to apply in shared
         * code, where the rules are tested: see shared/setup-read.ts.
         */
        return res.json({ ok: true, kind, result: normalizeSetupRead(json) });
      }
      res.json({ ok: true, kind, result: json });
    } catch (err: any) {
      console.error("parse-screenshot failed:", err?.message || err);
      res.status(502).json({
        ok: false,
        message:
          "Could not read that screenshot automatically. Enter the values manually.",
        detail: String(err?.message || err),
      });
    }
  });

  app.post("/api/analyze-rationale", async (req, res) => {
    if (costly(req, res)) return;
    const parsed = analyzeRationaleSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid request", issues: parsed.error.issues });

    try {
      const prompt = RATIONALE_PROMPT.replace("{{TEXT}}", parsed.data.text.slice(0, 500));
      const text = await callLLM(prompt);
      const json = extractJson(text);
      const tags = Array.isArray(json.tags) ? json.tags.filter((t: any) => typeof t === "string") : [];
      res.json({ ok: true, tags });
    } catch (err: any) {
      console.error("analyze-rationale failed:", err?.message || err);
      res.status(502).json({ ok: false, tags: [], message: "Could not analyze that comment." });
    }
  });

  app.post("/api/trades/:id/read-note", async (req, res) => {
    if (costly(req, res)) return;
    const t = await store(req).getTrade(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Trade not found" });
    // Asked by name, it reads even an unchanged note: that is what the button is for.
    // But not an open trade's: that note is still being written.
    if (!t.notes?.trim() || t.status !== "closed") return res.json({ ok: true, read: null, trade: t });
    try {
      const out = await readNoteOf(req, t, await store(req).listMistakeTags());
      res.json({ ok: true, ...out });
    } catch (err) {
      console.error("read-note failed:", loggableError(err));
      res.status(502).json({ ok: false, message: "Could not read that note. It is saved either way." });
    }
  });

  app.post("/api/notes/read", async (req, res) => {
    // Each note read is counted against the day as it is read (readStaleNotes).
    if (costly(req, res, { peek: true })) return;
    const from = typeof req.body?.from === "string" ? req.body.from : null;
    const to = typeof req.body?.to === "string" ? req.body.to : null;
    res.json({ ok: true, ...(await readStaleNotes(req, from && to ? { from, to } : undefined)) });
  });

  app.post("/api/read-close", async (req, res) => {
    if (costly(req, res)) return;
    const parsed = readCloseSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid request", issues: parsed.error.issues });
    const { text, context } = parsed.data;
    try {
      const demons = await store(req).listMistakeTags();
      const extra = context.highlights ?? [];
      const prompt = closeNotePrompt(
        text,
        context,
        demons.map((d) => d.name),
        Array.from(new Set([...HIGHLIGHT_TAXONOMY, ...extra])),
      );
      const json = extractJson(await callLLM(prompt));
      res.json({ ok: true, read: normalizeCloseRead(json, demons, extra) });
    } catch (err: any) {
      console.error("read-close failed:", err?.message || err);
      res.status(502).json({ ok: false, message: "Could not read that note." });
    }
  });
}
