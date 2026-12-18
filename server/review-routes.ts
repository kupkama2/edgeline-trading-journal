/** Looking back: chapters, weekly reviews and insights, daily notes and the debrief. */
import type { Express } from "express";
import { readPlan } from "./plan-read";
import { loggableError } from "./errors";
import { store } from "./request-store";
import { freshStartRefusal } from "@shared/chapters";
import { debriefTrades, normalizeDebrief } from "@shared/debrief";
import {
  insertWeeklyReviewSchema,
  upsertDailyNoteSchema,
  insertChapterSchema,
  debriefRequestSchema,
  updateChapterSchema,
} from "@shared/schema";
import { HIGHLIGHT_TAXONOMY } from "@shared/highlights";
import {
  debriefPrompt,
  WEEKLY_INSIGHTS_PROMPT,
} from "./prompts";
import {
  buildInsightsBundle,
  startOfWeek,
  weekStartKey,
} from "@shared/weekly-insights";
import { statTradesOf } from "@shared/pair-pnl";
import { costly, dailyLimitMessage, overDailyLimit, extractJson, callLLM, readStaleNotes } from "./llm";

const INSIGHTS_TOKENS = 3000;

export function registerReviewRoutes(app: Express): void {
  /*
   * A fresh start is a row, not a deletion — see shared/chapters.ts. The
   * trades are not touched here or anywhere: which chapter a trade is in is
   * worked out from its entry time wherever the trades are shown.
   */
  app.get("/api/chapters", async (req, res) => {
    res.json(await store(req).listChapters());
  });

  app.post("/api/chapters", async (req, res) => {
    const parsed = insertChapterSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid fresh start", issues: parsed.error.issues });
    const startedAt = parsed.data.startedAt ?? new Date().toISOString();
    const refusal = freshStartRefusal(startedAt);
    if (refusal) return res.status(400).json({ message: refusal });
    res.status(201).json(await store(req).createChapter({ ...parsed.data, startedAt: new Date(startedAt).toISOString() }));
  });

  app.patch("/api/chapters/:id", async (req, res) => {
    const parsed = updateChapterSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid fresh start", issues: parsed.error.issues });
    const patch = { ...parsed.data };
    if (patch.startedAt !== undefined) {
      const refusal = freshStartRefusal(patch.startedAt);
      if (refusal) return res.status(400).json({ message: refusal });
      patch.startedAt = new Date(patch.startedAt).toISOString();
    }
    const row = await store(req).updateChapter(Number(req.params.id), patch);
    if (!row) return res.status(404).json({ message: "No such fresh start" });
    res.json(row);
  });

  app.delete("/api/chapters/:id", async (req, res) => {
    await store(req).deleteChapter(Number(req.params.id));
    res.status(204).end();
  });

  app.get("/api/weekly-reviews", async (req, res) => {
    res.json(await store(req).listWeeklyReviews());
  });

  /**
   * Generate (or return) the week's insights.
   *
   * The bundle is rebuilt server-side from stored trades rather than accepted
   * from the client — the analysis is only worth anything if it reflects the
   * record, not a payload someone assembled. Results are persisted per week so
   * this costs one model call a week rather than one per page load.
   */
  app.post("/api/weekly-insights", async (req, res) => {
    // The day's count is taken where the model is called: a week already read is answered from what was kept.
    if (costly(req, res, { peek: true })) return;
    const weekStartInput =
      typeof req.body?.weekStart === "string" ? req.body.weekStart : undefined;
    const force = req.body?.force === true;

    const weekDate = weekStartInput
      ? startOfWeek(new Date(`${weekStartInput}T00:00:00`))
      : startOfWeek();
    /*
     * The person's own week, when the browser says where it starts and ends.
     * This server's clock is UTC; theirs is not, and the review page files a
     * trade by THEIR Monday. Accepted only as a well-formed window of about
     * seven days (a DST week is an hour either way) on a yyyy-MM-dd key.
     */
    const from = typeof req.body?.from === "string" ? req.body.from : null;
    const to = typeof req.body?.to === "string" ? req.body.to : null;
    const span = from && to ? Date.parse(to) - Date.parse(from) : NaN;
    const window =
      weekStartInput && /^\d{4}-\d{2}-\d{2}$/.test(weekStartInput) && Math.abs(span - 7 * 86_400_000) <= 2 * 3_600_000
        ? { from: new Date(from!).toISOString(), to: new Date(to!).toISOString(), key: weekStartInput }
        : undefined;
    const key = window?.key ?? weekStartKey(weekDate);

    const existing = (await store(req).listWeeklyReviews()).find(
      (r) => r.weekStart === key,
    );
    if (existing?.insights && !force) {
      return res.json({ ok: true, cached: true, weekStart: key, insights: JSON.parse(existing.insights) });
    }

    /*
     * The week's notes first: anything written or changed since it was last
     * read is read now, so the grades and demons the insights count are the
     * ones the notes actually say. A failed read leaves the note as it was.
     */
    const weekFrom = window?.from ?? weekDate.toISOString();
    const weekTo = window?.to ?? new Date(weekDate.getTime() + 7 * 86_400_000).toISOString();
    const notesRead = await readStaleNotes(req, { from: weekFrom, to: weekTo }).catch(() => null);

    const [trades, tags, notes] = await Promise.all([
      store(req).listTrades(),
      store(req).listMistakeTags(),
      store(req).listDailyNotes(),
    ]);
    // A pair trade counts once.
    const bundle = buildInsightsBundle(statTradesOf(trades), tags, weekDate, notes, window);

    // Without any writing there is nothing for this to read — per-trade
    // reflections and end-of-day reviews both count. Saying so beats spending
    // a model call to produce a paraphrase of the stats.
    if (bundle.reflectionCount === 0 && bundle.dayNotes.length === 0) {
      return res.json({
        ok: false,
        weekStart: key,
        bundle,
        message:
          bundle.closedCount === 0
            ? "No closed trades this week yet."
            : "No notes on this week's trades. Write what you'd have done differently and this gets something to work with.",
      });
    }

    if (overDailyLimit(req)) return res.status(429).json({ message: dailyLimitMessage() });
    try {
      const text = await callLLM(
        WEEKLY_INSIGHTS_PROMPT.replace("{{BUNDLE}}", JSON.stringify(bundle, null, 1)),
        undefined,
        // Four sections of prose do not fit the one-line default.
        { maxTokens: INSIGHTS_TOKENS },
      );
      const insights = extractJson(text);

      await store(req).upsertWeeklyInsights(key, JSON.stringify(insights));
      res.json({ ok: true, cached: false, weekStart: key, bundle, insights, notesRead });
    } catch (err: any) {
      console.error("weekly-insights failed:", err?.message || err);
      res.status(502).json({
        ok: false,
        weekStart: key,
        bundle,
        message: "Could not generate insights right now.",
        detail: String(err?.message || err),
      });
    }
  });

  app.post("/api/weekly-reviews", async (req, res) => {
    const parsed = insertWeeklyReviewSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid review", issues: parsed.error.issues });
    res.status(201).json(await store(req).createWeeklyReview(parsed.data));
  });

  // The list is returned whole: notes are one text per day and the client
  // renders a calendar over them, so per-day fetches would just be N trips.
  app.get("/api/daily-notes", async (req, res) => {
    res.json(await store(req).listDailyNotes());
  });

  app.put("/api/daily-notes/:day", async (req, res) => {
    const day = req.params.day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
      return res.status(400).json({ message: "Day must be yyyy-MM-dd" });
    const parsed = upsertDailyNoteSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid note", issues: parsed.error.issues });
    res.json(await store(req).upsertDailyNote(day, parsed.data.body));
  });

  /** The day's plan read into positions to get into, out of, to watch, and general points; kept with the note. */
  app.post("/api/daily-notes/:day/read", async (req, res) => {
    const day = req.params.day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ message: "Day must be yyyy-MM-dd" });
    if (costly(req, res)) return;
    const note = (await store(req).listDailyNotes()).find((n) => n.day === day);
    if (!note) return res.status(404).json({ message: "No note for that day." });
    try {
      const read = await readPlan(note.body);
      await store(req).setDailyNoteParsed(day, note.body, JSON.stringify(read));
      res.json(read);
    } catch (err: any) {
      res.status(502).json({ message: `The plan could not be read: ${String(err?.message ?? err).slice(0, 160)}` });
    }
  });

  /*
   * A day talked through, split onto its trades. Reads only: what is written
   * is decided by the person on the page, which then saves through the
   * ordinary trade and daily-note routes. The trades are the caller's list
   * of the day's ids, checked against this account — a day's boundaries are
   * the person's local ones, which this server does not know.
   */
  app.post("/api/debrief", async (req, res) => {
    if (costly(req, res)) return;
    const parsed = debriefRequestSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid request", issues: parsed.error.issues });
    const { day, text, tradeIds } = parsed.data;
    try {
      const want = new Set(tradeIds);
      const trades = (await store(req).listTrades())
        .filter((t) => want.has(t.id))
        .sort((a, b) => a.entryTime.localeCompare(b.entryTime));
      const demons = await store(req).listMistakeTags();
      const highlights = Array.from(new Set(HIGHLIGHT_TAXONOMY));
      const prompt = debriefPrompt(text, day, debriefTrades(trades), demons.map((d) => d.name), highlights);
      const json = extractJson(await callLLM(prompt, undefined, { maxTokens: 3000 }));
      res.json({ ok: true, debrief: normalizeDebrief(json, text, trades, demons, highlights) });
    } catch (err: any) {
      console.error("debrief failed:", loggableError(err));
      res.status(502).json({ ok: false, message: "Could not read that — try again, or review the trades one by one." });
    }
  });
}
