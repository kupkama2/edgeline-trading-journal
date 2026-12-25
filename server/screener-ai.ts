/**
 * The AI's read of a screener run: the coins worth a look, each with what
 * agrees and what disagrees across relative strength, momentum, open
 * interest, Binance's taker flow and positioning, funding on both venues
 * and where liquidations sit — and the anomalies the run found — handed
 * to Claude when the owner asks (at most every half hour), never on its
 * own. It reads the numbers it is given
 * and nothing else: no news, no prices it was not shown.
 *
 * Only on the server with ANTHROPIC_API_KEY set. The answer is stored and
 * pushed to open pages; a failure is stored too, so the page can say why.
 */
import Anthropic from "@anthropic-ai/sdk";
import { notifyAll } from "./events";
import { screenerAiStore, screenerStore } from "./storage";
import { summarizeCalls, trackCalls, type CallStance, type PricePoint } from "@shared/ai-track";
import type { ScreenerRun } from "./screener";
import { sectorTable, type ScreenerRow, type Timeframe } from "@shared/screener";
import { sectorOf } from "@shared/sectors";

export const AI_MODEL = process.env.SCREENER_AI_MODEL || "claude-opus-5-5";
export const AI_COOLDOWN_MS = 30 * 60_000;

export interface AiTip {
  coin: string;
  stance: "long" | "short" | "watch" | "avoid";
  horizon: string;
  thesis: string;
  agree: string[];
  disagree: string[];
  invalidation: string;
  confidence: "low" | "medium" | "high";
}

export interface AiRead {
  regime: string;
  tips: AiTip[];
  anomalies: { coin: string; note: string }[];
}

let running: Promise<void> | null = null;
let lastStartedAt = 0;

export const aiStatus = () => ({ running: !!running, nextAllowedAt: lastStartedAt ? new Date(lastStartedAt + AI_COOLDOWN_MS).toISOString() : null, enabled: !!process.env.ANTHROPIC_API_KEY, model: AI_MODEL });

/** Minutes since the run: it can be days old, since runs come only when the owner asks. */
const ageOf = (run: ScreenerRun) => Math.round((Date.now() - new Date(run.at).getTime()) / 60_000);

const r2 = (x: number | null | undefined, d = 3) => (x == null || !Number.isFinite(x) ? null : Number(x.toFixed(d)));

/** One coin, compactly: the numbers the read works from. */
export function coinDigest(r: ScreenerRow) {
  const tf = (t: Timeframe) => ({
    rs: r2(r.tf[t]?.rs),
    accel: r.tf[t]?.accel ?? null,
    rsi: r2(r.price?.[t]?.rsi, 0),
    trend: r.price?.[t]?.ema ?? null,
    score: r.signals?.[t]?.score ?? null,
    alpha: r2(r.price?.[t]?.alpha),
    efficiency: r2(r.price?.[t]?.efficiency, 2),
    div: r.signals?.[t]?.divergence ?? null,
  });
  const f = r.flow;
  const l = r.liq;
  const st = r.strength;
  const sp = r.spot;
  const top = r.top;
  return {
    coin: r.coin,
    sector: sectorOf(r.coin),
    // What every rs, alpha, beta and capture below is measured against.
    benchmark: r.benchmark ?? "BTC",
    strength: st ? { rating: st.rating, ratingWeekAgo: st.ratingWas, beta: r2(st.beta, 2), upCapture: r2(st.upCapture, 2), downCapture: r2(st.downCapture, 2), volumeShare: r2(st.volShare, 4), volumeShareWeekAgo: r2(st.volShareWas, 4) } : null,
    spot: sp ? { cvd4h: r2(sp.cvd4h), cvd24h: r2(sp.cvd24h), cvd7d: r2(sp.cvd7d) } : null,
    largestAccounts: top ? { net: r2(top.net, 2), netDayAgo: r2(top.netWas, 2), longUsd: Math.round(top.longUsd), shortUsd: Math.round(top.shortUsd) } : null,
    flags: { candidate4h: r.flags["4h"].candidate, candidate1D: r.flags["1D"].candidate, fast4h: r.flags["4h"].movingFast, weak1D: r.flags["1D"].weakest, leverageDriven: r.leverageDriven },
    "1h": tf("1h"),
    "4h": tf("4h"),
    "1D": tf("1D"),
    "1W": { rs: r2(r.tf["1W"]?.rs) },
    rsVsEth1D: r2(r.price?.["1D"]?.rsEth),
    rsVsBasket1D: r2(r.price?.["1D"]?.rsBasket),
    rvol4h: r2(r.tf["4h"]?.rvol, 2),
    hl: { oi1h: r2(r.positioning?.oi1h), oi4h: r2(r.positioning?.oi4h), oi24h: r2(r.positioning?.oi1d), px24h: r2(r.positioning?.px1d), oiRead: r.positioning?.read ?? null, fundingAnnual: r2(r.fundingAnnual), fundingPctile: r2(r.positioning?.fundingPct, 2), premium: r2(r.positioning?.premium, 4) },
    binance: f
      ? { cvd4h: r2(f.cvd4h), cvd24h: r2(f.cvd24h), px24h: r2(f.px24h), accountsLS: r2(f.lsAccounts, 2), accountsLS24h: r2(f.lsAccounts24h), topPositionsLS: r2(f.lsTop, 2), topLS24h: r2(f.lsTop24h), oi24h: r2(f.oi24h), fundingAnnual: r2(f.fundingBn), basisHlVsBn: r2(f.basis, 4) }
      : null,
    liquidations: l ? { nearestLongs: l.nearestLong ? { at: r2(l.nearestLong.at), usd: Math.round(l.nearestLong.usd) } : null, nearestShorts: l.nearestShort ? { at: r2(l.nearestShort.at), usd: Math.round(l.nearestShort.usd) } : null, longsWithin10pct: Math.round(l.longUsd10), shortsWithin10pct: Math.round(l.shortUsd10) } : null,
  };
}

/** The coins worth the read: candidates, the strongest and weakest by agreement, and every coin with a notable anomaly — at most thirty. */
export function digestOf(run: ScreenerRun, events: { title: string; at: string; impact: string }[] = [], trackRecord: unknown = null) {
  const rows = run.rows.filter((r) => !r.error);
  const byScore = [...rows].sort((a, b) => (b.signals?.["1D"]?.score ?? 0) - (a.signals?.["1D"]?.score ?? 0));
  const pick = new Map<string, ScreenerRow>();
  for (const r of rows) if (r.flags["4h"].candidate || r.flags["1D"].candidate) pick.set(r.coin, r);
  for (const r of byScore.slice(0, 8)) pick.set(r.coin, r);
  for (const r of byScore.slice(-6)) pick.set(r.coin, r);
  for (const a of run.anomalies.filter((a) => a.severity >= 2)) {
    const r = rows.find((x) => x.coin === a.coin);
    if (r) pick.set(r.coin, r);
  }
  return {
    at: run.at,
    ageMinutes: ageOf(run),
    barsTo: new Date(run.barsTo).toISOString(),
    universe: run.universe,
    breadth: r2(run.breadth, 2),
    btc: { d1: r2(run.btc?.d1), w1: r2(run.btc?.w1) },
    binanceFlow: run.flowStatus?.source === "relay" ? `read for ${run.flowStatus.coins} coins` : "not available this run",
    spotFlow: run.spotStatus?.coins ? `read for ${run.spotStatus.coins} coins` : "not available this run",
    sectors1D: sectorTable(rows, "1D", sectorOf).map((s) => ({ sector: s.sector, coins: s.coins, medianRs: r2(s.rs), beatingBtc: r2(s.breadth, 2), leader: s.leader })),
    eventsNext36h: events.map((e) => ({ title: e.title, at: e.at, impact: e.impact })),
    anomalies: run.anomalies.slice(0, 40).map((a) => ({ coin: a.coin, severity: a.severity, kind: a.kind, text: a.text })),
    coins: Array.from(pick.values()).slice(0, 30).map(coinDigest),
    // How its own calls of the last 30 days went: hits of n, and the mean move in the call's direction (avoid scored as a short).
    ...(trackRecord ? { yourTrackRecord: trackRecord } : {}),
  };
}

const SYSTEM = `You are a crypto derivatives analyst reading a relative-strength screener for a discretionary trader on Hyperliquid perpetuals.

ageMinutes is how old every number is: past two hours, say so first in the regime and call nothing current.

You get, per coin: relative strength against its benchmark (rs, as a fraction: 0.05 = +5%; the benchmark is named per coin: BTC for crypto, metals and currencies, the stock index for stocks and indices, so never call a stock strong or weak "against BTC") and its acceleration per timeframe, RSI, trend (2 = above its 20 and 50 averages, 0 = below both), alpha (the move with the coin's BTC beta taken out), efficiency (net move over the path travelled: 1 a straight line, 0 chop), an agreement score of six independent votes from −6 to +6 (momentum, alpha, resilience on BTC's red hours, open interest against price, funding crowding, taker flow), divergences, a 1–99 relative-strength rating against the universe now and a week ago, beta, up and down capture (the coin's summed return on BTC's up hours and down hours over BTC's own: a strong coin has up above down), its share of the venue's volume now and a week ago, its sector and the sectors ranked, taker flow on Binance's spot book (spot buying is the stronger kind), what Hyperliquid's largest accounts hold in it net (+1 all long, −1 all short) now and a day ago, open interest on Hyperliquid and Binance, Hyperliquid's read of OI against price, funding on both venues (annualised fractions) and its percentile, Binance taker flow as CVD (net taker buying as a share of volume), Binance long/short ratios for all accounts and for top traders' positions, the basis between the venues, and where Hyperliquid's largest accounts would be liquidated (fraction from the mark and USD). Also the breadth of the alt tape, BTC's own move, the anomalies the screener flagged, and the US macro releases and large earnings due in the next 36 hours (UTC times).

Your job: say where several independent readings point the same way, and where they conflict. Rules:
- Use only the numbers given. Never mention news, events or prices you were not shown.
- Beta is not strength: a coin that only beats BTC because BTC is up has alpha near zero and up capture no better than down capture. Prefer alpha, a rising rating and a positive capture spread over the raw ratio.
- A good long has relative strength rising with taker buying, open interest growing with price (new longs), funding not crowded, and room before short liquidations above. A good short is the mirror. Flag traps: price up on net taker selling, OI up with top-decile funding, a crowd long while top traders are short.
- Every tip names the readings that agree and the ones that disagree, and an invalidation in plain terms (a relative-strength break, a flow flip, a level from the liquidation bands).
- Stances: "long" or "short" when the readings line up for that direction. "avoid" only when there is no edge either way: readings conflict, or both sides are crowded. If the evidence points down (fading relative strength, net taker selling, crowded longs), the call is "short", not "avoid". "watch" is a setup still forming: say what would trigger it.
- Your calls are scored afterwards on the price move at 4 hours, 1 day, 3 days and a week ("avoid" scored as a short). yourTrackRecord, when given, is that score for the last 30 days: lean on the stances that have worked and be more careful with the ones that have not.
- If a high-impact release (CPI, NFP, FOMC, PPI…) is due within the horizon of a tip, say so in that tip: volatility around it can run stops either way.
- Be brief and concrete. No disclaimers.

Answer with JSON only, in exactly this shape:
{"regime": "two or three sentences on the tape: breadth, BTC, where flow is going",
 "tips": [{"coin": "SOL", "stance": "long|short|watch|avoid", "horizon": "hours|1-3 days|week", "thesis": "one sentence", "agree": ["reading that supports it"], "disagree": ["reading against it"], "invalidation": "what would prove it wrong", "confidence": "low|medium|high"}],
 "anomalies": [{"coin": "XYZ", "note": "one sentence on why this anomaly matters or does not"}]}
At most 8 tips and 6 anomaly notes, the strongest first.`;

/** The JSON object in a reply, however it is wrapped. */
export function parseAiRead(text: string): AiRead | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const j = JSON.parse(text.slice(start, end + 1));
    const stances = new Set(["long", "short", "watch", "avoid"]);
    const conf = new Set(["low", "medium", "high"]);
    const strs = (x: unknown) => (Array.isArray(x) ? x.filter((s) => typeof s === "string").map((s) => s.slice(0, 200)).slice(0, 6) : []);
    return {
      regime: typeof j.regime === "string" ? j.regime.slice(0, 800) : "",
      tips: (Array.isArray(j.tips) ? j.tips : []).slice(0, 8).map((t: any) => ({
        coin: String(t?.coin ?? "").slice(0, 24),
        stance: stances.has(t?.stance) ? t.stance : "watch",
        horizon: String(t?.horizon ?? "").slice(0, 30),
        thesis: String(t?.thesis ?? "").slice(0, 300),
        agree: strs(t?.agree),
        disagree: strs(t?.disagree),
        invalidation: String(t?.invalidation ?? "").slice(0, 300),
        confidence: conf.has(t?.confidence) ? t.confidence : "low",
      })).filter((t: AiTip) => t.coin),
      anomalies: (Array.isArray(j.anomalies) ? j.anomalies : []).slice(0, 6).map((a: any) => ({ coin: String(a?.coin ?? "").slice(0, 24), note: String(a?.note ?? "").slice(0, 300) })).filter((a: { coin: string }) => a.coin),
    };
  } catch {
    return null;
  }
}

let client: Anthropic | undefined;

/** The macro releases and earnings in the next day and a half, for the read to weigh. */
async function upcomingEvents(): Promise<{ title: string; at: string; impact: string }[]> {
  try {
    const { calendarStore } = await import("./storage");
    return (await calendarStore.between(new Date().toISOString(), new Date(Date.now() + 36 * 3600_000).toISOString())).map((e) => ({ title: e.title, at: e.at, impact: e.impact }));
  } catch {
    return [];
  }
}

/** Read a run with Claude and store the answer (or why there is none). One at a time. */
export function analyzeRun(run: ScreenerRun): Promise<void> {
  if (running) return running;
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return Promise.resolve();
  lastStartedAt = Date.now();
  running = (async () => {
    const at = new Date().toISOString();
    try {
      if (!client) client = new Anthropic({ apiKey: key });
      const res = await client.messages.create({
        model: AI_MODEL,
        max_tokens: 16000,
        thinking: { type: "adaptive" },
        system: SYSTEM,
        messages: [{ role: "user", content: `Screener run:\n${JSON.stringify(digestOf(run, await upcomingEvents(), await trackRecordForPrompt()))}` }],
      } as any);
      const text = (res as any).content
        .filter((b: any) => b.type === "text")
        .map((b: any) => b.text)
        .join("");
      const read = parseAiRead(text);
      const cut = (res as any).stop_reason === "max_tokens";
      await screenerAiStore.save({ at, runId: run.id, model: AI_MODEL, body: read ? JSON.stringify(read) : null, error: read ? null : cut ? "The reply ran out of room before it finished; ask again." : `The reply was not the JSON asked for: ${text.slice(0, 200)}` });
    } catch (err: any) {
      await screenerAiStore.save({ at, runId: run.id, model: AI_MODEL, body: null, error: String(err?.message ?? err).slice(0, 300) }).catch(() => {});
    } finally {
      running = null;
      trackCache = null;
      notifyAll("screener");
    }
  })();
  return running;
}

/**
 * The track record: every call of the last `days` days priced from the
 * hourly snapshots, and the summary per stance. Kept five minutes; a new
 * read clears it.
 */
/** An hour: the snapshots it is priced from are hourly, and the query reads thousands of rows. A new read clears it. */
const TRACK_TTL_MS = 60 * 60_000;
let trackCache: { at: number; days: number; value: Awaited<ReturnType<typeof computeTrack>> } | null = null;

async function computeTrack(days: number, now = Date.now()) {
  const since = new Date(now - days * 86400_000).toISOString();
  const rows = await screenerAiStore.since(since);
  const reads = rows
    .map((r) => {
      try {
        const body = JSON.parse(r.body) as AiRead;
        return { id: r.id, at: r.at, tips: (body.tips ?? []).map((t) => ({ coin: t.coin, stance: t.stance as CallStance, confidence: t.confidence, horizon: t.horizon })) };
      } catch {
        return null;
      }
    })
    .filter((r): r is NonNullable<typeof r> => !!r && r.tips.length > 0);
  const coins = Array.from(new Set(["BTC", ...reads.flatMap((r) => r.tips.map((t) => t.coin))]));
  // An hour before the first read, so its start price is in hand.
  const marks = reads.length ? await screenerStore.marksSince(new Date(new Date(reads[0].at).getTime() - 3 * 3600_000).toISOString(), coins) : [];
  const series = new Map<string, PricePoint[]>();
  for (const m of marks) {
    if (!series.has(m.coin)) series.set(m.coin, []);
    series.get(m.coin)!.push({ at: new Date(m.at).getTime(), mark: m.mark });
  }
  const calls = trackCalls(reads, series, now);
  return { since, calls: calls.reverse(), summary: summarizeCalls(calls) };
}

export async function aiTrackRecord(days = 30) {
  if (trackCache && trackCache.days === days && Date.now() - trackCache.at < TRACK_TTL_MS) return trackCache.value;
  const value = await computeTrack(days);
  trackCache = { at: Date.now(), days, value };
  return value;
}

/** The summary in a few numbers for the prompt: hits of n and the mean directional move, per stance, at a day, three days and a week. */
async function trackRecordForPrompt(): Promise<unknown> {
  try {
    const { summary } = await aiTrackRecord();
    const pct = (x: number | null) => (x == null ? null : Math.round(x * 1000) / 10);
    const out: Record<string, unknown> = {};
    for (const [stance, cells] of Object.entries(summary)) {
      if (!cells["24h"].n && !cells["3d"].n && !cells["1w"].n) continue;
      out[stance] = { day: { hits: cells["24h"].hits, n: cells["24h"].n, avgPct: pct(cells["24h"].avg) }, threeDays: { hits: cells["3d"].hits, n: cells["3d"].n, avgPct: pct(cells["3d"].avg) }, week: { hits: cells["1w"].hits, n: cells["1w"].n, avgPct: pct(cells["1w"].avg) } };
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

export async function latestAiRead(): Promise<{ at: string; runId: number | null; model: string | null; read: AiRead | null; error: string | null } | null> {
  const r = await screenerAiStore.latest();
  if (!r) return null;
  let read: AiRead | null = null;
  try {
    read = r.body ? (JSON.parse(r.body) as AiRead) : null;
  } catch {
    read = null;
  }
  return { at: r.at, runId: r.runId, model: r.model, read, error: r.error };
}

/* ----------------------------- one coin, in words ----------------------------- */

export const COIN_AI_MODEL = process.env.SCREENER_COIN_AI_MODEL || "claude-sonnet-5-5";

const COIN_SYSTEM = `You are given one market's row from a relative-strength screener for crypto perpetuals: how it has moved against its benchmark (the "benchmark" field: BTC for crypto, metals and currencies; the stock index for stocks and indices) on several timeframes, momentum, positioning (open interest, funding), taker flow, the largest accounts, nearby liquidations, and the screener's own flags and anomalies. Write the read a discretionary trader wants before looking at any of the numbers.

Answer in exactly this shape, plain text, no markdown, no preamble:
line 1: the verdict in at most 14 words, starting with one of: "Long setup:", "Short setup:", "Wait:", "Avoid:".
then up to four lines, each starting with its label:
For: what in the data supports a trade, most important first.
Against: what contradicts it or makes it fragile.
Watch: the one or two things that would confirm it.
Wrong if: the condition that would end the idea.

Rules: use only the numbers given, and quote the ones you lean on. ageMinutes is how old they are: past 120, the verdict is Wait and says the scan is old. Each line at most 30 words. rs, alpha, cvd and oi values are fractions (0.165 is 16.5%); say them as percent. A null or missing value was not measured: do not treat it as zero and do not mention it. Funding far above its usual range with open interest rising means the move is leverage-driven and fragile. If the readings disagree, say Wait and say what they disagree on. This describes the data; it is not advice.`;

const coinReads = new Map<string, { at: string; text: string }>();

/**
 * One coin's signals as a short read, written once per run and kept: a
 * second look at the same coin before the next run costs nothing. Throws
 * with the reason when it cannot be written.
 */
export async function summarizeCoin(run: ScreenerRun, row: ScreenerRow): Promise<{ at: string; text: string; model: string; cached: boolean }> {
  // Written again once the run has gone old: the words of a fresh one no longer hold.
  const key = `${run.id}:${row.coin}:${ageOf(run) > 120 ? "old" : "fresh"}`;
  const hit = coinReads.get(key);
  if (hit) return { ...hit, model: COIN_AI_MODEL, cached: true };
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("No ANTHROPIC_API_KEY on the server.");
  if (!client) client = new Anthropic({ apiKey });
  const anomalies = run.anomalies.filter((a) => a.coin === row.coin).map((a) => ({ kind: a.kind, text: a.text }));
  const res = await client.messages.create({
    model: COIN_AI_MODEL,
    max_tokens: 600,
    system: COIN_SYSTEM,
    messages: [{ role: "user", content: JSON.stringify({ runAt: run.at, ageMinutes: ageOf(run), mark: row.mark, volume24hUsd: Math.round(row.volume24h ?? 0), ...coinDigest(row), anomalies }) }],
  });
  const text = res.content
    .filter((b) => b.type === "text")
    .map((b) => (b as any).text as string)
    .join("")
    .trim()
    .slice(0, 1500);
  if (!text) throw new Error("The model answered with nothing.");
  const made = { at: new Date().toISOString(), text };
  coinReads.set(key, made);
  // Reads of runs gone by are no use to anyone.
  if (coinReads.size > 400) for (const k of Array.from(coinReads.keys()).slice(0, coinReads.size - 400)) coinReads.delete(k);
  return { ...made, model: COIN_AI_MODEL, cached: false };
}
