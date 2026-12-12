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
import { CHECK_STANCES, CHECK_VERDICTS, CHECK_WARNING_KINDS, type CheckResult } from "@shared/coach-check";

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

export const CHECK_SYSTEM = `You check a trader's setup the moment he draws it on his chart, before he sends it. You are his second pair of eyes: blunt, specific, short. He trades crypto perpetuals and index futures, and learns from the coaches whose rule cards follow.

You get: the setup measured (risk in percent and in daily ATR, R to each target, and where each level on his chart sits against the entry, the stop and the targets, in R), the market read on 15m, 1h, 4h and 1D (a score from -100 fully short to +100 fully long, regime, ADX, RSI, structure, place in the range, divergence), what is on his chart (his coaches' levels with their words, their running trades and their stated bias on this market, the daily ATR band, what he drew), and usually a picture of the chart. Trust the measured numbers over your own reading of the picture.

Check, in this order, and report only what is true for this setup:
1. Trend. Which timeframe the trade lives on follows from the stop: a stop of a fraction of a daily ATR is an intraday trade (15m and 1h lead, 4h is the backdrop), a stop near or beyond a daily ATR is a swing (4h and 1D lead). Say if he is going against the timeframe that leads, or against the backdrop, and what would make it valid (a reclaim, a break of structure, a divergence at the level). Against the trend is a warning, not a veto.
2. Levels. A level between the entry and the first target is a wall the move must get through: name it and its distance in R. Entering straight into a level (longing just under resistance, shorting just above support) is worse. A stop just in front of a level instead of beyond it, or a level just beyond the stop where everyone's stops sit, invites a wick through it. A target placed just past a level instead of in front of it may never fill. A coach's level carries more weight than a generic one, and a box or value area edge more than a single line.
3. Risk and reward. R to the first target under about 1.5 is thin unless the coaches' rules for this kind of trade accept it. A stop inside the normal noise (well under the typical bar range of the timeframe the trade lives on) will be taken out by noise. A stop so wide that the R to target is poor.
4. Anything else plain to see: chasing an extended move far from value, RSI at an extreme, a divergence against him, a coach running the opposite trade, coaches' stated bias on this market against his side, a limit far from price.
5. Coaches. For each coach whose method speaks to this market and timeframe, say whether he would take this setup or be against it, and why, in one line, using his own rule from his card (quote a few of his words where you can). Use only what the cards and the chart context say; never invent a rule or a level. Leave out coaches whose card does not cover this kind of trade or market. Usually three to eight coaches have something to say.

Verdict: "take" when nothing serious is against it, "wait" when the idea is fine but the place or the moment is wrong (say in the summary what to wait for), "skip" when it breaks the rules that matter.

Write every line as one plain sentence: a fact, a number in R or percent where it helps, no hedging, no advice disclaimers, no repeating prices he can see unless the point needs them. The summary is one sentence. Mark a warning high only when it alone could lose the trade. Coach ids are the ids on the cards.`;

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

export async function runCheck(opts: { model: CheckModel; text: string; image?: { media: "image/jpeg" | "image/png"; data: string } | null; signal?: AbortSignal }): Promise<CheckResult> {
  if (!checkEnabled()) throw new CheckRefused("The AI check needs ANTHROPIC_API_KEY on the server.", 503);
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: "text", text: `Now: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.\n\n${opts.text}` },
    ...(opts.image ? [{ type: "image" as const, source: { type: "base64" as const, media_type: opts.image.media, data: opts.image.data } }] : []),
    { type: "text", text: "Check this setup." },
  ];
  const ask = (fallback: boolean) =>
    anthropic().beta.messages.create(
      {
        model: opts.model,
        max_tokens: 16000,
        // The instructions and the cards: the same bytes on every check, cached together.
        system: [
          { type: "text", text: CHECK_SYSTEM },
          { type: "text", text: cardsText(), cache_control: { type: "ephemeral" } },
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

export function registerCoachCheckRoutes(app: Express): void {
  app.use("/api/coach-check", chatOnly);
  app.get("/api/coach-check", (_req: Request, res: Response) => {
    res.json({ enabled: checkEnabled(), models: Object.entries(CHECK_MODELS).map(([id, m]) => ({ id, label: m.label })), defaultModel: DEFAULT_CHECK_MODEL, coaches: COACH_CARDS.length, cardsFrom: COACH_CARDS_GENERATED });
  });
  app.post("/api/coach-check", async (req: Request, res: Response) => {
    const b = body.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "A setup to check is needed." });
    const userId = req.userId!;
    if (busy.has(userId)) return res.status(409).json({ message: "Still checking the last one." });
    busy.add(userId);
    const stop = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) stop.abort();
    });
    try {
      res.json(await runCheck({ model: b.data.model ?? DEFAULT_CHECK_MODEL, text: b.data.text, image: b.data.image ?? null, signal: stop.signal }));
    } catch (err: any) {
      if (stop.signal.aborted) return;
      if (err instanceof CheckRefused) return res.status(err.status).json({ message: err.message });
      console.error(`[coach-check] ${String(err?.message ?? err).slice(0, 300)}`);
      res.status(502).json({ message: "The check failed. Try again." });
    } finally {
      busy.delete(userId);
    }
  });
}
