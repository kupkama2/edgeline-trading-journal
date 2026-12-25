/** The journal's trades: list, log, edit, delete, import and export, their fills and their screenshots. */
import type { Express } from "express";
import { loggableError } from "./errors";
import { accounts } from "./storage";
import { store } from "./request-store";
import { ensureCatalogue } from "./outcomes";
import { backfillEntryTypes } from "./entry-backfill";
import { notify, streamsFull, subscribe } from "./events";
import { chartsWanted } from "./chart-warm";
import { formatGate, gateRecordSchema, redAnswers } from "@shared/gate";
import {
  collapseToInstrument,
} from "@shared/binance";
import type { InsertTrade, TradeWithTags } from "@shared/schema";
import {
  insertTradeSchema,
  updateTradeSchema,
  missingRisk,
  promoteScalp,
  lifecycleConflict,
  addTradeImageSchema,
  addFillSchema,
  directionEnum,
  sizeUnitEnum,
} from "@shared/schema";
import { exclusiveVerdict } from "@shared/well-traded";
import {
  contractFor,
  lastPointValueFor,
  looksLikeFuturesContract,
  normalizeSymbol,
  splitTypedSymbol,
  pointValueFor,
} from "@shared/symbols";
import {
  RATIONALE_PROMPT,
} from "./prompts";
import { tradesToCsv } from "@shared/csv";
import { validateFill } from "@shared/fills";
import { z } from "zod";
import { formatPricePair } from "@shared/price-pair";
import { noteNeedsRead } from "@shared/note-read";
import { normalizeSetupTags } from "@shared/setups";
import { splitSourceFromTags } from "@shared/sources";
import { overSpendLimit, overDailyLimit, extractJson, callLLM, readNoteOf } from "./llm";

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
 * The instrument an imported row belongs to, as the entry card files it: BTCUSDT is BTC, MNQU6 is NQ. Rows already
 * in the journal are read through it too: an earlier import stored the pair as written, and comparing the raw text
 * would let a second upload double the history.
 */
function instrumentReader(cat: Parameters<typeof collapseToInstrument>[1]): (raw: string) => string {
  const known = new Map<string, string>();
  return (raw) => {
    let is = known.get(raw);
    if (is == null) known.set(raw, (is = splitTypedSymbol(raw).contract ? normalizeSymbol(raw) : collapseToInstrument(normalizeSymbol(raw), cat)));
    return is;
  };
}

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
        pointValue: z.number().positive().nullable().optional(),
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
  if (!why || why === (beforeWhy ?? "").trim() || !req.userId || overSpendLimit(req.userId) || overDailyLimit(req)) return false;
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
  if (!noteNeedsRead(t) || !req.userId || overSpendLimit(req.userId) || overDailyLimit(req)) return false;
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

/** The tag each account's list last went out with, and the state of the database it was made from. No list is kept. */
const listTags = new Map<number, { mark: string; tag: string; at: number }>();
/** A mark is not believed for longer: the row versions it is made of come round again after four billion writes. */
const MARK_MS = 24 * 3_600_000;

export function registerTradeRoutes(app: Express): void {
  app.get("/api/trades", async (req, res) => {
    // The journal being read is the cue for its charts: warmed for the people who are here (server/chart-warm.ts).
    if (req.userId != null) chartsWanted(req.userId);
    // Revalidated, never reused blind: the framework tags the reply, and a journal that has not changed since a tab last asked is answered with a 304 and no body.
    res.setHeader("Cache-Control", "private, no-cache");
    const s = store(req);
    // "Not changed" is answered from the rows' own version numbers: the journal used to be read and written out whole to find that out.
    const known = req.headers["if-none-match"] ? listTags.get(s.userId) : undefined;
    if (known && Date.now() - known.at < MARK_MS && known.mark === (await s.tradesMark())) {
      res.setHeader("ETag", known.tag);
      if (req.fresh) return res.status(304).end();
      res.removeHeader("ETag");
    }
    const { mark, list } = await s.listTradesMarked();
    res.json(list);
    listTags.set(s.userId, { mark, tag: String(res.getHeader("ETag")), at: Date.now() });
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

  /** The page told when the record changes (server/events.ts). */
  app.get("/api/events", (req, res) => {
    if (!req.userId) return res.status(401).json({ message: "No account on request" });
    // Nothing in the demo journal changes, and every visitor shares its one account: no stream, and a 204 tells the page not to ask again.
    if ((req as any).session?.demo === true) return res.status(204).end();
    // A page whose line was refused asks why before opening another: what a stream would be told, without holding one.
    if (req.method === "HEAD") return res.status(streamsFull(req.userId) ? 204 : 200).end();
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
    // MNQ corrected to NQ is the same instrument at ten times the size, so a different contract re-derives too.
    const contractChanged =
      typedEdit != null && typedEdit !== (existing.contract || existing.symbol) && (split!.contract != null || existing.contract != null);
    const rederive = parsed.data.trade.pointValue == null && (instrumentChanged || contractChanged);
    const remembered = rederive ? lastPointValueFor(typedEdit, await store(req).pointValueHistory()) : null;

    const trade = typedEdit
      ? {
          ...parsed.data.trade,
          ...(rederive ? { pointValue: pointValueFor(typedEdit, remembered) } : {}),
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
    const instrumentOf = instrumentReader(await ensureCatalogue().catch(() => []));
    const waiting = (await store(req).listOnOrWaiting()).filter((t) => t.status === "pending");
    const rows = parsed.data.trades.map((c) => ({
      styleId: parsed.data.styleId ?? null,
      symbol: instrumentOf(c.symbol),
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
    const fresh = rows.filter((r) => !waiting.some((t) => instrumentOf(t.symbol) === r.symbol && t.direction === r.direction && sameNumber(t.entryPrice, r.entryPrice) && sameNumber(t.size, r.size) && (t.sizeUnit ?? "base") === r.sizeUnit));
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

  app.delete("/api/fills/:id", async (req, res) => {
    await store(req).deleteFill(Number(req.params.id));
    res.status(204).end();
  });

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

    const instrumentOf = instrumentReader(await ensureCatalogue().catch(() => []));
    const rows = parsed.data.trades.map((c) => {
      const closed = c.exitPrice != null;
      return {
        styleId: parsed.data.styleId ?? null,
        symbol: instrumentOf(c.symbol),
        pointValue: c.pointValue ?? pointValueFor(c.symbol),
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
    const fresh = rows.filter((r) => !have.some((t) => instrumentOf(t.symbol) === r.symbol && t.direction === r.direction && Date.parse(t.entryTime) === Date.parse(r.entryTime) && sameNumber(t.entryPrice, r.entryPrice) && sameNumber(t.size, r.size)));
    const created = await store(req).createTrades(fresh as InsertTrade[]);
    res.status(201).json({ imported: created.length, skipped: rows.length - fresh.length });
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
}
