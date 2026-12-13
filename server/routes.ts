import type { Express } from "express";
import { readPlan } from "./plan-read";
import { loggableError } from "./errors";
import type { Server } from "node:http";
import { accounts } from "./storage";
// Deliberately unscoped, and the one exception that proves the rule: the
// allowlist is consulted before there is an account to scope to. It holds no
// trade data, so the isolation guarantee is untouched.
import { invitations } from "./storage";
import { envAllowlist } from "./auth";

import { store } from "./request-store";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { CHECK_FIELDS, checkOutcomes, ensureCatalogue } from "./outcomes";
import { backfillEntryTypes } from "./entry-backfill";
import {
  feedStatus,
  fetchCandles,
  fetchPerpPrices,
  fetchSpotPrices,
  forgetRefusals,
  intervalFor,
  type Interval,
  BAR_MS,
} from "./binance";
import {
  ensureHyperliquid,
  fetchAllMids,
  hyperliquidFetchedAt,
  hyperliquidAssets,
  hyperliquidStatus,
  probeHyperliquid,
} from "./hyperliquid";
import { fetchCandlesAt, forgetCandles, pairForTradeAt, readCandlesAt } from "./candles";
import { chartWindow, RECENT_AFTERMATH_MS } from "./chart-window";
import { syncHyperliquid } from "./hl-sync";
import { oneAtATime } from "./venue-sync";
import { freshStartRefusal } from "@shared/chapters";
import { normalizeSetupRead } from "@shared/setup-read";
import { debriefTrades, normalizeDebrief } from "@shared/debrief";
import { syncBinance, verifyKey, verifyTradingKey } from "./binance-account";
import { registerTerminalRoutes } from "./terminal";
import { registerTerminalFlowRoutes } from "./terminal-flow";
import { registerTerminalHlRoutes } from "./terminal-hl";
import { registerAlertRoutes } from "./telegram";
import { registerRuleRoutes } from "./terminal-rules";
import { trackUser } from "./tracker";
import { notify, subscribe } from "./events";
import { chartsWanted } from "./chart-warm";
import { registerScreenerRoutes } from "./screener-routes";
import { registerPortfolioRoutes } from "./portfolio";
import { registerSigilRoutes } from "./sigil";
import { registerAstekzRoutes } from "./astekz";
import { registerFollowedRoutes } from "./followed";
import { registerVaultStatsRoutes } from "./vault-stats";
import { registerPlacementRoutes } from "./placement";
import { registerPlanLevelRoutes } from "./plan-levels";
import { registerChartStateRoutes } from "./chart-state";
import { registerCallSheetRoutes } from "./call-sheet-api";
import { registerLuloRoutes } from "./lulo";
import { registerNetWorthRoutes } from "./networth";
import { registerChatRoutes } from "./chat-routes";
import { registerCalendarRoutes } from "./calendar";
import { formatGate, gateRecordSchema, redAnswers } from "@shared/gate";
import { attachRelay, relayStatus } from "./relay";
import { managementBrief, parseTerminalRef } from "@shared/terminal";
import { guardRailsProblem } from "@shared/guardrails";
import { computeMetrics } from "@shared/metrics";
import { open, seal } from "./secrets";
import { hlAsset, splitHlAsset, venueOfAccount } from "@shared/hyperliquid";

import {
  binanceSymbolForTrade,
  collapseToInstrument,
  type Candle,
} from "@shared/binance";
import Anthropic from "@anthropic-ai/sdk";
import type { AccountSettings, InsertTrade, TradeWithTags, UpdateTrade } from "@shared/schema";
import {
  insertTradeSchema,
  updateTradeSchema,
  missingRisk,
  promoteScalp,
  lifecycleConflict,
  insertMistakeTagSchema,
  insertTradingStyleSchema,
  insertWeeklyReviewSchema,
  upsertDailyNoteSchema,
  addTradeImageSchema,
  addFillSchema,
  mergeAccountsSchema,
  upsertAccountSettingsSchema,
  parseScreenshotSchema,
  analyzeRationaleSchema,
  readCloseSchema,
  directionEnum,
  sizeUnitEnum,
  insertAccountBalanceSchema,
  insertChapterSchema,
  debriefRequestSchema,
  updateUserPrefsSchema,
  updateChapterSchema,
} from "@shared/schema";
import { normalizeCloseRead } from "@shared/close-read";
import { exclusiveVerdict } from "@shared/well-traded";
import { HIGHLIGHT_TAXONOMY, parseHighlights } from "@shared/highlights";
import {
  contractFor,
  lastPointValueFor,
  looksLikeFuturesContract,
  normalizeSymbol,
  splitTypedSymbol,
  pointValueFor,
} from "@shared/symbols";
import {
  FILL_LOG_PROMPT,
  HISTORY_PROMPT,
  POSITIONS_PROMPT,
  debriefPrompt,
  ORDERS_PROMPT,
  ordersPrompt,
  RATIONALE_PROMPT,
  SETUP_PROMPT,
  WEEKLY_INSIGHTS_PROMPT,
  outcomePrompt,
  closeCardPrompt,
} from "./prompts";
import { tradesToCsv } from "@shared/csv";
import { validateFill } from "@shared/fills";
import {
  buildInsightsBundle,
  startOfWeek,
  weekStartKey,
} from "@shared/weekly-insights";
import { z } from "zod";
import { formatPricePair } from "@shared/price-pair";
import { readPositionsTable } from "@shared/positions-read";
import { applyNoteRead, noteNeedsRead } from "@shared/note-read";
import { normalizeSetupTags } from "@shared/setups";
import { splitSourceFromTags } from "@shared/sources";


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
const MAX_NOTE_READS = 25;
const SPEND_WINDOW_MS = 60_000;
const SPEND_MAX = 30;
const spend = new Map<number, number[]>();

function overSpendLimit(userId: number): boolean {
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

/** Refuse politely, and say when to come back. */
function costly(req: { userId?: number }, res: any): boolean {
  if (!req.userId || !overSpendLimit(req.userId)) return false;
  res.status(429).json({
    message: "That is a lot of model calls in a minute. Give it a moment and try again.",
  });
  return true;
}



/**
 * How far back a rescue mark may reach, and how many trades may ask for one.
 *
 * When a venue will not quote a host at all, the last close the journal can
 * read is better than a dash — but only while it is recent enough to mean
 * something, and only as a rescue. Five days is the outer edge of useful for
 * a perpetual; past that the number says less than the silence would. The
 * count is a cap on round trips, not a policy: a book that answers prices
 * never gets here, so anything more than a handful is a venue that is down,
 * and hammering it eight more times will not change that.
 */
const STALE_MARK_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;
const MAX_STALE_MARKS = 8;
/** Open trades whose high and low since entry are read per call (cached per bar). */
const MAX_EXCURSION_READS = 12;
/**
 * Each trade's high and low since entry, held for a few minutes — a failed read too — because the journal asks for
 * marks every minute and a window of candles per trade is far dearer than one quote for everything.
 */
const EXCURSION_TTL_MS = 5 * 60 * 1000;
const excursionHeld = new Map<string, { at: number; hi: number | null; lo: number | null }>();

/**
 * The last close each stranded pair could be read at, held for a few minutes.
 *
 * Without this the rescue is far more expensive than the thing it rescues. A
 * live quote is one call for every symbol at once; a rescue is a window of
 * candles PER pair, and on the host that needs it those candles come from the
 * archive — zip files, fetched and unzipped, several per pair. The journal
 * asks for marks every minute while it is open, so eight stranded positions
 * would mean a few dozen archive files a minute, for ever, against a venue
 * that has already refused to talk.
 *
 * What is cached is the bar, not the verdict on it: whether that bar is still
 * forming is worked out fresh each time, so a cached read never claims to be
 * live for longer than it is. A miss is remembered too — a pair with no live
 * quote AND no readable history will still have neither in four minutes, and
 * retrying it every minute is the same waste with nothing to show.
 *
 * Module-level and shared across accounts on purpose, and safe to be: the key
 * is a public market and the value is its public price. Nothing here came
 * from anybody's journal, so there is nothing here to leak between them.
 */
const STALE_MARK_TTL_MS = 4 * 60 * 1000;
/** Every distinct market anybody has open at once, with room to spare. */
const STALE_MARK_KEYS = 256;
const lastReadable = new Map<string, { at: number; bar: { t: number; c: number } | null }>();

/**
 * Re-inserted rather than overwritten, so a Map's insertion order is recency
 * order and the first key really is the stalest one to drop.
 */
function holdReadable(key: string, held: { at: number; bar: { t: number; c: number } | null }) {
  lastReadable.delete(key);
  if (lastReadable.size >= STALE_MARK_KEYS) {
    lastReadable.delete(lastReadable.keys().next().value as string);
  }
  lastReadable.set(key, held);
}

/**
 * Perplexity Sonar — `sonar-pro` supports vision (image_url content blocks) and
 * is OpenAI-chat-completions compatible.
 */
const MODEL = "sonar-pro";

/** Claude reads prices off a chart axis more reliably than sonar-pro. */
const ANTHROPIC_MODEL = "claude-opus-5";


function splitDataUrl(image: string): { mediaType: string; data: string } {
  const m = /^data:([^;]+);base64,([\s\S]*)$/.exec(image.trim());
  if (m) return { mediaType: m[1], data: m[2] };
  return { mediaType: "image/png", data: image.trim() };
}

/**
 * The prompt for reading a close note. Every value is defined in the
 * trader's terms, and the note is the only source: the numbers are context
 * for understanding the words, never a substitute for them.
 */
function closeNotePrompt(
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

function extractJson(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Model returned no JSON object");
  return JSON.parse(raw.slice(start, end + 1));
}

/**
 * What only the server writes, dropped from anything a client sends: the
 * terminal's order record and the practice flag. The watch acts on
 * `terminal` — it arms the brackets named there with the account's key —
 * so a trade POSTed with one of its own making was a way past the
 * terminal's owner-and-allowlist gate. Dropped, not refused: the form
 * sends back the row it was given.
 */
const serverOnly = <T extends Record<string, unknown>>(t: T): T => {
  const { terminal: _terminal, paper: _paper, ...rest } = t as Record<string, unknown>;
  return rest as T;
};

const tradeBodySchema = z.object({
  trade: insertTradeSchema.transform(serverOnly),
  mistakeTagIds: z.array(z.number()).optional(),
});

const tradeUpdateBodySchema = z.object({
  trade: updateTradeSchema.transform(serverOnly),
  mistakeTagIds: z.array(z.number()).optional(),
});

/** Confirmed import candidates. Stop and target stay optional — these land as pending. */
/** Two prices or sizes that are the same number once read back from the database. */
const sameNumber = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(a - b) <= Math.abs(b) * 1e-9;

const importBodySchema = z.object({
  styleId: z.number().int().nullable().optional(),
  trades: z
    .array(
      z.object({
        symbol: z.string().min(1),
        direction: directionEnum,
        size: z.number().positive(),
        sizeUnit: sizeUnitEnum.optional(),
        entryPrice: z.number(),
        initialStop: z.number().nullable().optional(),
        initialTarget: z.number().nullable().optional(),
        entryTime: z.string().nullable().optional(),
      }),
    )
    .min(1)
    // What a pasted statement or a screenshot holds; the CSV import, for whole histories, has its own and larger cap.
    // As many as the CSV import takes in one go.
    .max(5000),
});

/**
 * Open positions confirmed off a venue's Positions tab — several at once,
 * often one idea. Unlike the order importer these are live, so each must
 * carry its stop; the target is optional and defaults to 1R in storage.
 */
const importPositionsBodySchema = z.object({
  styleId: z.number().int().nullable().optional(),
  account: z.string().trim().max(80).nullable().optional(),
  /** The one thesis behind the batch, written to every trade in it. */
  rationale: z.string().trim().max(4000).nullable().optional(),
  entryTime: z.string().nullable().optional(),
  venue: z.enum(["binance"]).optional(),
  positions: z
    .array(
      z.object({
        symbol: z.string().trim().min(1).max(40),
        direction: directionEnum,
        size: z.number().positive(),
        sizeUnit: sizeUnitEnum.optional(),
        entryPrice: z.number().positive(),
        initialStop: z.number().positive(),
        initialTarget: z.number().positive().nullable().optional(),
      }),
    )
    .min(1)
    .max(40),
});

/**
 * Rows confirmed in the CSV import preview.
 *
 * Unlike the paste importer these land as history rather than resting orders,
 * so an entry time is required — a backfilled trade with no timestamp would sit
 * on today's calendar and quietly corrupt every time-of-day breakdown.
 */
const csvImportBodySchema = z.object({
  styleId: z.number().int().nullable().optional(),
  trades: z
    .array(
      z.object({
        symbol: z.string().min(1),
        direction: directionEnum,
        size: z.number().positive(),
        sizeUnit: sizeUnitEnum.optional(),
        entryPrice: z.number(),
        initialStop: z.number().nullable().optional(),
        initialTarget: z.number().nullable().optional(),
        exitPrice: z.number().nullable().optional(),
        entryTime: z.string().min(1),
        exitTime: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
      }),
    )
    .min(1)
    .max(5000),
});

/* ----------------------- Perplexity Sonar transport ----------------------- */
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
const PPLX_API_KEY = process.env.PERPLEXITY_API_KEY;
const PPLX_PROXY_URL = process.env.CUSTOM_CRED_API_PERPLEXITY_AI_URL;
const PPLX_PROXY_TOKEN = process.env.CUSTOM_CRED_API_PERPLEXITY_AI_TOKEN;
const PPLX_BASE = (
  PPLX_API_KEY ? "https://api.perplexity.ai" : PPLX_PROXY_URL || "https://api.perplexity.ai"
).replace(/\/+$/, "");

/** Lazily-built dispatcher for the dev sandbox's credential-injecting proxy. */
let proxyDispatcher: ProxyAgent | undefined;
function sandboxDispatcher(): ProxyAgent | undefined {
  // Only relevant when we're calling api.perplexity.ai directly (dev sandbox).
  // A direct API key authenticates on its own, so never proxy in that case.
  if (PPLX_API_KEY || PPLX_PROXY_URL) return undefined;
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return undefined;
  if (!proxyDispatcher) proxyDispatcher = new ProxyAgent(proxy);
  return proxyDispatcher;
}

/* ---------------------------- Anthropic transport ---------------------------- */
/**
 * Preferred provider when ANTHROPIC_API_KEY is set. Claude is markedly better
 * at reading exact prices off a chart's right-hand axis, which is the whole
 * job of SETUP_PROMPT.
 */
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

let anthropicClient: Anthropic | undefined;
function anthropic(): Anthropic {
  if (!anthropicClient) anthropicClient = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  return anthropicClient;
}

async function callAnthropic(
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
function perplexityAvailable(): boolean {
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
async function callLLM(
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

async function callPerplexity(systemPrompt: string, image?: { mediaType: string; data: string }, maxTokens?: number) {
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

export async function registerRoutes(
  httpServer: Server,
  app: Express,
): Promise<Server> {
  // The terminal's own routes, behind their own allowlist (server/terminal.ts).
  registerTerminalRoutes(app, { llm: (prompt) => callLLM(prompt) });
  // Open interest, funding and the liquidation map under the Terminal's chart (behind the same allowlist).
  registerTerminalFlowRoutes(app);
  registerTerminalHlRoutes(app);
  registerAlertRoutes(app);
  registerRuleRoutes(app);
  // The relay's socket: a trader's own machine asking Binance for the server (server/relay.ts).
  attachRelay(httpServer);

  /* ------------------------------- trades ------------------------------- */
  app.get("/api/trades", async (req, res) => {
    // The journal being read is the cue for its charts: warmed for the people who are here (server/chart-warm.ts).
    if (req.userId != null) chartsWanted(req.userId);
    // Revalidated, never reused blind: the framework tags the reply, and a journal that has not changed since a tab last asked is answered with a 304 and no body.
    res.setHeader("Cache-Control", "private, no-cache");
    res.json(await store(req).listTrades());
  });

  // How past trades were entered, asked of the venues for the ones that do not say (server/entry-backfill.ts).
  app.post("/api/trades/entry-types", async (req, res) => {
    try {
      const out = await backfillEntryTypes((req as any).userId);
      if (out.filled) notify((req as any).userId, "trades");
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ message: String(err?.message ?? err).slice(0, 200) });
    }
  });

  // The relative-strength screener (server/screener-routes.ts).
  registerScreenerRoutes(app);
  // The owner's portfolio: vaults, Hyperliquid accounts, wallets (server/portfolio.ts).
  registerPortfolioRoutes(app);
  // Two portfolios the owner follows: Sigil Core from its tracker's exports, Astekz from its public page.
  registerSigilRoutes(app);
  registerAstekzRoutes(app);
  registerFollowedRoutes(app);
  registerVaultStatsRoutes(app);
  registerPlacementRoutes(app);
  registerPlanLevelRoutes(app);
  registerChartStateRoutes(app);
  registerCallSheetRoutes(app);
  // The owner's Lulo deposit, and positions whose value they type in.
  registerLuloRoutes(app);
  // All of it as one figure.
  registerNetWorthRoutes(app);
  // The owner's chat: a model of their choosing, with read-only tools over the site's data.
  registerChatRoutes(app);
  // The macro and earnings calendar (server/calendar.ts).
  registerCalendarRoutes(app);

  /** The page told when the record changes (server/events.ts). */
  app.get("/api/events", (req, res) => {
    if (!req.userId) return res.status(401).json({ message: "No account on request" });
    // Nothing in the demo journal changes, and every visitor shares its one account: no stream, and a 204 tells the page not to ask again.
    if ((req as any).session?.demo === true) return res.status(204).end();
    subscribe(req.userId, res);
  });

  app.get("/api/trades/:id", async (req, res) => {
    const t = await store(req).getTrade(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Trade not found" });
    res.json(t);
  });

  app.post("/api/trades", async (req, res) => {
    const parsed = tradeBodySchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid trade", issues: parsed.error.issues });
    // Derive the point value from the symbol AS TYPED, before normalization
    // collapses "MNQU6" into "NQ" — that collapse is what keeps the stats
    // merged, and it is also what would otherwise lose the $2-vs-$20 distinction.
    //
    // Three sources, in order: what the request said (the entry card lets you
    // set the size of a contract the table has never heard of), what the table
    // knows, then what this symbol was worth last time it was logged. That
    // last one is why a nano contract only has to be explained once.
    //
    // The instrument and the contract are separated here. When the client
    // sends both it has already decided (the entry card lets you say a nano
    // listing belongs to "BTC"); otherwise the contract is whatever was typed
    // and the instrument is its rollup.
    const body = parsed.data.trade;
    const typed = (body.contract || body.symbol).trim().toUpperCase();
    const isContract = Boolean(contractFor(typed)) || looksLikeFuturesContract(typed);
    const remembered = lastPointValueFor(typed, await store(req).pointValueHistory());
    /*
     * A crypto pair collapses to the coin. "LTC/USDT" off a screenshot,
     * "LTCUSDT.P" off a TradingView title and "LTC" typed by hand are one
     * instrument, and storing them apart splits one coin into three sets of
     * statistics. Catalogue-driven, so WBTC is not mistaken for W/BTC — see
     * collapseToInstrument. A futures contract never reaches this: it has
     * already been recognised above and keeps its own rollup.
     */
    const cat = isContract ? [] : await ensureCatalogue().catch(() => []);
    const trade = {
      ...body,
      pointValue: body.pointValue ?? pointValueFor(typed, remembered),
      symbol: body.contract
        ? body.symbol.trim().toUpperCase()
        : collapseToInstrument(normalizeSymbol(typed), cat),
      // Nothing to record for a stock or a spot pair — there is no contract to
      // tell apart from the instrument.
      contract: isContract ? typed : null,
    };
    const created = await store(req).createTrade(exclusiveVerdict(trade), parsed.data.mistakeTagIds ?? []);
    // The entry card tags the why itself before saving; anything else that
    // creates a trade with a why and no tags gets them here.
    const tagging = created.rationaleTags ? false : tagLater(req, created, null);
    res.status(201).json({ ...created, noteReading: readNoteLater(req, created) || tagging });
  });

  app.patch("/api/trades/:id", async (req, res) => {
    const parsed = tradeUpdateBodySchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid trade", issues: parsed.error.issues });
    // The merged row is needed twice below — for the point value and for the
    // stop/target rule — because a PATCH carries only what changed.
    const existing = await store(req).getTrade(Number(req.params.id));
    if (!existing) return res.status(404).json({ message: "Trade not found" });

    /*
     * An edited symbol is split into instrument and contract exactly the way
     * creation splits it, because the edit form now sends what the trader
     * actually typed ("MBTZ6") rather than the rollup it used to show ("BTC").
     * Without re-splitting here, changing MBTZ6 to BTCUSDT would leave the old
     * contract attached to the new instrument.
     *
     * Point value must still NOT be re-derived from an UNCHANGED instrument.
     * Legacy rows, and any trade whose contract was never recorded, still read
     * back as the bare root; deriving from that would silently promote a micro
     * to its full-size sibling — 2 to 20, a tenfold jump in every dollar
     * figure, from merely opening a trade and saving it. Comparing normalized
     * roots separates the two cases: a genuine instrument change (NQ to ES)
     * re-derives, an unchanged one keeps what was stored.
     */
    const typedEdit = parsed.data.trade.symbol?.trim().toUpperCase();
    const nextSymbol = typedEdit ? normalizeSymbol(typedEdit) : undefined;
    // Same collapse as creation, so editing a symbol cannot re-split a coin
    // the entry path had already merged.
    const editCat =
      typedEdit && !contractFor(typedEdit) ? await ensureCatalogue().catch(() => []) : [];
    const instrumentChanged = nextSymbol != null && nextSymbol !== existing.symbol;
    const split = typedEdit ? splitTypedSymbol(typedEdit) : null;

    const trade = typedEdit
      ? {
          ...parsed.data.trade,
          ...(parsed.data.trade.pointValue != null
            ? {}
            : instrumentChanged
              ? { pointValue: pointValueFor(typedEdit) }
              : {}),
          symbol: split!.contract ? split!.symbol : collapseToInstrument(split!.symbol, editCat),
          // A spot pair clears it, a contract sets it, and a round-trip of the
          // same text leaves the stored value exactly as it was.
          contract: split!.contract,
        }
      : parsed.data.trade;

    /*
     * The same rule the insert schema applies, from the same function — a
     * PATCH carries only what changed, so a trade can be walked into a live
     * state one field at a time and the merged row is the only honest thing
     * to check. This used to be a second copy of the rule that excluded only
     * "pending", which made cancelling a resting order with no stop on it
     * impossible: every reason on the "didn't become a position" dialog came
     * back 400.
     */
    /*
     * A scalp given an entry, a stop, a target and an exit stops being one.
     * Applied BEFORE the rules below so the promoted row is checked as the
     * ordinary trade it has just become, and so nothing downstream ever sees
     * a row carrying both a typed result and a set of prices.
     */
    const promotion = promoteScalp({ ...existing, ...trade }, trade);
    const trade2 = promotion ? { ...trade, ...promotion } : trade;
    const merged = { ...existing, ...trade2 };
    const missing = missingRisk(merged);
    if (missing.length) {
      return res.status(400).json({
        message:
          "A trade needs a stop and a target once it is open — 1R is measured entry-to-stop.",
        issues: missing.map((f) => ({ path: ["trade", f], message: `${f} is required` })),
      });
    }
    /*
     * Same shape, same reason: a PATCH carries only what changed, so the
     * merged row is the only thing that can be checked. Without this a
     * {status:"closed"} with no exit — or an exit price on a trade marked
     * open — was accepted, and the row silently fell out of every statistic
     * while still showing on the journal.
     */
    const conflict = lifecycleConflict(merged);
    if (conflict.length) {
      return res.status(400).json({
        message: conflict[0].message,
        issues: conflict.map((c) => ({ path: ["trade", c.field], message: c.message })),
      });
    }

    const updated = await store(req).updateTrade(
      Number(req.params.id),
      // Tilt and well-traded are opposite verdicts; setting one clears the other.
      exclusiveVerdict(trade2),
      parsed.data.mistakeTagIds,
    );
    if (!updated) return res.status(404).json({ message: "Trade not found" });
    const tagging = tagLater(req, updated, existing.rationale);
    res.json({ ...updated, noteReading: readNoteLater(req, updated) || tagging });
  });

  /**
   * Batch import of resting orders pasted from a venue. Parsing is shared with
   * the client (shared/import-parse.ts) so the preview the user confirmed is
   * exactly what gets re-derived here — the client sends candidates, never raw
   * text it has already interpreted differently.
   */
  app.post("/api/trades/import", async (req, res) => {
    const parsed = importBodySchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid import", issues: parsed.error.issues });

    const now = new Date().toISOString();
    // An order already waiting in the journal (same instrument, side, entry and size) is not written again: pasting
    // the same orders twice does not double them.
    const waiting = (await store(req).listOnOrWaiting()).filter((t) => t.status === "pending");
    const rows = parsed.data.trades.map((c) => ({
      styleId: parsed.data.styleId ?? null,
      symbol: normalizeSymbol(c.symbol),
      pointValue: pointValueFor(c.symbol),
      direction: c.direction,
      size: c.size,
      sizeUnit: c.sizeUnit ?? "base",
      entryPrice: c.entryPrice,
      initialStop: c.initialStop ?? null,
      initialTarget: c.initialTarget ?? null,
      entryTime: c.entryTime ?? now,
      status: "pending" as const,
    }));
    const fresh = rows.filter((r) => !waiting.some((t) => t.symbol === r.symbol && t.direction === r.direction && sameNumber(t.entryPrice, r.entryPrice) && sameNumber(t.size, r.size) && (t.sizeUnit ?? "base") === r.sizeUnit));
    const created = await store(req).createTrades(fresh);
    res.status(201).json({ imported: created.length, skipped: rows.length - fresh.length, trades: created });
  });

  /*
   * A Positions tab, confirmed row by row. Each lands as an OPEN trade on the
   * instrument the entry card would have chosen, with the book it was read
   * off recorded as its price pair — "BTCUSDC" collapses to BTC for the
   * statistics, but its prices are read from the USDC book it actually
   * trades on. A row already open in the journal (same instrument, side and
   * entry) is skipped, so importing the same tab twice does not double it.
   */
  app.post("/api/trades/import-positions", async (req, res) => {
    const parsed = importPositionsBodySchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid import", issues: parsed.error.issues });
    const body = parsed.data;
    for (const p of body.positions) {
      const wrongSide = p.direction === "long" ? p.initialStop >= p.entryPrice : p.initialStop <= p.entryPrice;
      if (wrongSide)
        return res.status(400).json({ message: `${p.symbol}: the stop is not on the losing side of the entry` });
    }
    const cat = await ensureCatalogue().catch(() => []);
    const existing = await store(req).listOpenTrades();
    const entryTime = body.entryTime ?? new Date().toISOString();
    const rows: InsertTrade[] = [];
    const skipped: string[] = [];
    for (const p of body.positions) {
      const typed = p.symbol.toUpperCase().replace(/\s*PERP$/, "").trim();
      const symbol = collapseToInstrument(normalizeSymbol(typed), cat);
      const dupe = existing.some(
        (t) =>
          t.symbol === symbol &&
          t.direction === p.direction &&
          Math.abs(t.entryPrice - p.entryPrice) <= Math.abs(p.entryPrice) * 1e-6,
      );
      if (dupe) {
        skipped.push(typed);
        continue;
      }
      // Only a book the ticker would not lead to by itself: BTC reads the
      // USDT perp by default, so a USDC position names its own.
      const isPair = /(USDC|BUSD|FDUSD)$/.test(typed);
      rows.push({
        styleId: body.styleId ?? null,
        symbol,
        pointValue: pointValueFor(typed),
        direction: p.direction,
        size: p.size,
        sizeUnit: p.sizeUnit ?? "quote",
        entryPrice: p.entryPrice,
        initialStop: p.initialStop,
        initialTarget: p.initialTarget ?? null,
        entryTime,
        status: "open",
        account: body.account || null,
        rationale: body.rationale || null,
        pricePair: isPair ? formatPricePair({ venue: "binance", market: "futures", symbol: typed }) : null,
      } as any);
    }
    const created = await store(req).createTrades(rows);
    res.status(201).json({ imported: created.length, skipped, trades: created });
  });

  app.delete("/api/trades/:id", async (req, res) => {
    await store(req).deleteTrade(Number(req.params.id));
    res.status(204).end();
  });

  /* ------------------------------ trade fills ------------------------------ */
  /*
   * Scaling events on a trade — running or already written up. The shared
   * validator enforces the two rules that keep the model honest: a trade that
   * never held a position has nothing to scale, and a partial may never
   * flatten one. The last piece is the exit: on a live trade it belongs in the
   * close flow where the reason and the path get recorded, and on a closed one
   * it is what the recorded exit price settles.
   */
  app.post("/api/trades/:id/fills", async (req, res) => {
    const parsed = addFillSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid fill", issues: parsed.error.issues });
    const trade = await store(req).getTrade(Number(req.params.id));
    if (!trade) return res.status(404).json({ message: "Trade not found" });

    const problem = validateFill(trade, parsed.data);
    if (problem) return res.status(400).json({ message: problem });

    const fill = await store(req).addFill(trade.id, {
      ...parsed.data,
      time: parsed.data.time ?? new Date().toISOString(),
    });
    res.status(201).json(fill);
  });

  /* ------------------------- price feed / outcomes ------------------------- */
  /*
   * The one question a hand-closed trade cannot answer for itself, answered
   * by the market. Crypto only, and only where the pair is unambiguous — see
   * server/outcomes.ts for why every uncertainty ends as "leave it parked".
   */
  /*
   * One trade, asked for by name.
   *
   * The sweep is throttled to hourly per trade and capped per run, both of
   * which are right for something nobody is watching. Neither is right when
   * the trader has the trade open and can see the gap: the archive publishes
   * a day at a time, so "closed yesterday, no path yet" becomes "closed
   * yesterday, the file is up now" without anything on screen changing.
   */
  app.post("/api/trades/:id/check", async (req, res) => {
    const id = Number(req.params.id);
    const trade = await store(req).getTrade(id);
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    res.json(
      await checkOutcomes((req as any).userId, id, {
        remeasure: req.body?.remeasure === true,
        preview: req.body?.preview === true,
      }),
    );
  });

  /*
   * A preview, applied as shown. Only the fields the market check itself
   * writes are taken, and they go straight to storage — not through the
   * trade route, whose rules about a trade's own fields have nothing to say
   * here and are not what the person agreed to.
   */
  app.post("/api/trades/:id/check/apply", async (req, res) => {
    const id = Number(req.params.id);
    const trade = await store(req).getTrade(id);
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    const body = req.body?.patch && typeof req.body.patch === "object" ? req.body.patch : {};
    const patch: Record<string, unknown> = {};
    for (const f of CHECK_FIELDS) {
      if (!(f in body)) continue;
      const v = body[f];
      const ok = v === null || typeof v === "number" ? Number.isFinite(v ?? 0) : typeof v === "string" && v.length < 64;
      if (!ok) return res.status(400).json({ message: `Bad value for ${f}` });
      patch[f] = v;
    }
    if (!Object.keys(patch).length) return res.json(trade);
    res.json(await store(req).updateTrade(id, patch as any));
  });

  app.post("/api/outcomes/check", async (req, res) => {
    // Same guard store() applies. Passing an absent id into storageFor would
    // scope the query to nobody, which is one typo away from scoping it to
    // everybody — and this endpoint WRITES.
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    try {
      res.json(await checkOutcomes(userId));
    } catch (err: any) {
      // A price feed being unreachable is not a broken journal. Report it as
      // a result, so the client can mention it once and carry on.
      res.json({ checked: 0, resolved: [], pending: 0, unmatched: 0, error: String(err?.message ?? err) });
    }
  });

  /** The pair list, for the symbol picker. Cached in the database. */
  app.get("/api/binance/symbols", async (_req, res) => {
    try {
      // Futures first: the picker keeps the first row it sees per coin, and
      // the perp is the book these trades actually happen in.
      // Sorted, because the table has no order of its own: a row rewritten by
      // the census moves in storage, and the list reshuffled with it.
      const cat = (await ensureCatalogue())
        .filter((s) => s.status === "TRADING")
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
      res.json([
        ...cat.filter((s) => s.market === "futures"),
        ...cat.filter((s) => s.market !== "futures"),
      ]);
    } catch {
      res.json([]);
    }
  });

  /**
   * Pull a wallet's fills into the journal.
   *
   * Every account that names a wallet, or just the one asked for. What
   * comes back is a count per account of what was written, updated, left
   * alone, or could not be reconstructed — the last of which is said out
   * loud rather than guessed at.
   */
  /** The same, for an account that holds a Binance key. */
  app.post("/api/binance/sync", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    const only = typeof req.body?.account === "string" ? req.body.account : undefined;
    try {
      // Under the tracker's lock too: both write trades by external id, and two writers would write one position twice.
      res.json(await oneAtATime(`terminal:${userId}`, () => oneAtATime(`sync:${userId}`, () => syncBinance(userId, only))));
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  app.post("/api/hyperliquid/sync", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    const only = typeof req.body?.account === "string" ? req.body.account : undefined;
    try {
      res.json(await oneAtATime(`terminal:${userId}`, () => oneAtATime(`sync:${userId}`, () => syncHyperliquid(userId, only))));
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  /*
   * One tracking pass now, for every account the person asked the journal
   * to watch: positions the journal does not have become trades, tracked
   * trades are read back (server/tracker.ts). The server does the same on
   * its own every few seconds; this is for "did it see it?".
   */
  app.post("/api/tracking/run", async (req, res) => {
    const userId = (req as any).userId as number | undefined;
    if (!userId) return res.status(401).json({ message: "No account on request" });
    try {
      res.json({ accounts: await trackUser(userId) });
    } catch (err: any) {
      res.status(502).json({ message: loggableError(err) });
    }
  });

  /* ---------------------------- account balances ---------------------------- */

  app.get("/api/account-balances", async (req, res) => {
    res.json(await store(req).listAccountBalances());
  });

  app.post("/api/account-balances", async (req, res) => {
    const parsed = insertAccountBalanceSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid balance", issues: parsed.error.issues });
    if (parsed.data.at && !Number.isFinite(new Date(parsed.data.at).getTime()))
      return res.status(400).json({ message: "That is not a date" });
    res.status(201).json(await store(req).addAccountBalance(parsed.data));
  });

  app.delete("/api/account-balances/:id", async (req, res) => {
    await store(req).deleteAccountBalance(Number(req.params.id));
    res.status(204).end();
  });

  /* -------------------------------- prefs -------------------------------- */
  /*
   * The person's own settings. Read and written for the signed-in account
   * only — there is no id in the path, so there is nobody else's to ask for.
   */
  app.get("/api/prefs", async (req, res) => {
    res.json(await accounts.prefs(req.userId!));
  });

  app.patch("/api/prefs", async (req, res) => {
    const parsed = updateUserPrefsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid settings", issues: parsed.error.issues });
    // The rails are judged together, as they will be after the change.
    if (parsed.data.guard) {
      const current = await accounts.prefs(req.userId!);
      const problem = guardRailsProblem({ ...current.guard, ...parsed.data.guard });
      if (problem) return res.status(400).json({ message: problem });
    }
    res.json(await accounts.setPrefs(req.userId!, parsed.data));
  });

  /* ------------------------------- chapters ------------------------------ */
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

  /**
   * Where every open crypto trade's market is right now.
   *
   * One price per trade, from the venue the trade's account names:
   * Hyperliquid's mids come in a single call; Binance's come from the spot
   * mirror, which answers from anywhere — and is labelled spot, because
   * for a perp it is within basis of the truth rather than the truth.
   * The standing against the plan is worked out on the client from this.
   */
  app.get("/api/marks", async (req, res) => {
    // Waiting orders too: how far price is from each entry is read off the same marks.
    const open = (await store(req).listOnOrWaiting()).filter((t) => !t.contract?.trim());
    if (open.length === 0) return res.json({});
    const cat = await ensureCatalogue().catch(() => []);
    const hlNames = open.some((t) => venueOfAccount(t.account) === "hyperliquid")
      ? await hyperliquidAssets().catch(() => [])
      : [];
    const at = Date.now();
    const out: Record<
      number,
      {
        price: number;
        at: number;
        venue: "binance" | "hyperliquid";
        book: "perp" | "spot";
        stale?: boolean;
        perp?: string;
        hi?: number;
        lo?: number;
      }
    > = {};

    const wanted = open.map((t) => ({ t, pair: pairForTradeAt(t, cat, hlNames) }));
    if (wanted.some((w) => w.pair?.venue === "hyperliquid")) {
      /*
       * A price feed per book, because the feed is scoped to one.
       *
       * This asked allMids without naming a book and then looked up
       * "xyz:GOLD" in the answer — a key the unnamed feed does not carry,
       * because it quotes the coin universe and nothing else. So a trade on a
       * builder book got no mark: no live P&L, no live R, two dashes beside a
       * chart drawn from the very prices that would have filled them in.
       *
       * The books actually needed, and only those: an open trade on one book
       * does not make the other nine worth a round trip.
       */
      const books = new Set<string>();
      for (const { pair } of wanted) {
        if (pair?.venue !== "hyperliquid") continue;
        const { dex } = splitHlAsset(pair.symbol);
        if (dex) books.add(dex);
      }
      const feeds = new Map<string, Record<string, number>>();
      feeds.set("", await fetchAllMids().catch(() => ({}) as Record<string, number>));
      for (const dex of Array.from(books)) {
        feeds.set(dex, await fetchAllMids(dex).catch(() => ({}) as Record<string, number>));
      }

      for (const { t, pair } of wanted) {
        if (pair?.venue !== "hyperliquid") continue;
        const { dex, coin } = splitHlAsset(pair.symbol);
        const feed = feeds.get(dex ?? "") ?? {};
        // A scoped feed may key its markets bare or qualified; try both, and
        // fall back to the unnamed feed for the venue's own coins.
        const p =
          feed[coin] ?? feed[pair.symbol] ?? (dex ? undefined : feeds.get("")?.[pair.symbol]);
        if (p) out[t.id] = { price: p, at, venue: "hyperliquid", book: "perp" };
      }
    }
    /*
     * The book the order was actually resting in, first.
     *
     * Every Binance trade used to be marked from SPOT, whatever it was. For
     * most coins that is close enough to be misleading and for some it is
     * nothing at all: a coin Binance lists as a perpetual and not as a spot
     * pair had no mark, so an open position showed no live P&L while its own
     * book was quoting it happily. Spot is still the fallback — within basis,
     * and labelled, which is better than a dash — but it is no longer the
     * only thing asked.
     */
    const perpOf = new Map<number, string>();
    const spotOf = new Map<number, string>();
    for (const { t, pair } of wanted) {
      if (!pair || pair.venue === "hyperliquid") continue;
      if (pair.market === "futures") perpOf.set(t.id, pair.symbol);
      const spot = binanceSymbolForTrade(t, cat.filter((s) => s.market === "spot"));
      if (spot) spotOf.set(t.id, spot.symbol);
    }
    if (perpOf.size > 0) {
      const prices = await fetchPerpPrices(Array.from(new Set(perpOf.values()))).catch(
        () => ({}) as Record<string, number>,
      );
      for (const [id, sym] of Array.from(perpOf.entries())) {
        const p = prices[sym];
        if (p) out[id] = { price: p, at, venue: "binance", book: "perp" };
      }
    }
    if (spotOf.size > 0) {
      const prices = await fetchSpotPrices(Array.from(new Set(spotOf.values()))).catch(
        () => ({}) as Record<string, number>,
      );
      for (const [id, sym] of Array.from(spotOf.entries())) {
        // Only where the perp could not answer: a mark from the wrong book is
        // a last resort, not a preference.
        if (out[id]) continue;
        const p = prices[sym];
        if (p) out[id] = { price: p, at, venue: "binance", book: "spot" };
      }
    }
    /*
     * And for anything still unpriced: the last close the journal can read.
     *
     * Binance's perpetual API refuses some hosts outright and, unlike spot,
     * has no open mirror — so a perp trade on such a host has no live quote
     * at all while its candle ARCHIVE answers happily, which is why the chart
     * draws and the P&L does not. Reading the last bar from the same source
     * the chart uses turns two dashes into a number with a date on it.
     *
     * Bounded: only trades still without a mark, and only a few. They come in
     * the order the journal lists them — newest entry first — so what falls
     * off the end is the oldest position, not an arbitrary one. It is a
     * rescue, not a second pricing strategy.
     */
    const stranded = wanted.filter((w) => w.pair && !out[w.t.id]).slice(0, MAX_STALE_MARKS);
    for (const { t, pair } of stranded) {
      const key = `${pair!.venue}:${pair!.market}:${pair!.symbol}`;
      let held = lastReadable.get(key);
      if (!held || at - held.at >= STALE_MARK_TTL_MS) {
        try {
          const read = await readCandlesAt(
            pair!,
            "1h",
            at - STALE_MARK_WINDOW_MS,
            at,
            200,
            true,
          );
          const last = read.candles[read.candles.length - 1];
          held = { at, bar: last && last.c > 0 ? { t: last.t, c: last.c } : null };
        } catch {
          // No live price and no readable history. The dash is honest here.
          held = { at, bar: null };
        }
        holdReadable(key, held);
      }
      if (!held.bar) continue;
      /*
       * A bar that has not closed yet is not history: its close IS the last
       * trade, which is what the ticker would have said. So the mark only
       * carries the stale flag once the bar it came from is over — and then
       * it is timed to that bar's close rather than to now, because that is
       * the last moment anybody can say the price was true.
       */
      const over = held.bar.t + BAR_MS["1h"];
      const forming = over > at;
      out[t.id] = {
        price: held.bar.c,
        at: forming ? at : over,
        venue: pair!.venue === "hyperliquid" ? "hyperliquid" : "binance",
        book: pair!.market === "futures" ? "perp" : "spot",
        stale: !forming,
      };
    }

    /*
     * A perp this server could not price live names its book, so the browser
     * can ask for it. fapi refuses some hosts (a 451 to a US address) and not
     * others, and the trader's own connection is very often one it answers.
     */
    for (const [id, sym] of Array.from(perpOf.entries())) {
      const m = out[id];
      if (m && (m.book !== "perp" || m.stale)) m.perp = sym;
    }

    /*
     * How far each open trade has gone either way since its entry (and each waiting order since it was placed):
     * the high and low of the venue's candles to now, with the live price in. Bars as fine as the age allows;
     * the reads are cached.
     */
    await Promise.all(
      wanted
        // A trade priced from an old close is on a venue that would not quote it: not one to ask for history.
        // Waiting orders too, from when they were placed: how near price came to the entry, and how far it ran off.
        .filter((w) => w.pair && (w.t.status === "open" || w.t.status === "pending") && w.t.entryTime && out[w.t.id] && !out[w.t.id].stale)
        .slice(0, MAX_EXCURSION_READS)
        .map(async ({ t, pair }) => {
          const from = new Date(t.entryTime as unknown as string).getTime();
          if (!Number.isFinite(from) || from >= at) return;
          const key = `${t.id}:${from}:${pair!.venue}:${pair!.symbol}`;
          let held = excursionHeld.get(key);
          if (!held || at - held.at >= EXCURSION_TTL_MS) {
            const age = at - from;
            const interval = age <= 2 * 86_400_000 ? "15m" : age <= 30 * 86_400_000 ? "1h" : "4h";
            held = { at, hi: null, lo: null };
            try {
              const read = await readCandlesAt(pair!, interval, from, at, 1500, true);
              const bars = read.candles.filter((c) => c.t + BAR_MS[interval] > from);
              if (bars.length) held = { at, hi: Math.max(...bars.map((c) => c.h)), lo: Math.min(...bars.map((c) => c.l)) };
            } catch {
              // No history to read: the bar shows where price is, not where it went.
            }
            if (excursionHeld.size > 500) excursionHeld.clear();
            excursionHeld.set(key, held);
          }
          const m = out[t.id];
          if (held.hi != null) m.hi = Math.max(m.price, held.hi);
          if (held.lo != null) m.lo = Math.min(m.price, held.lo);
        }),
    );

    res.json(out);
  });

  /**
   * Re-read both catalogues now, rather than when the day's cache expires.
   *
   * The lists refresh once a day, which is right for a venue that lists a coin
   * every few weeks and wrong for every moment somebody is looking at an empty
   * picker wondering why. It also means a deploy that teaches the journal to
   * fetch MORE — another venue, another book — is handed yesterday's rows and
   * cannot show what it learned until tomorrow.
   */
  app.post("/api/markets/refresh", async (_req, res) => {
    // "Ask again" has to mean everything, or a refresh pressed because the
    // prices looked wrong hands back the same held prices.
    forgetRefusals();
    lastReadable.clear();
    excursionHeld.clear();
    const [cat, hl] = await Promise.all([
      ensureCatalogue(true).catch(() => []),
      ensureHyperliquid(true).catch(() => []),
    ]);
    res.json({
      pairs: cat.length,
      hyperliquid: hl.length,
      ...hyperliquidStatus(),
    });
  });

  /**
   * What Hyperliquid actually says, verbatim and truncated.
   *
   * For when a count reads zero and the question is no longer "is it broken"
   * but "in which of five ways". Costs four requests and is only asked for by
   * hand.
   */
  app.get("/api/hyperliquid/probe", async (_req, res) => {
    res.json(await probeHyperliquid());
  });

  /** Hyperliquid's perps, for the picker. Cached in the database. */
  app.get("/api/hyperliquid/symbols", async (_req, res) => {
    try {
      const perps = await ensureHyperliquid();
      // Qualified where a builder book lists it, so the picker offers
      // "vntls:NVDA" and stores something that can only mean one market.
      res.json(
        perps
          .filter((p) => !p.delisted)
          .map((p) => ({ name: hlAsset(p), maxLeverage: p.maxLeverage, dex: p.dex ?? null })),
      );
    } catch {
      res.json([]);
    }
  });

  /**
   * Candles around one trade, for its chart.
   *
   * Padded either side of the trade so the levels have context rather than
   * sitting at the very edge, and extended past the exit because what happened
   * next is half of what the chart is for.
   */
  app.get("/api/trades/:id/candles", async (req, res) => {
    const trade = await store(req).getTrade(Number(req.params.id));
    if (!trade) return res.status(404).json({ message: "Trade not found" });
    let known: { pair: string; market: string; venue: string; interval: string; window: { from: number; to: number } } | null = null;
    try {
      const cat = await ensureCatalogue();
      /*
       * The same resolution the settling path uses, and for the same reason.
       *
       * This route used to call binanceSymbolForTrade directly, which answers
       * from the catalogue it is handed — so with fapi returning 451 from a US
       * host the catalogue came back spot-only and every perp trade drew its
       * SPOT chart. Nothing looked broken; the chart just quietly showed a
       * different instrument from the one that had been traded, and said
       * "spot" in the corner where nobody reads it.
       *
       * Worse, it disagreed with the numbers beside it: the settler had
       * already grown this fallback, so a trade could be settled against the
       * perp while the chart under it drew spot. One shared rule now, so the
       * two cannot drift apart again.
       */
      // The venue's coin list is only worth asking for when the account
      // points there: asking on every Binance chart would let an unreachable
      // Hyperliquid cost a Binance trade a timeout.
      const hlNames =
        venueOfAccount(trade.account) === "hyperliquid"
          ? await hyperliquidAssets().catch(() => [])
          : [];
      const pair = pairForTradeAt(trade, cat, hlNames);
      if (!pair) {
        /*
         * No pair is two very different situations and the chart has to be
         * able to tell them apart. A futures trade or an unlisted ticker is
         * nothing to report. An EMPTY catalogue means the venue never
         * answered, and rendering nothing there is how a broken price feed
         * stays invisible for a week.
         */
        return res.json({
          pair: null,
          candles: [],
          feed: cat.length === 0 ? feedStatus() : null,
        });
      }

      /*
       * Which book is in play, from the catalogue actually being used rather
       * than from the last fetch — a process that started with a warm cache
       * never fetched at all, and reporting "no perps" there would invent a
       * refusal that never happened.
       */
      const books = {
        futures: cat.filter((s) => s.market === "futures").length,
        spot: cat.filter((s) => s.market !== "futures").length,
        /*
         * Whether THIS chart came from the written-down perp list rather than
         * the venue's own catalogue. The pair says "futures" either way, and
         * the difference is worth surfacing: it means the live book refused
         * and these bars came out of the archive.
         */
        fallback:
          pair.venue !== "hyperliquid" &&
          pair.market === "futures" &&
          cat.every((s) => s.market !== "futures"),
      };

      // The timeframe and the window, the same way the warmer computes them (server/chart-window.ts).
      const askedBefore = Number(req.query.before);
      const { interval, paging, ...win } = chartWindow(trade, String(req.query.interval ?? ""), Number.isFinite(askedBefore) && askedBefore > 0 ? askedBefore : undefined);
      // What was asked for, and of which book: enough for the browser to ask the venue itself when this server cannot.
      known = { pair: pair.symbol, market: pair.market, venue: pair.venue ?? "binance", interval, window: { from: win.from, to: win.to } };

      /*
       * Ask for the perp; settle for spot rather than for nothing.
       *
       * Preferring the perp is the point — it is the instrument that was
       * actually traded, and the archive can serve it when the live book
       * refuses. But the archive has no file for today, and a chart that
       * answers a refusal with a blank rectangle is worse than one that draws
       * spot and says so: the two books sit within a fraction of a percent of
       * each other nearly all of the time, and a labelled approximation is
       * still a chart.
       *
       * Only the CHART gets this licence. Settling a stop against the wrong
       * book is a wrong answer at exactly the price that decides the result,
       * so outcomes.ts refuses instead — see the comment there.
       */
      let used = pair;
      /*
       * The first failure is kept rather than swallowed. If nothing can be
       * drawn in the end it is rethrown, because "451 from fapi.binance.com"
       * is a diagnosis and an empty candle array is a mystery — and a feed
       * that breaks silently stays broken for a week.
       */
      let firstErr: unknown = null;
      let candles: Candle[] = [];
      let source: "api" | "archive" = "api";
      let coveredTo = win.to;
      try {
        /*
         * The chart may begin later than it was asked to.
         *
         * A window runs from the entry back through whatever context fits,
         * and on a coin listed a few weeks ago that reaches past the listing
         * — where the archive has nothing, correctly. Refusing the whole read
         * over it meant a newly listed coin got "the price feed did not
         * answer" next to a P&L that had just been read from the same files.
         * Only the chart gets this: see the prefix rule in binance-archive.
         */
        // Its own window drawn at once from the last read while a fresh one runs (the warmer keeps that close); a page of history is read as asked.
        const read = await readCandlesAt(pair, interval, win.from, win.to, 1200, true, !paging);
        candles = read.candles;
        source = read.source;
        coveredTo = read.coveredTo;
      } catch (e) {
        firstErr = e;
      }
      /*
       * The spot book, for this coin: the catalogue with its perps removed,
       * so the plain resolver cannot hand back the pair that just refused.
       * Null for a perp-only coin — 1000PEPE has no spot pair, and PEPE's is
       * a thousand times cheaper, which is not an approximation but a wrong
       * chart.
       */
      // Hyperliquid has no spot book to settle for, and its live API answers
      // to the present — neither fallback below applies to it.
      const spotPair =
        pair.venue !== "hyperliquid" && pair.market === "futures"
          ? binanceSymbolForTrade(trade, cat.filter((s) => s.market === "spot"))
          : null;
      if (candles.length === 0 && spotPair) {
        const asSpot = await fetchCandles(spotPair, interval, win.from, win.to, 1200).catch(() => []);
        if (asSpot.length > 0) {
          used = spotPair;
          candles = asSpot;
          source = "api";
          coveredTo = win.to;
        }
      }

      if (candles.length === 0 && firstErr) throw firstErr;

      /*
       * The archive's missing day, filled from spot.
       *
       * The day-files stop a day or so short of now, so a chart drawn from
       * them ends yesterday however many times you reload it — and for a
       * trade closed today, ends before its own exit. The spot book answers
       * live from a host that refuses nobody, and for the stretch AFTER the
       * archive stopped its bars are appended and labelled as such. Only the
       * chart gets this licence; settling a stop against the wrong book is a
       * wrong answer at exactly the price that decides it.
       */
      const archiveShort = source === "archive" && win.to - coveredTo > BAR_MS[interval];
      let tail: { market: "spot"; from: number; bars: number } | null = null;
      if (archiveShort && !paging && spotPair && used.market === "futures") {
        const more = await fetchCandles(spotPair, interval, coveredTo + 1, win.to, 1200).catch(() => []);
        const fresh = more.filter((c) => c.t > coveredTo);
        if (fresh.length > 0) {
          candles = [...candles, ...fresh];
          tail = { market: "spot", from: coveredTo, bars: fresh.length };
        }
      }

      res.json({
        pair: used.symbol,
        market: used.market,
        interval,
        books: { ...books, fallback: books.fallback && used.market === "futures" },
        venue: used.venue ?? "binance",
        source,
        coveredTo,
        archiveShort,
        tail,
        candles,
        asked: known,
      });
    } catch (err: any) {
      // The pair and the window are still worth saying: the browser can ask the venue for them itself.
      res.json({ pair: known?.pair ?? null, market: known?.market, venue: known?.venue, interval: known?.interval, asked: known, candles: [], error: String(err?.message ?? err), feed: feedStatus() });
    }
  });

  /** Why the price feed is or is not working. For diagnosing it from outside. */
  app.get("/api/binance/status", async (req, res) => {
    /*
     * `?refresh=1` asks the venue again rather than reading the cache.
     *
     * The whole reason to look at this endpoint is that something changed —
     * a region moved, a block lifted — and the cached answer is precisely the
     * thing that cannot tell you. Without a way to force the question you are
     * waiting on a TTL to find out whether you fixed it.
     */
    const force = req.query.refresh === "1" || req.query.refresh === "true";
    // A forced refresh asks even the hosts that answered 451 last time —
    // that they might not any more is the whole reason someone is here.
    if (force) {
      forgetRefusals();
      forgetCandles();
      lastReadable.clear();
      excursionHeld.clear();
    }
    const cat = await ensureCatalogue(force).catch(() => []);
    const hl = await ensureHyperliquid(force).catch(() => []);
    const status = feedStatus();
    res.json({
      pairs: cat.length,
      futures: cat.filter((s) => s.market === "futures").length,
      spot: cat.filter((s) => s.market === "spot").length,
      delisted: cat.filter((s) => s.status === "DELISTED").length,
      // Which list is actually in play. Without this a healthy-looking count
      // would hide the fact that every one of them came from a hardcoded
      // fallback and no price will resolve.
      source: status.lastOkAt ? "binance" : "seed",
      ...status,
      hyperliquid: {
        ...hyperliquidStatus(),
        // What the picker can offer right now, from the cache, delisted left out.
        listed: hl.filter((p) => !p.delisted).length,
        delisted: hl.filter((p) => p.delisted).length,
        /*
         * Counted from the STORED catalogue, overriding the fetch counters
         * above — which live in this process's memory and are therefore zero
         * on every restart until something happens to refetch.
         *
         * That is how this card came to say "this venue lists no builder-
         * deployed books" about a venue that had listed ten of them an hour
         * earlier: a deploy restarted the process, the day-old cache was not
         * stale, no fetch ran, and two zeroes got read as an answer. The
         * catalogue survives restarts and is the thing the picker actually
         * searches, so it is what the card should be describing.
         */
        dexes: new Set(hl.filter((p) => p.dex).map((p) => p.dex)).size,
        builderPerps: hl.filter((p) => p.dex).length,
        /** When the stored list was written — also not per-process. */
        catalogueAt: await hyperliquidFetchedAt(),
      },
    });
  });

  app.delete("/api/fills/:id", async (req, res) => {
    await store(req).deleteFill(Number(req.params.id));
    res.status(204).end();
  });

  /* ----------------------------- trade images ----------------------------- */
  /*
   * Images live in their own table and their own endpoints so the trade list
   * never carries payloads. GET here is the only place full image data leaves
   * the server, and it is always scoped to one trade someone is looking at.
   */
  // The list carries each screenshot's address, not its bytes: the browser fetches each image once and keeps it.
  app.get("/api/trades/:id/images", async (req, res) => {
    const refs = await store(req).listTradeImageRefs(Number(req.params.id));
    res.json(refs.map((r) => ({ ...r, url: `/api/images/${r.id}`, data: `/api/images/${r.id}` })));
  });

  /** One screenshot as an image. Screenshots never change once stored (they are only added or deleted), so it is cached for good. */
  app.get("/api/images/:id", async (req, res) => {
    const data = await store(req).tradeImageData(Number(req.params.id));
    if (!data) return res.status(404).json({ message: "No such image" });
    const m = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(data);
    if (!m) return res.status(415).json({ message: "Not a stored image" });
    res.setHeader("Content-Type", m[1].toLowerCase() === "image/svg+xml" ? "application/octet-stream" : m[1]);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(m[2], "base64"));
  });

  app.post("/api/trades/:id/images", async (req, res) => {
    const parsed = addTradeImageSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid image", issues: parsed.error.issues });
    const tradeId = Number(req.params.id);
    if (!(await store(req).getTrade(tradeId)))
      return res.status(404).json({ message: "Trade not found" });
    // A dozen shots tell a trade's whole story; an unbounded gallery is how a
    // free-tier database quietly fills with near-duplicates.
    if ((await store(req).countTradeImages(tradeId)) >= 12)
      return res.status(400).json({ message: "This trade already has 12 screenshots — delete one first." });
    const added = await store(req).addTradeImage(tradeId, parsed.data.kind ?? "other", parsed.data.data);
    res.status(201).json(added ? { ...added, url: `/api/images/${added.id}` } : added);
  });

  /** Storage awareness: what the screenshots cost, against the 512 MB tier. */
  app.get("/api/storage-usage", async (req, res) => {
    res.json(await store(req).imageUsage());
  });

  app.delete("/api/images/:id", async (req, res) => {
    await store(req).deleteTradeImage(Number(req.params.id));
    res.status(204).end();
  });

  /**
   * The whole journal as one CSV, metrics already computed.
   *
   * No set of built-in reports anticipates every question, and the answer to
   * that is not more reports — it is handing over the data in a form a
   * spreadsheet or a notebook can chew on. Derived columns are written out
   * rather than left to the reader, because recreating R from size unit,
   * contract point value and direction in a spreadsheet formula is exactly
   * where an analysis quietly goes wrong.
   */
  app.get("/api/export.csv", async (req, res) => {
    const [trades, tags, styles] = await Promise.all([
      store(req).listTrades(),
      store(req).listMistakeTags(),
      store(req).listTradingStyles(),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="edgeline-${stamp}.csv"`);
    res.send(tradesToCsv(trades, tags, styles));
  });

  /**
   * Backfill history from a broker's CSV.
   *
   * The client parses the file and previews it, then sends rows — the same
   * arrangement as the paste importer, so what was confirmed on screen is what
   * lands. Rows arrive as CLOSED trades when they carry an exit and open ones
   * otherwise, since a history export is by definition trades that already
   * happened.
   */
  app.post("/api/trades/import-csv", async (req, res) => {
    const parsed = csvImportBodySchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid import", issues: parsed.error.issues });

    const rows = parsed.data.trades.map((c) => {
      const closed = c.exitPrice != null;
      return {
        styleId: parsed.data.styleId ?? null,
        symbol: normalizeSymbol(c.symbol),
        pointValue: pointValueFor(c.symbol),
        direction: c.direction,
        size: c.size,
        sizeUnit: c.sizeUnit ?? "base",
        entryPrice: c.entryPrice,
        initialStop: c.initialStop ?? null,
        initialTarget: c.initialTarget ?? null,
        entryTime: c.entryTime,
        exitPrice: c.exitPrice ?? null,
        exitTime: c.exitTime ?? c.entryTime,
        // An imported row has no stop unless the broker exported one, and
        // R is undefined without it. That is recorded honestly as an
        // "other" exit rather than guessed at from the P&L sign.
        status: closed ? ("closed" as const) : ("open" as const),
        exitReason: closed ? ("other" as const) : null,
        notes: c.notes ?? null,
      };
    });
    // A row already in the journal (same instrument, side, entry time, entry price and size) is skipped: the same
    // export uploaded twice, or a retry after a failure, does not double the history.
    const have = await store(req).listTrades(true);
    const fresh = rows.filter((r) => !have.some((t) => t.symbol === r.symbol && t.direction === r.direction && Date.parse(t.entryTime) === Date.parse(r.entryTime) && sameNumber(t.entryPrice, r.entryPrice) && sameNumber(t.size, r.size)));
    const created = await store(req).createTrades(fresh as InsertTrade[]);
    res.status(201).json({ imported: created.length, skipped: rows.length - fresh.length });
  });

  /* --------------------------- trading styles --------------------------- */
  app.get("/api/styles", async (req, res) => {
    res.json(await store(req).listTradingStyles());
  });

  app.post("/api/styles", async (req, res) => {
    const parsed = insertTradingStyleSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid style", issues: parsed.error.issues });
    res.status(201).json(await store(req).createTradingStyle(parsed.data));
  });

  app.patch("/api/styles/:id", async (req, res) => {
    const parsed = insertTradingStyleSchema.partial().safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid style", issues: parsed.error.issues });
    const updated = await store(req).updateTradingStyle(Number(req.params.id), parsed.data);
    if (!updated) return res.status(404).json({ message: "Style not found" });
    res.json(updated);
  });

  app.delete("/api/styles/:id", async (req, res) => {
    await store(req).deleteTradingStyle(Number(req.params.id));
    res.status(204).end();
  });

  /* ---------------------------- mistake tags ---------------------------- */
  /* -------------------------- account settings -------------------------- */

  /**
   * What the browser is told about an account's Binance key: that there is
   * one, and how it ends. The secret never leaves the server, sealed or not —
   * nothing in the client needs it, and a thing the client never receives is
   * a thing a browser extension, a screenshot or a shared screen cannot leak.
   */
  const publicSettings = (a: AccountSettings) => {
    const { binanceSecret: _secret, binanceKey, hlAgentKey, ...rest } = a;
    return {
      ...rest,
      // Only that an API wallet is kept for trading; its key stays on the server.
      hlAgent: !!hlAgentKey,
      binanceKeyHint: binanceKey ? `…${binanceKey.slice(-4)}` : null,
      // The relay, when the account has one: whether it is here right now, and what it brought.
      relay: a.relayToken ? relayStatus(a.userId, a.name) : null,
      // Whether THIS server can open the sealed secret. False after a move to
      // a server with a new SESSION_SECRET: the key is there and unusable, and
      // the row should say so rather than let every read fail downstream.
      binanceKeyReadable: binanceKey && !a.relayToken ? open(_secret) != null : null,
    };
  };

  app.get("/api/account-settings", async (req, res) => {
    res.json((await store(req).listAccountSettings()).map(publicSettings));
  });

  app.put("/api/account-settings", async (req, res) => {
    const parsed = upsertAccountSettingsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid account settings", issues: parsed.error.issues });
    const data = { ...parsed.data };
    // Taking a relay: the key, if any, leaves this server — the relay holds its own.
    if (data.relay === true) {
      data.binanceKey = null;
      delete data.binanceSecret;
    }
    if (data.binanceKey) {
      /*
       * A key is asked what it may do BEFORE it is kept, and refused if the
       * answer is anything a stolen key could spend. The check is the venue's
       * own word, not a guess from the key's shape; failing to reach the check
       * fails the key, because "probably fine" is not a permission.
       */
      if (!data.binanceSecret)
        return res.status(400).json({ message: "A key needs its secret." });
      // A testnet key is a trading key by nature: the testnet has nothing to
      // read that was not put there by trading, and nothing to lose.
      const env = data.binanceEnv ?? "live";
      const trades = env === "testnet" || data.binanceTrade === true;
      const creds = { key: data.binanceKey, secret: data.binanceSecret };
      const verdict = trades ? await verifyTradingKey(creds, env) : await verifyKey(creds);
      if (!verdict.ok) return res.status(400).json({ message: verdict.reason });
      data.binanceEnv = env;
      data.binanceTrade = trades;
      // The venue's word, kept so the terminal can say when a live trading
      // key is not locked to an IP. Null where nobody asked (read-only, testnet).
      data.binanceIpLocked = trades && env === "live" ? (verdict.restrictions?.ipRestrict ?? null) : null;
      data.binanceSecret = seal(data.binanceSecret);
    }
    res.json(publicSettings(await store(req).upsertAccountSettings(data)));
  });

  /*
   * An evaluation that passed, folded into the funded account it became.
   * The trades that got you there are real and belong in the record; they
   * were only ever logged under the name the account had at the time.
   */
  app.post("/api/account-settings/merge", async (req, res) => {
    const parsed = mergeAccountsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid merge", issues: parsed.error.issues });
    const { from, into } = parsed.data;
    if (from.trim().toLowerCase() === into.trim().toLowerCase())
      return res.status(400).json({ message: "That is the same account." });
    const moved = await store(req).mergeAccounts(from, into);
    res.json({ ok: true, moved });
  });

  /**
   * The gate's answers on a trade, after the fact. Only the gate: a tracked
   * position written from the venue may have no stop or target yet, and the
   * trade's own validation would refuse a general update for that.
   */
  app.post("/api/trades/:id/gate", async (req, res) => {
    const parsed = gateRecordSchema.safeParse(req.body?.gate);
    if (!parsed.success) return res.status(400).json({ message: "Not a gate record", issues: parsed.error.issues });
    const t = await store(req).getTrade(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Trade not found" });
    // Strict: one red answer, or a skip, and the trade is marked traded poorly — the gate said no and it went in anyway.
    const prefs = await accounts.prefs(req.userId!);
    // A signal's questions are optional notes: a red one is kept on the record, not held against the trade.
    const red = !parsed.data.signal && redAnswers(prefs.gate.questions, parsed.data).length > 0;
    const after = await store(req).updateTrade(t.id, { gate: formatGate(parsed.data), ...(red ? { tradedPoorly: true } : {}) } as any);
    res.json(after ?? t);
  });

  app.get("/api/mistake-tags", async (req, res) => {
    res.json(await store(req).listMistakeTags());
  });

  app.post("/api/mistake-tags", async (req, res) => {
    const parsed = insertMistakeTagSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid tag", issues: parsed.error.issues });
    res.status(201).json(await store(req).createMistakeTag(parsed.data));
  });

  app.patch("/api/mistake-tags/:id", async (req, res) => {
    const parsed = insertMistakeTagSchema.partial().safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid tag", issues: parsed.error.issues });
    const updated = await store(req).updateMistakeTag(Number(req.params.id), parsed.data);
    if (!updated) return res.status(404).json({ message: "Tag not found" });
    res.json(updated);
  });

  app.delete("/api/mistake-tags/:id", async (req, res) => {
    await store(req).deleteMistakeTag(Number(req.params.id));
    res.status(204).end();
  });

  /* --------------------------- weekly reviews --------------------------- */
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
    if (costly(req, res)) return;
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
    const bundle = buildInsightsBundle(trades, tags, weekDate, notes, window);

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

  /* ---------------------------- daily notes ----------------------------- */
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

  /* ------------------------ AI screenshot parsing ----------------------- */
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

  /* ------------------------ AI rationale tagging ------------------------ */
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

  /**
   * "What happened", read into the fields.
   *
   * The close form is a sentence or two now; the fields it used to be are
   * still what every breakdown runs on. The model reads the sentence, and
   * normalizeCloseRead keeps only what the journal actually has — the
   * trader's own demon list, the real grades, the real exit reasons.
   */
  /*
   * A trade's review note, read into its grades, exit reason and demons — on
   * save, on request, and for the week before its insights are written. See
   * shared/note-read.ts for what a re-read may replace and what it may not.
   */
  /*
   * After a save: a closed trade whose note is new or changed since it was
   * last read is read now, in the background, so the save itself does not
   * wait on a model. The answer tells the client to look again shortly. A
   * read skipped here (the spend guard, a failure) is caught by the weekly pass.
   */
  /*
   * Setup tags, from the why (the note's first paragraph): read again in the
   * background whenever the why is new or has changed, so a note edited
   * anywhere keeps its tags in step. A known source named in it ("Severin's
   * call") becomes the source, as the entry card has always done.
   */
  function tagLater(req: any, t: TradeWithTags, beforeWhy: string | null | undefined): boolean {
    const why = t.rationale?.trim();
    if (!why || why === (beforeWhy ?? "").trim() || !req.userId || overSpendLimit(req.userId)) return false;
    void (async () => {
      try {
        const json = extractJson(await callLLM(RATIONALE_PROMPT.replace("{{TEXT}}", why.slice(0, 500))));
        const raw = Array.isArray(json?.tags) ? json.tags.filter((x: any) => typeof x === "string") : [];
        const all = await store(req).listTrades();
        const sources = Array.from(new Set(all.map((x) => x.source?.trim()).filter(Boolean) as string[]));
        const split = splitSourceFromTags(normalizeSetupTags(raw), sources, t.source ?? null);
        const fresh = await store(req).getTrade(t.id);
        // Only if the why is still the one that was read.
        if (!fresh || fresh.rationale?.trim() !== why) return;
        await store(req).updateTrade(t.id, {
          rationaleTags: split.tags.length ? JSON.stringify(split.tags) : null,
          ...(split.source !== (fresh.source ?? null) ? { source: split.source } : {}),
        } as any);
      } catch (err) {
        console.error("tagging failed:", loggableError(err));
      }
    })();
    return true;
  }

  function readNoteLater(req: any, t: TradeWithTags): boolean {
    if (!noteNeedsRead(t) || !req.userId || overSpendLimit(req.userId)) return false;
    void (async () => {
      try {
        const fresh = await store(req).getTrade(t.id);
        if (fresh && noteNeedsRead(fresh)) await readNoteOf(req, fresh, await store(req).listMistakeTags());
      } catch (err) {
        console.error("read-note failed:", loggableError(err));
      }
    })();
    return true;
  }

  async function readNoteOf(req: any, t: TradeWithTags, demons: { id: number; name: string }[]) {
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

  /** Every note written or changed since it was last read — the week's, or all of them. */
  async function readStaleNotes(req: any, window?: { from: string; to: string }) {
    const [trades, demons] = await Promise.all([store(req).listTrades(), store(req).listMistakeTags()]);
    const due = trades.filter(
      (t) =>
        t.status === "closed" &&
        noteNeedsRead(t) &&
        (!window || ((t.exitTime ?? t.entryTime) >= window.from && (t.exitTime ?? t.entryTime) < window.to)),
    );
    let read = 0;
    let failed = 0;
    for (const t of due.slice(0, MAX_NOTE_READS)) {
      try {
        await readNoteOf(req, t, demons);
        read++;
      } catch (err) {
        failed++;
        console.error("read-note failed:", loggableError(err));
      }
    }
    return { read, failed, left: Math.max(0, due.length - MAX_NOTE_READS) };
  }

  app.post("/api/notes/read", async (req, res) => {
    if (costly(req, res)) return;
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

  const INSIGHTS_TOKENS = 3000;

  /* ------------------------------- debrief ------------------------------ */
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

  /* ------------------------------ members ------------------------------ */

  /**
   * Who may sign in. Owner only — everyone else gets a 404 rather than a 403,
   * so the endpoint does not confirm it exists to someone who may not use it.
   */
  function ownerOnly(req: any, res: any): boolean {
    if (req.account?.isOwner) return true;
    res.status(404).json({ message: "Not found" });
    return false;
  }

  app.get("/api/members", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const [accountsList, invited] = await Promise.all([
      invitations.members(),
      invitations.list(),
    ]);
    const joined = new Set(accountsList.map((u) => u.email.trim().toLowerCase()));
    res.json({
      members: accountsList.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        picture: u.picture,
        isOwner: u.isOwner,
        lastLoginAt: u.lastLoginAt,
      })),
      // Invited but never signed in. Shown separately because "invited" and
      // "using it" are different states and conflating them hides whether the
      // person ever actually got in.
      pending: invited.filter((i) => !joined.has(i.email)).map((i) => i.email),
      /** Env-var entries can't be removed from in here; the UI says so. */
      fromEnv: envAllowlist(),
    });
  });

  app.post("/api/members", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    // Deliberately loose: Google decides what a real address is, and a typo
    // here costs nothing — an invite nobody can use is inert.
    if (!email || !email.includes("@") || email.length > 320) {
      return res.status(400).json({ message: "That does not look like an email address" });
    }
    const row = await invitations.add(email, req.userId ?? null);
    res.json({ ok: true, email: row?.email ?? email });
  });

  app.delete("/api/members/:email", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const email = String(req.params.email ?? "").trim().toLowerCase();
    const owner = req.account?.email?.trim().toLowerCase();
    // Removing yourself would lock you out of your own journal, and the owner
    // is allowed by OWNER_EMAIL anyway, so this could only ever confuse.
    if (email && email === owner) {
      return res.status(400).json({ message: "You cannot remove your own access" });
    }
    await invitations.remove(email);
    res.json({ ok: true });
  });

  return httpServer;
}
