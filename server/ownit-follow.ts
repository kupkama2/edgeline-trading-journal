/**
 * The record behind Propr's trades on Ownit (shared/ownit-follow.ts), and what the browser asks of it. This server
 * never reaches Ownit: the one browser it was started in reads Ownit's page through the add-on, posts that here, and
 * is given at most one step to do. A step is saved as handed out before it is given, so none is given twice.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { emptyFollow, newsOf, followNext, followResult, followQuiet, pageOf, running, type OwnitLive, type OwnitSnap } from "@shared/ownit-follow";
import { seeOwn } from "@shared/ownit-own";
import { sql } from "./db";
import { readLive } from "./propr-live";
import { callSheetStore } from "./storage";
import { sendTelegram } from "./telegram";
import { planLines, type AlertChart } from "./alert-chart";

/** Its own: 7_205_512 is the Propr sender's, 7_205_513 the Hyperliquid coaches'. */
const LOCK = 7_205_514;
const said = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 200);

/** The record, always from the database. One that cannot be read is an error, never an empty one. */
export async function readFollow(): Promise<OwnitLive> {
  const [row] = await sql<{ body: string | null }[]>`SELECT (SELECT body FROM call_sheet_docs WHERE collection = 'meta' AND id = 'ownitLive') AS body`;
  if (!row) throw new Error("meta/ownitLive could not be read");
  if (row.body == null) return emptyFollow();
  const d = JSON.parse(row.body) as OwnitLive;
  if (!Array.isArray(d.trades)) throw new Error("meta/ownitLive is not readable");
  return d;
}
/** The market a piece of news is about, with where its trade got in: its stop is not drawn, the news may be that it is not there. */
function chartOf(d: OwnitLive, news: string): AlertChart | undefined {
  const t = newsOf(d, news);
  return t && { coin: t.coin, draw: () => ({ lines: planLines({ entry: t.fill ?? t.entry }), since: t.at }) };
}
/** Work that has the lock, or had it until its connection dropped, has not ended. */
let underWay = false;
/** Read, change and save it as the only one doing so. Null when another is at it. */
async function change<T>(fn: (d: OwnitLive) => Promise<T> | T, needed: (got: T) => boolean = () => true): Promise<T | null> {
  if (underWay) return null;
  const work = async () => {
    const d = await readFollow();
    const halted = d.halted;
    const out = await fn(d);
    if (!needed(out)) return { out };
    const news = [...(d.halted && d.halted !== halted ? [`switched off, ${d.halted}`] : []), ...(d.news ?? [])];
    d.news = undefined;
    await callSheetStore.set("meta", "ownitLive", JSON.stringify(d), new Date().toISOString());
    for (const x of news) void sendTelegram(`Ownit: ${x}`, { chart: chartOf(d, x) }).catch(() => false);
    return { out };
  };
  let mine: Promise<{ out: T }> | null = null;
  let dropped = false;
  // As Propr's `alone`: the driver writes the end of this to its connection, and on one that has dropped that throws
  // where nothing can catch it and ends the server. Such a one is never ended, and what the work gave is the answer.
  const got = (await sql
    .begin(async (tx) => {
      try {
        const [row] = await tx<{ got: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}) AS got`;
        if (!row?.got || underWay) return null;
        underWay = true;
        mine = work().finally(() => {
          underWay = false;
        });
        return await mine;
      } catch (err) {
        // It may be the drop itself, heard here a moment before `dropped` is set.
        await new Promise((r) => setTimeout(r, 100));
        throw err;
      } finally {
        if (dropped) await new Promise(() => {});
      }
    })
    .catch((err) => {
      dropped = true;
      if (mine) return mine;
      throw err;
    })) as { out: T } | null;
  return got && got.out;
}

/** The owner's own trades there. Only for show: it never keeps a step from being given. */
function see(d: OwnitLive, snap: OwnitSnap, now: number): void {
  const closed = d.own?.closed;
  try {
    seeOwn(d, snap, now);
  } catch (err) {
    // What is on is read again; what has ended could not be.
    d.own = closed?.length ? { at: 0, list: [], closed } : undefined;
    console.error(`[ownit] own trades: ${said(err)}`);
  }
}

/** The browser it runs in may be closed, and then nothing asks: looked at here every minute. */
export function startOwnitWatch(everyMs = 60_000): void {
  setInterval(() => {
    void readFollow()
      .then((d) => (followQuiet(d, Date.now()) ? change((x) => followQuiet(x, Date.now()), (said) => said) : null))
      .catch((err) => console.error(`[ownit] ${said(err)}`));
  }, everyMs).unref();
}

const px = z.number().finite().nonnegative();
const shown = z.string().max(30).regex(/^\d+(\.\d+)?$/);
const market = { coin: z.string().min(1).max(40), long: z.boolean(), size: px };
const snapshot = z.object({
  account: z.string().min(4).max(60),
  size: z.number().positive(),
  equity: z.number().positive(),
  room: px,
  positions: z.array(z.object({ ...market, entry: shown, mark: shown, stop: shown.nullable(), target: shown.nullable() })).max(200),
  orders: z.array(z.object({ ...market, kind: z.enum(["limit", "stop", "target", "close", "other"]), filled: z.number().min(0).max(1), price: shown.nullable(), stop: shown.nullable(), target: shown.nullable() })).max(500),
});
const runner = z.string().min(8).max(64);
const press = z.discriminatedUnion("do", [
  z.object({ do: z.literal("start"), runner, snap: snapshot }),
  z.object({ do: z.literal("stop") }),
  z.object({ do: z.literal("seen"), snap: snapshot }),
  z.object({ do: z.literal("missed"), text: z.string().min(1).max(200) }),
  z.object({ do: z.literal("next"), runner, snap: snapshot, expiry: z.literal(true).optional() }),
  z.object({ do: z.literal("result"), runner, id: z.string().max(60), result: z.object({ ok: z.boolean(), text: z.string().max(2000), pressed: z.boolean().optional(), submitted: z.boolean().optional(), none: z.boolean().optional() }) }),
]);

export function registerOwnitFollowRoutes(app: Express): void {
  app.get("/api/call-sheet/ownit/live", async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-cache");
    try {
      const d = await readFollow();
      res.json({ on: d.on, halted: d.halted ?? null, note: d.note ?? null, runner: d.runner, readAt: d.readAt ?? null, equity: d.equity ?? null, room: d.room ?? null, page: d.page ?? null, missed: d.missed ?? null, own: d.own ?? null, trades: d.trades, skipped: d.on ? d.skipped ?? [] : [] });
    } catch (err) {
      res.status(502).json({ message: said(err) });
    }
  });
  app.post("/api/call-sheet/ownit/live", async (req: Request, res: Response) => {
    const want = press.safeParse(req.body);
    if (!want.success) return res.status(400).json({ message: "That could not be read." });
    const w = want.data;
    try {
      const answer = await change<{ message?: string; step?: unknown }>(async (d) => {
        const now = Date.now();
        if (w.do === "stop") {
          d.on = false;
          return {};
        }
        if (w.do === "missed") {
          // Another browser may read it well: only what came after the last reading is told.
          if (!d.on && !running(d).length) d.missed = { at: now, text: w.text };
          return {};
        }
        if (w.do === "seen") {
          // Followed trades are read by the browser they were started in, and by no other.
          if (d.on || running(d).length) return { message: "Ownit is being followed." };
          // Browsers may be signed in to different accounts: they do not take turns while there is something to show of one.
          if (d.page && d.page.positions.length + d.page.orders.length && d.page.account !== w.snap.account && now - d.page.at < 12 * 3600_000) return { message: "Another Ownit account is shown." };
          d.page = pageOf(w.snap, now);
          see(d, w.snap, now);
          return {};
        }
        if (w.do === "start") {
          if (d.account && d.account !== w.snap.account) {
            if (d.on) return { message: "Ownit shows another account than it was started on. Stop first." };
            // Those stay with their own stops and targets where they are.
            for (const t of running(d)) Object.assign(t, { state: "done", doneAt: 0, why: "on another Ownit account" });
          }
          if (!d.on) d.from = now;
          d.page = pageOf(w.snap, now);
          Object.assign(d, { on: true, runner: w.runner, account: w.snap.account, size: w.snap.size, halted: undefined, flat: undefined, low: 0, note: undefined, wanted: {} });
          see(d, w.snap, now);
          return {};
        }
        if (d.runner !== w.runner) return { message: "Ownit is followed from another browser." };
        if (w.do === "result") {
          followResult(d, w.id, w.result, now);
          return {};
        }
        if (!w.expiry) return { message: "Reload Edgeline to continue with expiring Ownit instructions." };
        const live = await readLive(true);
        if (!live) return { step: null };
        const step = followNext(d, live, w.snap, now);
        if (d.account === w.snap.account) see(d, w.snap, now);
        return { step };
      });
      if (!answer) return res.status(409).json({ message: "Busy. Try again." });
      if (answer.message) return res.status(409).json({ message: answer.message });
      res.json(answer);
    } catch (err) {
      res.status(502).json({ message: said(err) });
    }
  });
}
