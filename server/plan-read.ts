import Anthropic from "@anthropic-ai/sdk";
import type { PlanItem, PlanRead } from "@shared/plan-read";

/**
 * The day's plan read by a small model into what the trader means to do: the positions to get into (and which
 * way), to get out of, to watch, and the general points, with any prices given for each. Run once when the plan
 * is saved; the reading is kept with the note.
 */
const MODEL = () => process.env.PLAN_READ_MODEL || "claude-haiku-5-5";

const SYSTEM = `You read a trader's plan for the day, written in quick plain words, and sort it as JSON in the given schema.
- enter: positions they want to get into: symbol (ticker, upper case: "bitcoin" is BTC, "hype" is HYPE, gold is XAU), side long or short, note = their condition in a few words (or empty), levels = every price they give for it, as numbers.
- exit: positions they want to get out of, close or take profit on, with note and levels.
- watch: tickers they only mention or want to watch, with note and levels.
- general: everything else as short points in their words (bias, limits, rules, events). One point each.
Never invent a ticker, price or intent they did not write. Keep their words; no advice.`;

const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const item = (extra: Record<string, unknown> = {}) => obj({ symbol: { type: "string" }, ...extra, note: { type: "string" }, levels: { type: "array", items: { type: "number" } } });
const SCHEMA = obj({
  enter: { type: "array", items: item({ side: { type: "string", enum: ["long", "short"] } }) },
  exit: { type: "array", items: item() },
  watch: { type: "array", items: item() },
  general: { type: "array", items: { type: "string" } },
});

const clean = <T extends PlanItem>(xs: T[] | undefined): T[] =>
  (xs ?? [])
    .map((x) => ({ ...x, symbol: String(x.symbol ?? "").trim().toUpperCase().replace(/^\$/, ""), note: String(x.note ?? ""), levels: (x.levels ?? []).filter((n) => Number.isFinite(n) && n > 0) }))
    .filter((x) => /^[A-Z0-9.]{1,12}$/.test(x.symbol));

let client: Anthropic | null = null;
export async function readPlan(body: string): Promise<PlanRead> {
  if (!body.trim()) return { from: body, enter: [], exit: [], watch: [], general: [] };
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const res: any = await client.messages.create({
    model: MODEL(),
    max_tokens: 2000,
    system: SYSTEM,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: body.slice(0, 6000) }],
  } as any);
  const raw = (res.content ?? []).find((b: any) => b.type === "text")?.text ?? "{}";
  const p = JSON.parse(raw) as Omit<PlanRead, "from">;
  return { from: body, enter: clean(p.enter), exit: clean(p.exit), watch: clean(p.watch), general: (p.general ?? []).filter((x) => typeof x === "string" && x.trim()) };
}
