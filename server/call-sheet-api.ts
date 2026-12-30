import { registerVenueLinks } from "./call-venues";
import { publishReview, listReviews, readReview } from "./video-review";
import { registerIntakeReport } from "./intake-report";
import { registerPlaybook } from "./playbook-review";
import { accountsRoute, sameTradeRoute } from "./accounts";
import { brainIndex, callAudit, callLinksRoute } from "./call-audit";
import { readCallGaps } from "./call-gaps";
/**
 * The Call Sheet's documents: read by the page, written by the hourly task.
 *
 * Two doors. The page's (behind the sign-in wall, the owner's alone) reads
 * everything and writes only the reader's own choices. The task's stands
 * before the wall and takes a personal token in place of a session, as
 * Sigil's push door does: it is how the hourly reading of the coaches'
 * channels writes what it found, and how the tasks that read it back (the
 * chart indicator, the alerts) get it. Off, answering 404, until
 * CALL_SHEET_TOKEN is set to something long enough to be one.
 *
 *   curl -X POST "https://<host>/api/call-sheet/push" -H "Authorization: Bearer $CALL_SHEET_TOKEN" \
 *     -H "Content-Type: application/json" -d '{"writes":[{"op":"set","collection":"calls","id":"2026-12-03__severin","data":{…}}]}'
 *   curl "https://<host>/api/call-sheet/pull?collection=meta&id=coachPrefs" -H "Authorization: Bearer $CALL_SHEET_TOKEN"
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { registerPilotRoutes } from "./pilot";
import { registerProprRoutes } from "./propr";
import { registerProprLiveRoutes, wakeProprLive } from "./propr-live";
import { registerHandedRoutes } from "./handed-post";
import { registerCoachHlRoutes, wakeCoachHl } from "./coach-hl";
import { registerProprDeskRoutes } from "./propr-desk";
import { registerOwnitFollowRoutes } from "./ownit-follow";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { bearerMatches, bearerOnly } from "./bearer";
import { acceptsBrotli } from "./precompressed";
import { z } from "zod";
import { adminOnly } from "./admin";
import { callSheetGen, callSheetStore, candleFrom, candlesChangedAfter } from "./storage";
import { notifyAll } from "./events";
import { CALL_COLLECTIONS, PAGE_META, callDocId, callPushSchema, pageMayWrite, type CallCollection, type CallWrite, type CandleDoc } from "@shared/call-sheet";
import { cutDoc, lastBarOf, type CandleDelta } from "@shared/candle-delta";
import { callSheetPricesEnabled, lastPriceRun, refreshCallSheetPrices, refreshSymbol, pageCandles, livePrices, orderMids } from "./call-sheet-prices";
import { copyStatus, fireCopyTask, firePcTask } from "./call-sheet-refresh";
import { PineError, callSheetWatchlist, pineIndicator } from "./call-sheet-pine";
import { coachPine, isCoachId } from "./coach-pine";

const isCollection = (x: string): x is CallCollection => (CALL_COLLECTIONS as readonly string[]).includes(x);
export const parse = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

async function sendPine(res: Response): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    res.json(await pineIndicator());
  } catch (err) {
    if (err instanceof PineError) return void res.status(503).json({ message: err.message });
    res.status(500).json({ message: String((err as Error)?.message ?? err).slice(0, 300) });
  }
}

/** `?only=<coach id>`: that coach's levels alone, as a small script of their own. `check=1` and `raw=1` as for the full one. */
async function sendCoachPine(req: Request, res: Response): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const coach = req.query.only;
    const b = isCoachId(coach) ? coachPine(coach, (await callSheetStore.list("calls")).map((d) => parse(d.body))) : null;
    if (!b) return void res.status(404).json({ message: "No such coach, or no call of theirs with levels in the last 10 days." });
    const { code, ...rest } = b;
    if (req.query.check) return void res.json(rest);
    if (!req.query.raw) return void res.json(b);
    res.setHeader("X-Levels-Hash", b.hash);
    res.type("text/plain").send(code);
  } catch (err) {
    fail(res, err);
  }
}

/** Documents that hold code: written only with CALL_SHEET_CODE_TOKEN, or by the owner's own import. */
export const CODE_META: readonly string[] = ["pinegen", "pinepost", "pinepatch", "tools", "addon"];

/** The document a write builds on. A read that came back empty for one that is there would have the write drop all it holds. */
async function standing(collection: string, id: string): Promise<{ body: string } | null> {
  const have = (await callSheetStore.get(collection, id)) ?? (await callSheetStore.get(collection, id, true));
  if (!have && (await callSheetStore.has(collection, id))) throw new Error(`${collection}/${id} could not be read`);
  return have;
}

/** Apply writes in order. An update merges top-level fields into what is there; a field given as null is removed. */
export async function applyCallWrites(writes: CallWrite[], now = new Date().toISOString(), mayWriteCode = false): Promise<{ collection: string; id: string; op: string; version: number | null }[]> {
  const out: { collection: string; id: string; op: string; version: number | null }[] = [];
  // The record of real orders is the sender's alone (server/propr-live.ts, server/coach-hl.ts, server/ownit-follow.ts): neither a task nor the page writes it.
  if (writes.some((w) => w.collection === "meta" && (w.id === "proprLive" || w.id === "hlCoach" || w.id === "ownitLive"))) throw Object.assign(new Error("the record of real orders cannot be written"), { status: 403 });
  const code = mayWriteCode ? undefined : writes.find((w) => w.collection === "meta" && CODE_META.includes(w.id));
  if (code) throw Object.assign(new Error(`meta/${code.id} is written with CALL_SHEET_CODE_TOKEN`), { status: 403 });
  for (const w of writes) {
    if (w.op === "delete") {
      await callSheetStore.remove(w.collection, w.id);
      out.push({ collection: w.collection, id: w.id, op: w.op, version: null });
      continue;
    }
    let data = w.data ?? {};
    if (w.op === "update") {
      const have = await standing(w.collection, w.id);
      const merged = { ...(have ? parse(have.body) : {}) };
      Object.entries(data).forEach(([k, v]) => {
        if (v === null) delete merged[k];
        else merged[k] = v;
      });
      data = merged;
    } else if (w.collection === "trades" && !("own" in data)) {
      // The reader's own stop and target live on the trade under `own`: a task rewriting the trade keeps them.
      const have = await standing(w.collection, w.id);
      const own = have ? parse(have.body).own : undefined;
      if (own && typeof own === "object") data = { ...data, own };
    }
    const body = JSON.stringify(data);
    if (body.length > 4_000_000) throw Object.assign(new Error(`${w.collection}/${w.id} is too large to keep`), { status: 413 });
    out.push({ collection: w.collection, id: w.id, op: w.op, version: await callSheetStore.set(w.collection, w.id, body, now) });
  }
  if (out.length) tellPage(writes.some((w) => w.collection === "candles"));
  // A coach's trade came in or changed: the senders look now.
  if (writes.some((w) => w.collection === "trades")) {
    wakeProprLive();
    wakeCoachHl();
  }
  void fetchNewSymbols(writes);
  return out;
}

/**
 * A trade on a symbol with no candles yet gets them now, not at the next price run up to ten minutes later:
 * a trade copied in and opened straight away showed "no price feed" for a coin that has one.
 */
const fetching = new Set<string>();
async function fetchNewSymbols(writes: CallWrite[]): Promise<void> {
  // Off where prices are off, and in the test runs, which have no venues to ask.
  if (!callSheetPricesEnabled() || process.env.VITEST) return;
  const symbols = new Set<string>();
  for (const w of writes) {
    if (w.collection !== "trades" || w.op === "delete") continue;
    const k = typeof w.data?.instrument === "string" ? w.data.instrument.trim().toUpperCase() : "";
    if (/^[A-Z0-9]{1,12}$/.test(k) && !fetching.has(k)) symbols.add(k);
  }
  let got = false;
  for (const k of Array.from(symbols)) {
    fetching.add(k);
    try {
      if (await callSheetStore.get("candles", k)) continue;
      got = !!(await refreshSymbol(k, "15m").catch(() => ({ doc: null }))).doc || got;
    } finally {
      fetching.delete(k);
    }
  }
  if (got) tellPage(true);
}

/**
 * Tell the open page, once for a burst: a batch of parsed posts writes calls
 * one by one, and each would otherwise refetch the whole sheet. Prices are a
 * word of their own, since only they need the candles, most of the weight.
 */
let pending: { timer: ReturnType<typeof setTimeout>; prices: boolean } | null = null;
function tellPage(prices: boolean): void {
  if (pending) {
    pending.prices ||= prices;
    return;
  }
  pending = {
    prices,
    timer: setTimeout(() => {
      const p = pending?.prices;
      pending = null;
      // The number the sheet is at: a page that already has it (its own save) need not fetch anything.
      notifyAll(p ? "callsheetprices" : "callsheet", () => ({ gen: callSheetGen.docs }));
    }, 400),
  };
}

const fail = (res: Response, err: any) => res.status(Number(err?.status) || 500).json({ message: String(err?.message ?? "That could not be saved.").slice(0, 300) });

export const tokenOnly = bearerOnly("CALL_SHEET_TOKEN");
/** The push door takes either token; only the code token, when it is one of its own, may write the documents that hold code. */
function pushToken(req: Request, res: Response, next: NextFunction): void {
  const code = process.env.CALL_SHEET_CODE_TOKEN ?? "";
  res.locals.mayWriteCode = code.length >= 24 && code !== process.env.CALL_SHEET_TOKEN && bearerMatches(req, code);
  if (res.locals.mayWriteCode) return next();
  tokenOnly(req, res, next);
}

/** The task's door, registered before the sign-in wall. The token is checked before a byte of the body is read. */
export function registerCallSheetPush(app: Express): void {
  app.post("/api/call-sheet/video-review", tokenOnly, express.json({limit:"2mb"}), publishReview);
  app.post("/api/call-sheet/push", pushToken, express.json({ limit: "25mb" }), async (req: Request, res: Response) => {
    const parsed = callPushSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: `Send {"writes":[{op, collection, id, data}]}: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`.slice(0, 300) });
    try {
      res.json({ written: await applyCallWrites(parsed.data.writes, undefined, res.locals.mayWriteCode === true) });
    } catch (err) {
      fail(res, err);
    }
  });

  /** The built "Levels" indicator, for the hourly task: the same file the page's button copies. */
  app.get("/api/call-sheet/indicator", tokenOnly, async (req: Request, res: Response) => {
    if (req.query.only != null) return sendCoachPine(req, res);
    // `?check=1`: only what the hourly push compares, without the 60 KB of code.
    if (req.query.check) {
      res.setHeader("Cache-Control", "private, no-store");
      try {
        const b = await pineIndicator();
        return void res.json({ hash: b.hash, bytes: b.bytes, build: b.build, levels: b.levels, trades: b.trades, patched: b.patched, notes: b.notes, generatedAt: b.generatedAt });
      } catch (err) {
        return void res.status(err instanceof PineError ? 503 : 500).json({ message: String((err as Error)?.message ?? err).slice(0, 300) });
      }
    }
    // `?raw=1`: the code alone, as text, to save straight to a file.
    if (req.query.raw) {
      try {
        const b = await pineIndicator();
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Levels-Hash", b.hash);
        return void res.type("text/plain").send(b.code);
      } catch (err) {
        return void res.status(err instanceof PineError ? 503 : 500).json({ message: String((err as Error)?.message ?? err).slice(0, 300) });
      }
    }
    return sendPine(res);
  });

  /** The "Call Sheet" TradingView watchlist as it should be now: {symbols, unknown}. */
  app.get("/api/call-sheet/watchlist", tokenOnly, async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await callSheetWatchlist());
    } catch (err) {
      res.status(err instanceof PineError ? 503 : 500).json({ message: String((err as Error)?.message ?? err).slice(0, 300) });
    }
  });

  /** What the reading of the coaches left undone (shared/call-gaps.ts): {gaps}. The run works the list down after each reading. */
  app.get("/api/call-sheet/gaps", tokenOnly, async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json({ gaps: await readCallGaps() });
    } catch (err) {
      fail(res, err);
    }
  });

  /** One document, a whole collection, or what changed in it since a time. `ids=1` lists ids and versions only. */
  app.get("/api/call-sheet/pull", tokenOnly, async (req: Request, res: Response) => {
    const collection = String(req.query.collection ?? "");
    if (!isCollection(collection)) return res.status(400).json({ message: `Which collection? One of ${CALL_COLLECTIONS.join(", ")}.` });
    const id = req.query.id == null ? null : String(req.query.id);
    if (id != null) {
      if (!callDocId.safeParse(id).success) return res.status(400).json({ message: "That is not a document id." });
      const d = await callSheetStore.get(collection, id);
      if (!d) return res.status(404).json({ message: "No such document." });
      return res.json({ collection, id, version: d.version, updatedAt: d.updatedAt, data: parse(d.body) });
    }
    if (req.query.ids) return res.json({ collection, docs: await callSheetStore.ids(collection) });
    const since = req.query.since == null ? undefined : String(req.query.since);
    const docs = await callSheetStore.list(collection, since);
    res.json({ collection, docs: docs.map((d) => ({ id: d.id, version: d.version, updatedAt: d.updatedAt, data: parse(d.body) })) });
  });
}

// `replace` is still accepted from older files and ignored: an import never empties anything.
const importSchema = z.object({ collections: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.unknown()))), replace: z.boolean().optional() });

/* ------------------------------ built once per change ----------------------------- */

/** Working documents the tasks read with the token, not the page: the indicator generator, the runbook with its scripts. */
const META_OUT = ["pinegen", "pinepost", "pinepatch", "tools", "rsWatchlist", "artifactSync", "coachCards", "addon", "pilot", "pilotOld", "propr", "proprLive", "hlCoach", "ownitLive", "gapsDone"];
/**
 * What the PC writes of a position's value as its price moves, every five minutes while a coach's wallet holds one.
 * No page shows it, and left in it made every open tab download the whole sheet each time: the sheet's tag is its text.
 */
const TRADE_OUT = ["unrealizedUsd", "positionUsd"];
const fingerprint = (text: string) => createHash("sha1").update(text).digest("base64url");
/** `hash` is taken from the text itself: the same documents have the same one after a restart. */
type SheetBuilt = { gen: number; json: string; hash: string; copy: Record<string, unknown> };
let sheetBuilt: SheetBuilt | null = null;
let sheetBuilding: Promise<SheetBuilt> | null = null;
let sheetBuildingGen = 0;
/** The page's documents as one JSON fragment, rebuilt only when a write moved the number. Two asks at once share one build. */
async function sheetDocs(): Promise<SheetBuilt> {
  const gen = callSheetGen.docs;
  if (sheetBuilt?.gen === gen) return sheetBuilt;
  if (sheetBuilding && sheetBuildingGen === gen) return sheetBuilding;
  sheetBuildingGen = gen;
  sheetBuilding = (async () => {
    const [calls, days, trades, videos, meta] = await Promise.all(["calls", "days", "trades", "videos", "meta"].map((c) => callSheetStore.list(c)));
    const docs = (rows: { id: string; body: string }[]) => rows.map((d) => ({ ...parse(d.body), id: d.id }));
    const forPage = (t: Record<string, unknown>) => (TRADE_OUT.forEach((k) => delete t[k]), t);
    const metaOut: Record<string, unknown> = {};
    meta.filter((d) => !META_OUT.includes(d.id)).forEach((d) => (metaOut[d.id] = parse(d.body)));
    // The copy task's bookkeeping: only when it last ran and copied, not its list of hashes.
    const sync = meta.find((d) => d.id === "artifactSync");
    const s = sync ? parse(sync.body) : {};
    const copy = { lastRunAt: (s.lastRunAt as string) ?? null, lastCopyAt: (s.lastCopyAt as string) ?? null, lastCopied: (s.lastCopied as number) ?? null };
    const daysOut: Record<string, unknown> = {};
    days.forEach((d) => (daysOut[d.id] = parse(d.body)));
    const json = `"calls":${JSON.stringify(docs(calls))},"days":${JSON.stringify(daysOut)},"trades":${JSON.stringify(docs(trades).map(forPage))},"videos":${JSON.stringify(docs(videos))},"meta":${JSON.stringify(metaOut)}`;
    // A write that landed while this was read moves the number again, so the next ask builds afresh.
    const built = { gen, json, hash: fingerprint(json), copy };
    if (callSheetGen.docs === gen) sheetBuilt = built;
    return built;
  })().finally(() => {
    sheetBuilding = null;
  });
  return sheetBuilding;
}

/**
 * A built answer compressed once and handed to every page that asks for that state. The sheet is over two megabytes
 * of text, most of the time it takes to answer is compressing it, and two open pages ask in the same moment.
 */
const brotli = promisify(zlib.brotliCompress);
const packed = new Map<string, { tag: string; body: Promise<Buffer> }>();
function packBuilt(name: string, tag: string, json: string): Promise<Buffer> {
  let kept = packed.get(name);
  if (kept?.tag !== tag) {
    const text = Buffer.from(json);
    const made = { tag, body: brotli(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: text.length } }) };
    packed.set(name, made);
    // One that failed is not kept for the next page.
    made.body.catch(() => packed.get(name) === made && packed.delete(name));
    kept = made;
  }
  return kept.body;
}
async function sendBuilt(req: Request, res: Response, name: string, tag: string, json: string): Promise<void> {
  res.setHeader("ETag", tag);
  res.type("application/json");
  res.vary("Accept-Encoding");
  if (!acceptsBrotli(req.headers["accept-encoding"])) return void res.send(json);
  const body = await packBuilt(name, tag, json);
  // Set after the wait: the compression layer leaves an answer that already names its encoding alone.
  res.setHeader("Content-Encoding", "br");
  res.end(body);
}

/**
 * Built ahead of the first page (warmCallSheet), and what the documents were just before. The server a deploy is
 * replacing goes on writing for a while after this one is up, and this one does not hear of it. So while that may
 * be (`left` without end) every ask first looks at the documents' versions again, one small query, and what was
 * built is used only when nothing was written since; otherwise it is let go and built now, as it always was. When
 * that time is over the server looks itself, whether or not a page asked, and tells the open pages if it found
 * something; the first ask after that looks once more, and then no more. Asks that come together share the look.
 */
type Ahead = "docs" | "candles";
const ahead: Record<Ahead, { stamp: string; left: number; look: Promise<boolean> | null } | null> = { docs: null, candles: null };
const SHEET_STAMP = ["calls", "days", "trades", "videos", "meta"];
const stampOf = (what: Ahead) => (what === "docs" ? callSheetStore.stamp(SHEET_STAMP, META_OUT.filter((id) => id !== "artifactSync")) : callSheetStore.seeCandles());
/**
 * True when the documents are not the ones last looked at: what was read and built is let go. For the sheet a write
 * of this server's own counts too. For the candles only another server's does, and the store lets go of those
 * documents alone (callSheetStore.seeCandles); all of them go at the first look, and at one that failed.
 */
function look(what: Ahead): Promise<boolean> {
  const a = ahead[what]!;
  a.look ??= stampOf(what)
    .catch(() => null)
    .then((now) => {
      a.look = null;
      if (now === a.stamp) return false;
      // Taken before whatever is read next, so a write in between shows at the next look. A look that failed keeps the old one.
      const first = a.stamp === "";
      a.stamp = now ?? a.stamp;
      if (what === "docs" || first || now == null) callSheetStore.reread(what);
      // The other open pages are told by whoever finds it: a later look finds nothing new. Not for a look that failed, or an outage would have the pages asking in a circle.
      if (now != null && !first) tellPage(what === "candles");
      return true;
    });
  return a.look;
}
function proven(what: Ahead): Promise<boolean> | void {
  const a = ahead[what];
  if (!a) return;
  if (a.look) return a.look;
  if (a.left < 1) return;
  a.left--;
  return look(what);
}

/** The page's answer as it stands: what its tag is, and its text. */
const sheetAnswerOf = (docs: SheetBuilt): { tag: string; json: string } => {
  const rest = `"copy":${JSON.stringify({ ...copyStatus(), ...docs.copy })},"tokenSet":${(process.env.CALL_SHEET_TOKEN ?? "").length >= 24}`;
  return { tag: `W/"cs-${fingerprint(docs.hash + rest)}"`, json: `{${docs.json},${rest},"gen":${docs.gen}}` };
};
const candlesTag = (gen: number) => `W/"cc-${gen}-${lastPriceRun?.at ?? 0}"`;
const candlesAnswerOf = (built: { gen: number; json: string }): { tag: string; json: string } => ({ tag: candlesTag(built.gen), json: `{"candles":${built.json},"prices":${JSON.stringify(lastPriceRun)}}` });
async function sheetAnswer(): Promise<{ tag: string; json: string }> {
  await proven("docs");
  return sheetAnswerOf(await sheetDocs());
}
async function candlesAnswer(): Promise<{ tag: string; json: string }> {
  await proven("candles");
  return candlesAnswerOf(await candlesJson());
}

/**
 * The two big answers every page asks for first (the sheet and every symbol's candles), built and compressed once
 * the server is up rather than by whoever comes first after a deploy: on half a core that was a second or two of
 * waiting, and the rest of that page load waited behind it. The sheet first, it is the smaller; a page that asks
 * meanwhile shares the build under way. Nothing is built that the first page would not build anyway.
 */
export async function warmCallSheet(proveAfterMs = 90_000): Promise<void> {
  try {
    // From the first moment, so an ask that comes during the build looks too, and nothing read before a look is kept past it.
    for (const what of ["docs", "candles"] as const) ahead[what] = { stamp: "", left: Infinity, look: null };
    for (const what of ["docs", "candles"] as const) {
      // Before the documents are read: a write in between then shows as a change, never as nothing.
      await look(what);
      const built = what === "docs" ? await sheetDocs().then(sheetAnswerOf) : await candlesJson().then(candlesAnswerOf);
      await packBuilt(what === "docs" ? "sheet" : "candles", built.tag, built.json);
    }
  } finally {
    // The replaced server is gone by now, and the first price run, which extends the candles kept here, is still to come.
    setTimeout(async () => {
      for (const what of ["docs", "candles"] as const) {
        const a = ahead[what];
        if (!a) continue;
        a.left = 1;
        // A page that asked before holds what was true then. Told here too when the look failed: this was the last one of its own accord.
        const was = a.stamp;
        if ((await look(what)) && a.stamp === was) tellPage(what === "candles");
      }
    }, proveAfterMs).unref();
  }
}

let candlesBuilt: { gen: number; json: string } | null = null;
let candlesBuilding: { gen: number; made: Promise<{ gen: number; json: string }> } | null = null;
/** Every symbol's quarter-hour candles as one JSON object, rebuilt only when the candles changed. Pages asking at once share one build. */
function candlesJson(): Promise<{ gen: number; json: string }> {
  const gen = callSheetGen.candles;
  if (candlesBuilt?.gen === gen) return Promise.resolve(candlesBuilt);
  if (candlesBuilding?.gen === gen) return candlesBuilding.made;
  const made = (async () => {
    // Only the names are listed; the documents come from what the store keeps (the price run has just written them).
    const ids = (await callSheetStore.ids("candles")).map((d) => d.id).filter((id) => !id.includes("@"));
    // Each document's own text, joined: none is read into numbers and written out again (callSheetStore.candleTexts).
    const texts = await callSheetStore.candleTexts(ids);
    const parts: string[] = [];
    // In the order an object's keys are written out, whole numbers first, so the answer is the text it always was.
    const whole = (id: string) => /^(0|[1-9]\d{0,9})$/.test(id) && Number(id) < 4294967295;
    for (const id of [...ids.filter(whole).sort((a, b) => Number(a) - Number(b)), ...ids.filter((id) => !whole(id))]) {
      const text = texts.get(id);
      if (text != null) parts.push(`${JSON.stringify(id)}:${text}`);
    }
    const built = { gen, json: `{${parts.join(",")}}` };
    if (callSheetGen.candles === gen) candlesBuilt = built;
    return built;
  })().finally(() => {
    if (candlesBuilding?.made === made) candlesBuilding = null;
  });
  candlesBuilding = { gen, made };
  return made;
}

let lastBuilt: { gen: number; json: string } | null = null;
let lastBuilding: { gen: number; made: Promise<{ gen: number; json: string }> } | null = null;
/**
 * Every symbol's document with its last bar alone (`?bars=last`), a few kilobytes: for the alerts, which run on
 * every page and read nothing of a symbol but where its price is. Built from the documents themselves, not from
 * the full answer, so a server no Call Sheet page is asking never puts that one together.
 */
function candlesLastJson(): Promise<{ gen: number; json: string }> {
  const gen = callSheetGen.candles;
  if (lastBuilt?.gen === gen) return Promise.resolve(lastBuilt);
  if (lastBuilding?.gen === gen) return lastBuilding.made;
  const made = (async () => {
    const out: Record<string, unknown> = {};
    const ids = (await callSheetStore.ids("candles")).map((d) => d.id).filter((id) => !id.includes("@"));
    const bodies = await callSheetStore.candleBodies(ids);
    let n = 0;
    for (const id of ids) {
      const body = bodies.get(id);
      if (body == null) continue;
      out[id] = lastBarOf(parse(body) as unknown as CandleDoc);
      // Megabytes of text to read for a few numbers: the server takes its other work in between.
      if (++n % 16 === 0) await new Promise((r) => setImmediate(r));
    }
    const built = { gen, json: JSON.stringify(out) };
    if (callSheetGen.candles === gen) lastBuilt = built;
    return built;
  })().finally(() => {
    if (lastBuilding?.made === made) lastBuilding = null;
  });
  lastBuilding = { gen, made };
  return made;
}

/** Past this many bars (a fifth of the whole) the full answer, compressed once for every page, is the better one. */
const DELTA_BARS = 30_000;
let deltaBuilt: { key: string; json: Promise<string | null> } | null = null;
/**
 * What changed in the candles after the number a page holds; null when it is not known or too much. One is kept: the
 * open pages all hold the same number. A write that lands meanwhile may be in it already, and is sent again next time.
 */
function candlesDelta(since: number, gen: number): Promise<string | null> {
  const key = `${since}-${gen}`;
  if (deltaBuilt?.key === key) return deltaBuilt.json;
  const build = async (): Promise<string | null> => {
    const ids = candlesChangedAfter(since);
    if (!ids) return null;
    const out: CandleDelta = { gen, changed: {}, removed: [] };
    let bars = 0;
    for (const id of ids) {
      const d = await callSheetStore.get("candles", id);
      if (!d) {
        out.removed.push(id);
        continue;
      }
      // Asked after the read, so it covers whatever was read.
      const cut = cutDoc(parse(d.body) as unknown as CandleDoc, candleFrom(id, since) ?? 0);
      bars += cut.doc.t?.length ?? 0;
      if (bars > DELTA_BARS) return null;
      out.changed[id] = cut;
    }
    return JSON.stringify(out).slice(1, -1);
  };
  const made = { key, json: build() };
  deltaBuilt = made;
  made.json.catch(() => deltaBuilt === made && (deltaBuilt = null));
  return made.json;
}

/** The page's door: the owner's, behind the wall. */
export function registerCallSheetRoutes(app: Express): void {
  app.use("/api/call-sheet", adminOnly);
  registerVenueLinks(app);
  registerPlaybook(app);
  registerIntakeReport(app);
  app.get("/api/call-sheet/video-reviews",listReviews);
  app.get("/api/call-sheet/video-reviews/:id",readReview);
  app.get("/api/call-sheet/audit", callAudit);
  app.get("/api/call-sheet/links", callLinksRoute);
  app.get("/api/call-sheet/accounts", accountsRoute);
  app.post("/api/call-sheet/accounts", sameTradeRoute);
  app.get("/api/call-sheet/brain-index", brainIndex);
  registerPilotRoutes(app);
  registerProprRoutes(app);
  registerProprLiveRoutes(app);
  registerProprDeskRoutes(app);
  registerCoachHlRoutes(app);
  registerOwnitFollowRoutes(app);
  registerHandedRoutes(app);

  /** Everything the page draws, but the candles (their own request: they are most of the weight) and the indicator's working document. */
  app.get("/api/call-sheet", async (req: Request, res: Response) => {
    // The documents are built into one string once per change. The tag names what is in the answer, not when it was
    // built: a restart, or a write that left the page's documents as they were, is a 304 and not the sheet again.
    // `gen` is this server's own count and stays out of the tag, so after a 304 the page may hold an older one
    // (client/src/lib/call-sheet.ts allows for it). When prices last ran is said with the candles.
    res.setHeader("Cache-Control", "private, no-cache");
    const { tag, json } = await sheetAnswer();
    if (req.headers["if-none-match"] === tag) return void res.status(304).end();
    await sendBuilt(req, res, "sheet", tag, json);
  });

  /**
   * The Trade Ticket add-on's newest version, kept in the sheet's meta ("addon": {version, zip as base64}) by a push
   * with the code token. Its code holds the owner's own rules, so it lives here and not in the repository. The
   * page compares it with the add-on that said hello and offers the download.
   */
  const addonDoc = async (): Promise<{ version: string; zip: string } | null> => {
    const d = (await callSheetStore.list("meta")).find((x) => x.id === "addon");
    const v = d ? parse(d.body) : null;
    return v && typeof v.version === "string" && typeof v.zip === "string" ? { version: v.version, zip: v.zip } : null;
  };
  app.get("/api/call-sheet/addon", async (_req: Request, res: Response) => {
    const a = await addonDoc();
    res.json({ version: a?.version ?? null });
  });
  app.get("/api/call-sheet/addon.zip", async (_req: Request, res: Response) => {
    const a = await addonDoc();
    if (!a) return res.status(404).json({ message: "No add-on stored." });
    res.setHeader("Content-Disposition", `attachment; filename="trade-ticket-${a.version.replace(/[^0-9.]/g, "")}.zip"`);
    res.type("application/zip").send(Buffer.from(a.zip, "base64"));
  });

  /** The "Levels" indicator built from the sheet as it is now, to paste into TradingView's Pine editor. */
  app.get("/api/call-sheet/pine", async (_req: Request, res: Response) => sendPine(res));

  // The page asks for every symbol it holds, in the order of the alphabet: one past the end would have no price now and no word that it has none.
  const LIVE_SYMBOLS = 1000;
  /** The price now of the symbols asked for, where it can be had cheaply: laid over the last candle by the page between price runs. */
  app.get("/api/call-sheet/last", async (req: Request, res: Response) => {
    const symbols = Array.from(new Set(String(req.query.symbols ?? "").toUpperCase().split(","))).filter((k) => /^[A-Z0-9]{1,12}$/.test(k)).slice(0, LIVE_SYMBOLS);
    res.setHeader("Cache-Control", "private, no-store");
    if (typeof req.query.coins === "string") {
      res.json(await orderMids(req.query.coins.split(",").slice(0, 120)));
      return;
    }
    res.json(symbols.length ? await livePrices(symbols).catch(() => ({ at: Date.now(), last: {} })) : { at: Date.now(), last: {} });
  });

  /**
   * The quarter-hour candles of every symbol, or with `?since=` what changed in them after that number, or with
   * `?bars=last` the last bar of each alone; `?tf=` and `?symbol=` for one symbol at another timeframe, read fresh.
   */
  app.get("/api/call-sheet/candles", async (req: Request, res: Response) => {
    const symbol = req.query.symbol == null ? null : String(req.query.symbol).toUpperCase();
    const tf = String(req.query.tf ?? "15m");
    if (symbol) {
      if (!/^[A-Z0-9]{1,12}$/.test(symbol) || !["5m", "15m", "1h", "1d"].includes(tf)) return res.status(400).json({ message: "Which symbol, at 5m, 15m, 1h or 1d?" });
      const r = await pageCandles(symbol, tf as "5m" | "15m" | "1h" | "1d");
      return res.json({ symbol, tf, candles: r.doc, error: r.error });
    }
    res.setHeader("Cache-Control", "private, no-cache");
    if (req.query.bars === "last") {
      await proven("candles");
      const built = await candlesLastJson();
      const tag = `W/"cl-${built.gen}-${lastPriceRun?.at ?? 0}"`;
      if (req.headers["if-none-match"] === tag) return void res.status(304).end();
      return void (await sendBuilt(req, res, "candles-last", tag, `{"candles":${built.json},"prices":${JSON.stringify(lastPriceRun)}}`));
    }
    const since = /^\d{1,15}$/.test(String(req.query.since ?? "")) ? Number(req.query.since) : null;
    if (since != null) {
      // What another server wrote is noted first, so it is among what changed.
      await proven("candles");
      const gen = callSheetGen.candles;
      const delta = await candlesDelta(since, gen);
      if (delta) return void (await sendBuilt(req, res, "candles-delta", `W/"cd-${since}-${gen}-${lastPriceRun?.at ?? 0}"`, `{${delta},"prices":${JSON.stringify(lastPriceRun)}}`));
    }
    if (req.headers["if-none-match"] === candlesTag(callSheetGen.candles)) return res.status(304).end();
    const { tag, json } = await candlesAnswer();
    await sendBuilt(req, res, "candles", tag, json);
  });

  /** Read the prices now. Answered when the run is done. */
  app.post("/api/call-sheet/prices/refresh", async (_req: Request, res: Response) => {
    try {
      res.json(await refreshCallSheetPrices());
    } catch (err) {
      fail(res, err);
    }
  });

  /** Start the copy from the old page now, rather than at the next hour. Answers once the run has started, not when it is done. */
  app.post("/api/call-sheet/refresh", async (_req: Request, res: Response) => {
    try {
      res.json(await fireCopyTask());
    } catch (err) {
      fail(res, err);
    }
  });

  /** Start the reader's PC on the videos asked for, now. Says whether it started; when not, they wait for the PC's next run. */
  app.post("/api/call-sheet/pc-run", async (_req: Request, res: Response) => {
    res.json(await firePcTask());
  });

  /** The reader's own choices: which coaches count, what is hidden or dismissed, a video seen, a trade closed by hand. */
  app.put("/api/call-sheet/docs/:collection/:id", async (req: Request, res: Response) => {
    const collection = String(req.params.collection);
    const id = String(req.params.id);
    if (!isCollection(collection) || !callDocId.safeParse(id).success || !pageMayWrite(collection, id)) return res.status(400).json({ message: "That document is not the page's to write." });
    const body = req.body as { data?: unknown; merge?: unknown };
    if (!body?.data || typeof body.data !== "object" || Array.isArray(body.data)) return res.status(400).json({ message: "Send {data: {...}}." });
    try {
      const [w] = await applyCallWrites([{ op: body.merge ? "update" : "set", collection, id, data: body.data as Record<string, unknown> }]);
      res.json({ ...w, gen: callSheetGen.docs });
    } catch (err) {
      fail(res, err);
    }
  });

  /**
   * The history: every collection as {id: document}. Safe to run again with a newer export: each document is written
   * over the one with its id, nothing is emptied or duplicated, and the reader's own choices made here (who gives the
   * day's levels, what is hidden) are merged with the file's rather than replaced.
   */
  app.post("/api/call-sheet/import", async (req: Request, res: Response) => {
    const parsed = importSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Send {collections: {calls: {id: document}, …}}." });
    const writes: CallWrite[] = [];
    for (const [collection, docs] of Object.entries(parsed.data.collections)) {
      if (!isCollection(collection)) return res.status(400).json({ message: `"${collection}" is not one of the Call Sheet's collections.` });
      for (const [id, data] of Object.entries(docs)) {
        if (!callDocId.safeParse(id).success) return res.status(400).json({ message: `"${id.slice(0, 60)}" is not a document id.` });
        writes.push({ op: collection === "meta" && ((PAGE_META as readonly string[]).includes(id) || id === "sources") ? "update" : "set", collection, id, data });
      }
    }
    if (!writes.length) return res.status(400).json({ message: "There is nothing in that file." });
    try {
      await applyCallWrites(writes, undefined, true);
      res.json({ imported: await callSheetStore.count() });
    } catch (err) {
      fail(res, err);
    }
  });
}
