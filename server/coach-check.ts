/**
 * The AI check on the Terminal: the drawn setup, measured (shared/coach-check), with the chart as the chat sees
 * it, held against the owner's coaches' rule cards and against the chart itself. One call, no tools: the cards
 * and the instructions are the same bytes every time and cached, so a check pays full price only for the setup.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { chatOnly } from "./admin";
import { COACH_CARDS, COACH_CARDS_GENERATED } from "./coach-cards";
import { CHECK_STANCES, CHECK_VERDICTS, CHECK_WARNING_KINDS, reviewText, trendLine, type CheckResult, type CheckSetup } from "@shared/coach-check";
import { readTimeframe } from "@shared/market-read";
import { venueOfAccount } from "@shared/hyperliquid";
import type { TradeWithTags } from "@shared/schema";
import type { Interval } from "./binance";

/** The models a check may run on, cheapest last. Prices in US dollars per million tokens: input, output, cache read, cache write. */
export const CHECK_MODELS = {
  "claude-sonnet-5-5": { label: "Sonnet", price: [2, 10, 0.1, 2.5] },
  "claude-opus-5-5": { label: "Opus", price: [4, 20, 0.2, 5] },
  "claude-haiku-5-5": { label: "Haiku", price: [0.1, 0.5, 0.01, 0.125] },
} as const;
export type CheckModel = keyof typeof CHECK_MODELS;
export const DEFAULT_CHECK_MODEL: CheckModel = "claude-sonnet-5-5";
const WITH_FALLBACK = new Set<string>(["claude-sonnet-5-5", "claude-opus-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
let fallbackRefused = false;

export const CHECK_SYSTEM = `You check a trader's setup the moment he draws it on his chart, before he sends it. You are his second pair of eyes: blunt, specific, short. He trades crypto perpetuals and index futures, and learns from the coaches whose rule cards came before.

You get: the setup measured (risk in percent and in daily ATR, R to each target, and where each level on his chart sits against the entry, the stop and the targets, in R), the market read on 15m, 1h, 4h and 1D (a score from -100 fully short to +100 fully long, regime, ADX, RSI, structure, place in the range, divergence), what is on his chart (his coaches' levels with their words, their running trades and their stated bias on this market, the daily ATR band, what he drew), and usually a picture of the chart. Trust the measured numbers over your own reading of the picture.

Check, in this order, and report only what is true for this setup:
1. Trend. Which timeframe the trade lives on follows from the stop: a stop of a fraction of a daily ATR is an intraday trade (15m and 1h lead, 4h is the backdrop), a stop near or beyond a daily ATR is a swing (4h and 1D lead). Say if he is going against the timeframe that leads, or against the backdrop, and what would make it valid (a reclaim, a break of structure, a divergence at the level). Against the trend is a warning, not a veto.
2. Levels. A level between the entry and the first target is a wall the move must get through: name it and its distance in R. Entering straight into a level (longing just under resistance, shorting just above support) is worse. A stop just in front of a level instead of beyond it, or a level just beyond the stop where everyone's stops sit, invites a wick through it. A target placed just past a level instead of in front of it may never fill. A coach's level carries more weight than a generic one, and a box or value area edge more than a single line.
3. Risk and reward. R to the first target under about 1.5 is thin unless the coaches' rules for this kind of trade accept it. A stop inside the normal noise (well under the typical bar range of the timeframe the trade lives on) will be taken out by noise. A stop so wide that the R to target is poor.
4. Anything else plain to see: chasing an extended move far from value, RSI at an extreme, a divergence against him, a coach running the opposite trade, coaches' stated bias on this market against his side, a limit far from price.
5. Coaches. For each coach whose method speaks to this market and timeframe, say whether he would take this setup or be against it, and why, in one line, using his own rule from his card (quote a few of his words where you can). Use only what the cards and the chart context say; never invent a rule or a level. Leave out coaches whose card does not cover this kind of trade or market. Usually three to eight coaches have something to say.

Verdict: "take" when nothing serious is against it, "wait" when the idea is fine but the place or the moment is wrong (say in the summary what to wait for), "skip" when it breaks the rules that matter.

Write every line as one plain sentence: a fact, a number in R or percent where it helps, no hedging, no advice disclaimers, no repeating prices he can see unless the point needs them. The summary is one sentence. Mark a warning high only when it alone could lose the trade. Coach ids are the ids on the cards.`;

export const REVIEW_SYSTEM = `You review a trade the trader has already taken, with him, after the fact, against the rules of the coaches whose cards came before. You are the coach looking over his journal: blunt, specific, short. Judge the decision by what was knowable at the entry, and the management by what the trade did; never judge the idea by the result alone.

You get: the trade as drawn, measured (risk in percent and in daily ATR, R to each target), the market read at the entry on 15m, 1h, 4h and 1D (a score from -100 fully short to +100 fully long, regime, ADX, RSI, structure, place in the range, divergence), and the trade as recorded: result in R, best reach and worst dip while it was on, what leaving the plan alone would have made, the management's cost or gain, how it was entered and exited, adds and partials, his marks, his reason for the trade, his notes and his review note. The coaches' levels at that moment are not on record: do not guess them.

Check, in this order, and report only what is true for this trade:
1. Trend at the entry, on the timeframe the trade lived on (from the stop: a fraction of a daily ATR is intraday, near a daily ATR or more is a swing). Was he with it or against it, and was the against-trend trade one any coach allows?
2. The plan: stop placement and size against the noise, R to target, a target that was missing.
3. The management: compare the result with what leaving the plan alone would have made and the best reach. Cut too early, gave back a move, moved the stop, no partial where his coaches take one, held a loser past invalidation, added to a loser.
4. What his own words show: a reason that is not a setup, a coach named as the source, a mark of tilt, a rule he says he broke.
5. Coaches. For each coach whose method speaks to this market and timeframe, say whether he would have taken this trade or been against it, and why, in one line, from his card; and where his card speaks to the management, what he would have done differently. Use only the cards; never invent a rule. Usually three to eight coaches have something to say.

Verdict: "take" when it was a good trade to take whatever it made, "wait" when the idea was fine but the place, the moment or the management was not (say which in the summary), "skip" when it broke the rules that matter. The summary is one sentence and names the one lesson worth keeping.

Write every line as one plain sentence: a fact, a number in R where it helps, no hedging, no advice disclaimers. Mark a warning high only when it alone decided the trade. Coach ids are the ids on the cards.`;

const cardsText = () =>
  `The coaches' rule cards (generated ${COACH_CARDS_GENERATED}). Each: who he is, how he trades, what he takes, what he is against, entry, stop, targets, sizing, and a quick test.\n\n` +
  COACH_CARDS.map((c) => `<card id="${c.id}" name="${c.name}">\n${c.body}\n</card>`).join("\n\n");

const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const SCHEMA = obj({
  verdict: { type: "string", enum: [...CHECK_VERDICTS] },
  summary: { type: "string" },
  warnings: { type: "array", items: obj({ kind: { type: "string", enum: [...CHECK_WARNING_KINDS] }, high: { type: "boolean" }, text: { type: "string" } }) },
  coaches: { type: "array", items: obj({ id: { type: "string", enum: COACH_CARDS.map((c) => c.id) }, stance: { type: "string", enum: [...CHECK_STANCES] }, why: { type: "string" } }) },
});

export class CheckRefused extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

let client: Anthropic | undefined;
const anthropic = () => (client ??= new Anthropic());
export const checkEnabled = (): boolean => !!process.env.ANTHROPIC_API_KEY;

/** What the call cost in cents, from the usage reported. */
export function centsOf(model: CheckModel, u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
  const [inp, out, read, write] = CHECK_MODELS[model].price;
  const usd = ((u.input_tokens ?? 0) * inp + (u.output_tokens ?? 0) * out + (u.cache_read_input_tokens ?? 0) * read + (u.cache_creation_input_tokens ?? 0) * write) / 1e6;
  return Math.round(usd * 1000) / 10;
}

/** The model's answer made safe to draw: known coaches only, each once, in the order given. */
export function cleanResult(raw: unknown, model: string, cents: number | null): CheckResult {
  const p = (raw ?? {}) as Partial<{ verdict: string; summary: string; warnings: { kind: string; high: boolean; text: string }[]; coaches: { id: string; stance: string; why: string }[] }>;
  const byId = new Map(COACH_CARDS.map((c) => [c.id, c.name]));
  const seen = new Set<string>();
  return {
    verdict: (CHECK_VERDICTS as readonly string[]).includes(p.verdict ?? "") ? (p.verdict as CheckResult["verdict"]) : "wait",
    summary: String(p.summary ?? "").trim(),
    warnings: (p.warnings ?? [])
      .filter((w) => w && typeof w.text === "string" && w.text.trim())
      .map((w) => ({ kind: ((CHECK_WARNING_KINDS as readonly string[]).includes(w.kind) ? w.kind : "other") as CheckResult["warnings"][number]["kind"], high: !!w.high, text: w.text.trim() }))
      .sort((a, b) => Number(b.high) - Number(a.high)),
    coaches: (p.coaches ?? [])
      .filter((c) => c && byId.has(c.id) && !seen.has(c.id) && (CHECK_STANCES as readonly string[]).includes(c.stance) && seen.add(c.id))
      .map((c) => ({ id: c.id, name: byId.get(c.id)!, stance: c.stance as CheckResult["coaches"][number]["stance"], why: String(c.why ?? "").trim() })),
    model,
    cents,
  };
}

export async function runCheck(opts: { model: CheckModel; mode?: "setup" | "review"; text: string; image?: { media: "image/jpeg" | "image/png"; data: string } | null; signal?: AbortSignal }): Promise<CheckResult> {
  if (!checkEnabled()) throw new CheckRefused("The AI check needs ANTHROPIC_API_KEY on the server.", 503);
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: "text", text: `Now: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.\n\n${opts.text}` },
    ...(opts.image ? [{ type: "image" as const, source: { type: "base64" as const, media_type: opts.image.media, data: opts.image.data } }] : []),
    { type: "text", text: opts.mode === "review" ? "Review this trade." : "Check this setup." },
  ];
  const ask = (fallback: boolean) =>
    anthropic().beta.messages.create(
      {
        model: opts.model,
        max_tokens: 16000,
        // The cards first and cached: the same bytes for a setup check and a trade review. The instructions after them are short.
        system: [
          { type: "text", text: cardsText(), cache_control: { type: "ephemeral" } },
          { type: "text", text: opts.mode === "review" ? REVIEW_SYSTEM : CHECK_SYSTEM },
        ],
        thinking: { type: "adaptive" },
        output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
        messages: [{ role: "user", content }],
        ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
      } as Anthropic.Beta.MessageCreateParamsNonStreaming,
      { signal: opts.signal },
    );
  const withFallback = WITH_FALLBACK.has(opts.model) && !fallbackRefused;
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await ask(withFallback);
  } catch (err) {
    // The fallback parameter itself refused: asked again without it, and left off from then on.
    if (withFallback && err instanceof Anthropic.BadRequestError) {
      fallbackRefused = true;
      message = await ask(false);
    } else throw err;
  }
  if (message.stop_reason === "refusal") throw new CheckRefused("The model declined this one. Try another model.", 422);
  if (message.stop_reason === "max_tokens") throw new CheckRefused("The answer ran out of room. Try again.", 502);
  const raw = message.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text ?? "{}";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CheckRefused("The answer could not be read. Try again.", 502);
  }
  const served = (message.model in CHECK_MODELS ? message.model : opts.model) as CheckModel;
  return cleanResult(parsed, served, centsOf(served, message.usage));
}

const body = z
  .object({
    model: z.enum(Object.keys(CHECK_MODELS) as [CheckModel, ...CheckModel[]]).optional(),
    text: z.string().min(1).max(20_000),
    image: z.object({ media: z.enum(["image/jpeg", "image/png"]), data: z.string().max(2_800_000).regex(/^[A-Za-z0-9+/=]+$/) }).nullable().optional(),
  })
  .strict();

/** One check at a time per person: a double press would pay twice. */
const busy = new Set<number>();

/** What the review of a journal trade needs from the routes: the trade, read as the person asking. */
export interface ReviewDeps {
  trade: (req: Request, id: number) => Promise<TradeWithTags | undefined>;
}

/**
 * A journal trade in words for the review: measured, the market read on four timeframes from the bars that had
 * closed before the entry (so the model sees what he could see), and the record with his notes in full.
 */
export async function tradeReviewText(t: TradeWithTags): Promise<string> {
  // Loaded when asked: these reach the database, and the cards and the prompt above must load without one.
  const [{ BAR_MS }, { fetchCandlesAt, pairForTradeAt }, { hyperliquidAssets }, { ensureCatalogue }, { tradeDigest }] = await Promise.all([
    import("./binance"),
    import("./candles"),
    import("./hyperliquid"),
    import("./outcomes"),
    import("./chat"),
  ]);
  const side = t.direction === "short" ? "short" : "long";
  const extra = (() => {
    try {
      const a = JSON.parse(t.extraTargets ?? "[]");
      return Array.isArray(a) ? a.filter((x): x is number => typeof x === "number" && x > 0) : [];
    } catch {
      return [];
    }
  })();
  const setup: CheckSetup | null =
    t.initialStop != null && t.initialStop !== t.entryPrice
      ? { symbol: t.symbol, side, entry: t.entryPrice, stop: t.initialStop, targets: [...(t.initialTarget != null ? [t.initialTarget] : []), ...extra], entryType: (t.entryType === "limit" ? "limit" : "market") as CheckSetup["entryType"], interval: "journal" }
      : null;
  const reads: string[] = [];
  let dailyAtr: number | null = null;
  try {
    const cat = await ensureCatalogue();
    const hl = venueOfAccount(t.account) === "hyperliquid" ? await hyperliquidAssets().catch(() => []) : [];
    const pair = pairForTradeAt(t, cat, hl);
    const at = new Date(t.entryTime).getTime();
    if (pair && Number.isFinite(at)) {
      const tfs: Interval[] = ["15m", "1h", "4h", "1d"] as Interval[];
      const bars = await Promise.all(
        tfs.map((tf) => {
          const bar = BAR_MS[tf] ?? 60_000;
          // Only bars closed before the entry: what he could see.
          return fetchCandlesAt(pair, tf, at - bar * 160, at - bar, 200).catch(() => []);
        }),
      );
      tfs.forEach((tf, i) => reads.push(trendLine(tf === "1d" ? "1D" : tf, readTimeframe(bars[i]))));
      const d = bars[3];
      if (d.length > 15) dailyAtr = d.slice(-14).reduce((a, k) => a + (k.h - k.l), 0) / 14;
    }
  } catch {
    /* read without the market: said in the text */
  }
  const { id: _id, ...digest } = tradeDigest(t, true) as Record<string, unknown>;
  void _id;
  return reviewText({ setup, dailyAtr, reads, digest: { ...digest, source: t.source ?? null } });
}

export function registerCoachCheckRoutes(app: Express, deps: ReviewDeps): void {
  app.use("/api/coach-check", chatOnly);
  app.get("/api/coach-check", (_req: Request, res: Response) => {
    res.json({ enabled: checkEnabled(), models: Object.entries(CHECK_MODELS).map(([id, m]) => ({ id, label: m.label })), defaultModel: DEFAULT_CHECK_MODEL, coaches: COACH_CARDS.length, cardsFrom: COACH_CARDS_GENERATED });
  });
  app.post("/api/coach-check", async (req: Request, res: Response) => {
    const b = body.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "A setup to check is needed." });
    await answer(req, res, async (signal) => runCheck({ model: b.data.model ?? DEFAULT_CHECK_MODEL, text: b.data.text, image: b.data.image ?? null, signal }));
  });
  /** A journal trade reviewed against the cards: its plan, the trend at the entry, how it was managed, his notes. */
  app.post("/api/coach-check/trade/:id", async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const b = z.object({ model: z.enum(Object.keys(CHECK_MODELS) as [CheckModel, ...CheckModel[]]).optional() }).strict().safeParse(req.body ?? {});
    if (!Number.isInteger(id) || !b.success) return res.status(400).json({ message: "A trade to review is needed." });
    await answer(req, res, async (signal) => {
      const trade = await deps.trade(req, id);
      if (!trade) throw new CheckRefused("Trade not found.", 404);
      const text = await tradeReviewText(trade);
      return runCheck({ model: b.data.model ?? DEFAULT_CHECK_MODEL, mode: "review", text, signal });
    });
  });
}

async function answer(req: Request, res: Response, run: (signal: AbortSignal) => Promise<CheckResult>): Promise<void> {
  const userId = req.userId!;
  if (busy.has(userId)) {
    res.status(409).json({ message: "Still checking the last one." });
    return;
  }
  busy.add(userId);
  const stop = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) stop.abort();
  });
  try {
    res.json(await run(stop.signal));
  } catch (err: any) {
    if (stop.signal.aborted) return;
    if (err instanceof CheckRefused) {
      res.status(err.status).json({ message: err.message });
      return;
    }
    console.error(`[coach-check] ${String(err?.message ?? err).slice(0, 300)}`);
    res.status(502).json({ message: "The check failed. Try again." });
  } finally {
    busy.delete(userId);
  }
}
