/** The AI behind the journal's routes: the model clients, the spending limit, and reading a trade's note. */
import { loggableError } from "./errors";
import { store } from "./request-store";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { managementBrief, parseTerminalRef } from "@shared/terminal";
import { computeMetrics } from "@shared/metrics";
import Anthropic from "@anthropic-ai/sdk";
import type { TradeWithTags, UpdateTrade } from "@shared/schema";
import { normalizeCloseRead } from "@shared/close-read";
import { HIGHLIGHT_TAXONOMY, parseHighlights } from "@shared/highlights";
import { applyNoteRead, noteNeedsRead } from "@shared/note-read";

/**
 * A ceiling on the routes that cost money.
 *
 * Every model call is billed, and the only thing between one and a bill is a
 * signed-in session — which is fine against strangers and useless against a
 * retry loop in a browser tab, a double-click on a slow parse, or a script
 * somebody writes against their own journal. Per account rather than per IP,
 * because the account is what the spending attaches to.
 *
 * Generous enough that no human hits it: a screenshot parse takes seconds, so
 * thirty a minute is far past what anyone can look at. In memory on purpose —
 * this is a spend guard, not a security control, and a restart resetting it is
 * not worth a table.
 */
/** Notes read in one go — a week's worth, without one request running for minutes. */
export const MAX_NOTE_READS = 25;
export const SPEND_WINDOW_MS = 60_000;
export const SPEND_MAX = 30;
export const spend = new Map<number, number[]>();

export function overSpendLimit(userId: number): boolean {
  const now = Date.now();
  const hits = (spend.get(userId) ?? []).filter((t: number) => now - t < SPEND_WINDOW_MS);
  hits.push(now);
  spend.set(userId, hits);
  // Whoever is idle is not holding memory: the map is swept as it is read.
  if (spend.size > 500) {
    for (const id of Array.from(spend.keys())) {
      const ts = spend.get(id) ?? [];
      if (ts.every((t: number) => now - t >= SPEND_WINDOW_MS)) spend.delete(id);
    }
  }
  return hits.length > SPEND_MAX;
}

/**
 * A ceiling on a day, beside the one on a minute.
 *
 * Thirty a minute stops a loop; it does not stop a day of them, and at that
 * pace one account could make tens of thousands of billed calls before
 * anyone looked. So each account also has a number of calls a day
 * (LLM_DAILY_CALLS, 200 unless set), far past a day of journalling and far
 * short of a bill worth noticing. The owner pays for the model and is not
 * counted. The day is the UTC one, so the reset is the same moment for
 * everyone and can be named in the refusal.
 *
 * In memory, like the minute's: a restart hands everyone a fresh day, which
 * costs at most one more day's worth. One entry per account, and yesterday's
 * are dropped as the map is written.
 */
export const DAILY_CALLS_DEFAULT = 200;
export const dailyCalls = new Map<number, { day: string; n: number }>();
export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

export function dailyCap(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.LLM_DAILY_CALLS);
  return env.LLM_DAILY_CALLS?.trim() && Number.isFinite(n) && n >= 0 ? Math.floor(n) : DAILY_CALLS_DEFAULT;
}

/**
 * The counter itself: true when this account has had its day's calls, and
 * otherwise one more counted against it. A refused call is not counted, and
 * `peek` asks without counting, for a route that counts further in.
 */
export function overDailyCap(calls: Map<number, { day: string; n: number }>, userId: number, day: string, cap: number, peek = false): boolean {
  const had = calls.get(userId);
  const n = had && had.day === day ? had.n : 0;
  if (n >= cap) return true;
  if (peek) return false;
  calls.set(userId, { day, n: n + 1 });
  if (calls.size > 500) {
    for (const [id, c] of Array.from(calls)) if (c.day !== day) calls.delete(id);
  }
  return false;
}

type Spender = { userId?: number; account?: { isOwner?: boolean | null } };

/** Whether this request's account is out of calls for today; counts the call when it is not. */
export function overDailyLimit(req: Spender, peek = false, now = Date.now()): boolean {
  if (!req.userId || req.account?.isOwner === true) return false;
  return overDailyCap(dailyCalls, req.userId, utcDay(now), dailyCap(), peek);
}

/** What the person is told at the day's limit: that it is the day's, and when the next one starts. */
export function dailyLimitMessage(now = Date.now()): string {
  const hours = Math.max(1, Math.ceil((Date.parse(`${utcDay(now)}T00:00:00Z`) + 86_400_000 - now) / 3_600_000));
  return `The daily limit of AI reads for this account has been reached. It resets at 00:00 UTC, in about ${hours} ${hours === 1 ? "hour" : "hours"}.`;
}

/**
 * Refuse politely, and say when to come back. `peek` leaves the day's count
 * alone: for a route that may answer from what it has kept, or that makes
 * several calls, and counts each one where it is made.
 */
export function costly(req: Spender, res: any, opts: { peek?: boolean } = {}): boolean {
  if (!req.userId) return false;
  if (overSpendLimit(req.userId)) {
    res.status(429).json({
      message: "That is a lot of model calls in a minute. Give it a moment and try again.",
    });
    return true;
  }
  if (overDailyLimit(req, opts.peek)) {
    res.status(429).json({ message: dailyLimitMessage() });
    return true;
  }
  return false;
}

/**
 * Perplexity Sonar — `sonar-pro` supports vision (image_url content blocks) and
 * is OpenAI-chat-completions compatible.
 */
export const MODEL = "sonar-pro";

/** Claude reads prices off a chart axis more reliably than sonar-pro. */
export const ANTHROPIC_MODEL = "claude-opus-5";

/**
 * The prompt for reading a close note. Every value is defined in the
 * trader's terms, and the note is the only source: the numbers are context
 * for understanding the words, never a substitute for them.
 */
export function closeNotePrompt(
  text: string,
  ctx: {
    direction: "long" | "short";
    entryPrice?: number | null;
    initialStop?: number | null;
    initialTarget?: number | null;
    exitPrice?: number | null;
    /** For a trade sent from the terminal: what was done to it while it was on, as the record has it. */
    management?: string | null;
  },
  demons: string[],
  highlights: string[],
): string {
  const n = (v: number | null | undefined) => (v == null ? "unknown" : String(v));
  return `You are reading a trader's own note on one trade, and turning it into their journal's fields. The note was written over the life of the trade — why they took it, how they managed it, how it ended, and sometimes a later look back. Where a later line changes an earlier one ("UPDATE: actually…"), the later line wins.

The trade: ${ctx.direction} from ${n(ctx.entryPrice)}, stop ${n(ctx.initialStop)}, target ${n(ctx.initialTarget)}, exited at ${n(ctx.exitPrice)}.
${ctx.management ? `
What the terminal recorded while it was on (facts, not the note; the note still decides the fields below, but read it knowing this):
${ctx.management}
` : ""}
Return ONLY a JSON object with exactly these keys: exitReason, entryGrade, stopGrade, exitGrade, demons, highlights, noManagementOutcome, verdict. Use null (or [] for the lists) for anything the note does not say. The note is the source; never infer a value from the numbers alone.

exitReason, one of:
- "target": the planned target was hit.
- "stop": the original stop was hit.
- "trailed": a stop that had been moved into profit was hit.
- "breakeven": a stop that had been moved to the entry was hit.
- "discretion": closed by hand — took profit early, did not like it, felt wrong, wanted out.
- "invalidated": the reason for the trade disappeared, so it was closed.
- "time": closed because time ran out — end of session, a time stop.
- "other": ended some other way the note explains.

entryGrade: "early" (in before the setup confirmed), "perfect", or "late" (chased it).
stopGrade: "tight" (taken out by noise, too close), "good", or "wide" (more room than it needed).
exitGrade: "early" (left money on the table), "perfect", or "late" (gave back a lot). Never for a trade stopped at its original stop.

demons: mistakes the trader admits to, from this list only, exact spelling: ${JSON.stringify(demons)}
highlights: things done right that the note says, from this list only, exact spelling: ${JSON.stringify(highlights)}
noManagementOutcome: only if the note says what price did afterwards with the plan left untouched — "target_first", "stop_first", or "undetermined".
verdict: "well" only if the note says the trade was executed well — waited for it, sized it right, managed it to plan — whatever the result; "poorly" only if it says the execution was poor — chased it, sized it wrong, mismanaged it — whatever the result; "tilt" only if it says the trade should not have been taken at all — revenge, boredom, FOMO, out of plan. Otherwise null.

The note:
"""
${text.slice(0, 2000)}
"""`;
}

export function extractJson(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Model returned no JSON object");
  return JSON.parse(raw.slice(start, end + 1));
}

/**
 * The app talks to the Perplexity chat-completions API through ONE of three
 * paths, depending on where it is running. All three POST the exact same body to
 * `<base>/chat/completions` — only the base URL and the auth header differ.
 *
 *  1. STANDARD (local dev, Vercel, anywhere outside Perplexity Computer). Set
 *     `PERPLEXITY_API_KEY` and we hit the real API directly with
 *     `Authorization: Bearer <key>`. Takes precedence over the two paths below,
 *     which are inert outside Perplexity's own platform.
 *
 *  2. PERPLEXITY COMPUTER PRODUCTION (published site). The user's custom
 *     credential is injected as two env vars.
 *     `CUSTOM_CRED_API_PERPLEXITY_AI_URL` is a proxy endpoint that forwards to
 *     the real Perplexity API with the secret key attached server-side; we
 *     authenticate to *it* with `x-api-key`. There is no outbound HTTPS proxy in
 *     production, so a plain direct request is correct.
 *
 *  3. PERPLEXITY COMPUTER DEV SANDBOX
 *     (`api_credentials=["custom-cred:api.perplexity.ai"]`). No custom-cred env
 *     vars are set, so we hit `https://api.perplexity.ai` directly and the
 *     sandbox's HTTPS_PROXY transparently injects the `Authorization: Bearer
 *     <key>` header. Node's built-in `fetch` does NOT honour HTTPS_PROXY, so we
 *     must route through undici's ProxyAgent explicitly — otherwise the request
 *     bypasses the proxy and 401s.
 */
export const PPLX_API_KEY = process.env.PERPLEXITY_API_KEY;
export const PPLX_PROXY_URL = process.env.CUSTOM_CRED_API_PERPLEXITY_AI_URL;
export const PPLX_PROXY_TOKEN = process.env.CUSTOM_CRED_API_PERPLEXITY_AI_TOKEN;
export const PPLX_BASE = (
  PPLX_API_KEY ? "https://api.perplexity.ai" : PPLX_PROXY_URL || "https://api.perplexity.ai"
).replace(/\/+$/, "");

/** Lazily-built dispatcher for the dev sandbox's credential-injecting proxy. */
export let proxyDispatcher: ProxyAgent | undefined;
export function sandboxDispatcher(): ProxyAgent | undefined {
  // Only relevant when we're calling api.perplexity.ai directly (dev sandbox).
  // A direct API key authenticates on its own, so never proxy in that case.
  if (PPLX_API_KEY || PPLX_PROXY_URL) return undefined;
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return undefined;
  if (!proxyDispatcher) proxyDispatcher = new ProxyAgent(proxy);
  return proxyDispatcher;
}

/**
 * Preferred provider when ANTHROPIC_API_KEY is set. Claude is markedly better
 * at reading exact prices off a chart's right-hand axis, which is the whole
 * job of SETUP_PROMPT.
 */
export const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

export let anthropicClient: Anthropic | undefined;
export function anthropic(): Anthropic {
  if (!anthropicClient) anthropicClient = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  return anthropicClient;
}

export async function callAnthropic(
  systemPrompt: string,
  image?: { mediaType: string; data: string },
) {
  const content: Anthropic.ContentBlockParam[] = [];
  if (image) {
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: image.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
        data: image.data,
      },
    });
  }
  content.push({ type: "text", text: systemPrompt });

  const res = await anthropic().messages.create({
    model: ANTHROPIC_MODEL,
    // Thinking is on by default and shares this budget with the reply, so keep
    // headroom even though the reply itself is a small JSON object.
    max_tokens: 8192,
    output_config: { effort: "low" },
    messages: [{ role: "user", content }],
  });

  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text.trim()) throw new Error("Anthropic API returned no text content");
  return text;
}

/** True when a Perplexity call could actually authenticate. */
export function perplexityAvailable(): boolean {
  return Boolean(PPLX_API_KEY || PPLX_PROXY_URL || sandboxDispatcher());
}

/**
 * Anthropic first when its key is present — Claude reads prices off a chart
 * axis more reliably — but never at the cost of the feature working.
 *
 * A configured provider can fail for reasons that have nothing to do with the
 * screenshot: an exhausted credit balance, an expired key, a transient 5xx. In
 * that situation the other provider is right there and funded, so preferring
 * one must not mean depending on it. Any Anthropic failure therefore falls
 * through to Perplexity when Perplexity is usable.
 *
 * If there is no fallback configured the original error is rethrown untouched,
 * because a message like "credit balance is too low" is precisely what the
 * caller needs to see.
 */
/**
 * `maxTokens` is the reply's budget on the Perplexity path. It was 256 for
 * every text prompt, which fits a one-line JSON object and truncates
 * anything longer mid-string — a week's insights, a day split onto its
 * trades — into JSON that cannot be parsed.
 */
export async function callLLM(
  systemPrompt: string,
  image?: { mediaType: string; data: string },
  opts: { maxTokens?: number } = {},
) {
  if (!ANTHROPIC_API_KEY) return callPerplexity(systemPrompt, image, opts.maxTokens);

  try {
    return await callAnthropic(systemPrompt, image);
  } catch (err: any) {
    if (!perplexityAvailable()) throw err;
    console.warn(
      `[ai] Anthropic failed, falling back to Perplexity: ${err?.message ?? err}`,
    );
    return await callPerplexity(systemPrompt, image, opts.maxTokens);
  }
}

export async function callPerplexity(systemPrompt: string, image?: { mediaType: string; data: string }, maxTokens?: number) {
  const content: any[] = [];
  if (image) {
    content.push({
      type: "image_url",
      image_url: { url: `data:${image.mediaType};base64,${image.data}` },
    });
  }
  content.push({ type: "text", text: systemPrompt });

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (PPLX_API_KEY) {
    headers["Authorization"] = `Bearer ${PPLX_API_KEY}`;
  } else if (PPLX_PROXY_URL) {
    // Production credential proxy expects x-api-key; it attaches the real key.
    headers["x-api-key"] = PPLX_PROXY_TOKEN ?? "";
  } else if (!sandboxDispatcher()) {
    throw new Error(
      "No AI credentials configured. Set ANTHROPIC_API_KEY (recommended) or PERPLEXITY_API_KEY in .env.",
    );
  }

  const res = await undiciFetch(`${PPLX_BASE}/chat/completions`, {
    method: "POST",
    headers,
    dispatcher: sandboxDispatcher(),
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens ?? (image ? 1024 : 256),
      // These prompts are pure vision/text extraction — web search adds latency,
      // cost and citation noise, and can bleed into the JSON output.
      disable_search: true,
      messages: [{ role: "user", content }],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Perplexity API ${res.status}: ${body.slice(0, 300)}`);
  }

  const json: any = await res.json();
  const text = json?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("Perplexity API returned no message content");
  }
  return text;
}

export async function readNoteOf(req: any, t: TradeWithTags, demons: { id: number; name: string }[]) {
  const text = t.notes?.trim();
  if (!text) return null;
  const extra = parseHighlights(t.highlights);
  const prompt = closeNotePrompt(
    text,
    {
      direction: t.direction === "short" ? "short" : "long",
      entryPrice: t.entryPrice,
      initialStop: t.initialStop,
      initialTarget: t.initialTarget,
      exitPrice: t.exitPrice,
      management: (() => {
        const ref = parseTerminalRef(t.terminal);
        return ref ? managementBrief(t, ref, computeMetrics(t).actualR) : null;
      })(),
    },
    demons.map((d) => d.name),
    Array.from(new Set([...HIGHLIGHT_TAXONOMY, ...extra])),
  );
  const read = normalizeCloseRead(extractJson(await callLLM(prompt)), demons, extra);
  const { patch, mistakeTagIds } = applyNoteRead(t, read, new Date().toISOString());
  const trade = await store(req).updateTrade(t.id, patch as UpdateTrade, mistakeTagIds);
  return { read, trade };
}

/** Every note written or changed since it was last read — the week's, or all of them. */
export async function readStaleNotes(req: any, window?: { from: string; to: string }) {
  const [trades, demons] = await Promise.all([store(req).listTrades(), store(req).listMistakeTags()]);
  const due = trades.filter(
    (t) =>
      t.status === "closed" &&
      noteNeedsRead(t) &&
      (!window || ((t.exitTime ?? t.entryTime) >= window.from && (t.exitTime ?? t.entryTime) < window.to)),
  );
  let read = 0;
  let failed = 0;
  let stopped = 0;
  const batch = due.slice(0, MAX_NOTE_READS);
  for (const t of batch) {
    // Each note is a call of its own against the day's limit; at the limit the rest are left for tomorrow.
    if (overDailyLimit(req)) {
      stopped = batch.length - read - failed;
      break;
    }
    try {
      await readNoteOf(req, t, demons);
      read++;
    } catch (err) {
      failed++;
      console.error("read-note failed:", loggableError(err));
    }
  }
  return { read, failed, left: Math.max(0, due.length - MAX_NOTE_READS) + stopped };
}
