/**
 * The trial: paste a Hyperliquid wallet, get a journal.
 *
 * No key, no sign-up. A wallet's fills and orders are public, and the venue
 * sync already turns them into trades with their stops, targets and the
 * story of how each was managed. So the trial is the sync pointed at a
 * journal made for the wallet, and a visitor let in to look at it.
 *
 *   POST /api/trial {address}  makes (or finds) the wallet's journal, queues
 *                              its import, and signs the visitor in to it on
 *                              a session marked as a guest: read-only.
 *   GET  /api/trial/status     where the import stands.
 *
 * What protects the venue's limit, which is per server IP and shared with
 * everything else this server reads: imports run one at a time (two at
 * most), on the background lane of the weight budget; a wallet read in the
 * last hour is not read again; one visitor IP may start a few a day; and
 * only the latest TRIAL_TRADES positions are written. Each import is two or
 * three requests; the [meter] line counts them as trial:userFills and
 * trial:historicalOrders.
 *
 * A trial journal is deleted TRIAL_KEEP_DAYS after its last visit unless its
 * visitor signs up, in which case its trades move into their account
 * (server/auth.ts → adoptGuest). AI features are for signed-up accounts: a
 * guest session can read, never post, so nothing it does is billed.
 *
 * TRIAL=off turns the door off.
 */
import express, { type Express, type Request, type Response } from "express";
import { ImportQueue, WindowCap, shortWallet, trialAddress } from "@shared/trial";
import { loggableError } from "./errors";
import { syncWallet } from "./hl-sync";
import { emptySync, oneAtATime } from "./venue-sync";
import { accounts, storageFor } from "./storage";
import { TRIAL_ACCOUNT, deleteGuest, expiredGuests, guestByWallet, guestFor, guestStillThere, isGuest, markGuestSynced } from "./trial-store";

declare module "express-session" {
  interface SessionData {
    /** This session is a visitor in a trial journal: read-only. */
    guest?: boolean;
  }
}

const envNum = (name: string, dflt: number, min: number, max: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && process.env[name] !== "" && process.env[name] != null ? Math.min(max, Math.max(min, n)) : dflt;
};

export const trialEnabled = (): boolean => (process.env.TRIAL ?? "on").toLowerCase() !== "off";
/** The latest positions written per wallet: enough to see the journal work, quick to read and write. */
export const TRIAL_TRADES = envNum("TRIAL_TRADES", 25, 1, 500);
export const TRIAL_KEEP_DAYS = envNum("TRIAL_KEEP_DAYS", 7, 1, 90);
const PER_IP_PER_DAY = envNum("TRIAL_IMPORTS_PER_IP", 5, 1, 1000);
const CONCURRENCY = envNum("TRIAL_CONCURRENCY", 1, 1, 2);
const QUEUE_MAX = envNum("TRIAL_QUEUE_MAX", 20, 1, 500);
/** A wallet read this recently is not read again. */
const FRESH_MS = envNum("TRIAL_FRESH_MINUTES", 60, 1, 24 * 60) * 60_000;
const DAY = 24 * 60 * 60_000;

export interface ImportResult {
  trades: number;
  fills: number;
  ms: number;
}

const queue = new ImportQueue<ImportResult>(CONCURRENCY, QUEUE_MAX);
const perIp = new WindowCap(PER_IP_PER_DAY, DAY);

/** Read a wallet into its trial journal. One per guest at a time, under the trial's own lock (only the trial writes a guest journal). */
async function importWallet(userId: number, wallet: string): Promise<ImportResult> {
  const t0 = Date.now();
  const row = emptySync(TRIAL_ACCOUNT);
  const wrote = await oneAtATime(`hl:${userId}`, async () => {
    // Signed up or swept while it waited in line: the journal is gone, and nothing is written for it.
    if (!(await guestStillThere(userId))) return false;
    await syncWallet(storageFor(userId), row, wallet, { maxTrades: TRIAL_TRADES, ask: { lane: "background", meter: "trial" } });
    await markGuestSynced(userId);
    return true;
  });
  if (!wrote) return { trades: 0, fills: 0, ms: Date.now() - t0 };
  const ms = Date.now() - t0;
  const trades = row.created + row.updated + row.unchanged + row.claimed;
  console.log(`[trial] ${shortWallet(wallet)}: ${trades} trades (${row.created} new) from ${row.fills} fills in ${ms} ms`);
  return { trades, fills: row.fills, ms };
}

function enqueue(userId: number, wallet: string): boolean {
  return queue.add(wallet, () => importWallet(userId, wallet));
}

const fresh = (syncedAt: string | null | undefined, now = Date.now()) => Boolean(syncedAt) && now - Date.parse(syncedAt!) < FRESH_MS;

export interface TrialStatus {
  wallet: string;
  /** When the journal is deleted unless they sign up. */
  until: string | null;
  state: "queued" | "running" | "done" | "failed";
  ahead: number;
  trades: number | null;
  error: string | null;
  /** The limits the page states. */
  limit: number;
  /** Read before: the journal has trades to show while a new read waits or fails. */
  synced: boolean;
}

/** The state of a guest's import, re-queued if the server restarted before it ran. */
export async function trialStatus(userId: number): Promise<TrialStatus | null> {
  const u = await accounts.byId(userId);
  if (!u || !isGuest(u)) return null;
  const wallet = u.guestWallet!;
  let v = queue.view(wallet);
  if (!v && !u.guestSyncedAt) {
    // Queued before a restart and lost with it: in line again, on nobody's quota.
    enqueue(userId, wallet);
    v = queue.view(wallet);
  }
  const state = v?.state ?? "done";
  return {
    wallet,
    until: u.guestUntil,
    state,
    ahead: v?.ahead ?? 0,
    trades: v?.result?.trades ?? null,
    error: state === "failed" ? "The venue could not be read just now. Try again in a minute." : null,
    limit: TRIAL_TRADES,
    synced: Boolean(u.guestSyncedAt),
  };
}

const BUSY = "Many wallets are being read right now. Try again in a minute.";

/** Whose IP: behind Render's proxy, the one it forwarded (trust proxy is set in production). */
const ipOf = (req: Request) => {
  const ip = (req.ip || req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
  // One IPv6 visitor holds a whole /64: counted as one.
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
};

/** The trial's door. Registered before the sign-in wall. */
export function registerTrialDoor(app: Express): void {
  // A link to hand out: the start page, where the field is.
  app.get("/try", (_req: Request, res: Response) => (trialEnabled() ? res.redirect("/") : res.status(404).send("Not found")));
  // Before the wall, where nothing else reads a body: an address and no more.
  app.post("/api/trial", express.json({ limit: "1kb" }), async (req: Request, res: Response) => {
    if (!trialEnabled()) return res.status(404).json({ message: "Not found" });
    const wallet = trialAddress(req.body?.address);
    if (!wallet) return res.status(400).json({ message: "That is not a Hyperliquid address: 0x and 40 hex characters." });

    // Someone signed in to a real journal stays in it: the trial is for visitors.
    if (req.session?.userId && !req.session.guest && !req.session.demo) {
      const me = await accounts.byId(req.session.userId);
      if (me && !isGuest(me)) return res.status(409).json({ message: "You are signed in. Add the wallet to an account in Settings instead." });
    }

    try {
      // The limits first, from what is already there: a visitor turned away leaves nothing behind.
      const known = await guestByWallet(wallet);
      const needsImport = !fresh(known?.guestSyncedAt) && !queue.busy(wallet);
      const ip = ipOf(req);
      if (needsImport) {
        if (!perIp.allows(ip)) {
          const mins = Math.ceil((perIp.freeAt(ip) - Date.now()) / 60_000);
          return res.status(429).json({ message: `That is ${PER_IP_PER_DAY} wallets today from here. Try again in ${mins > 90 ? `${Math.ceil(mins / 60)} hours` : `${mins} minutes`}.` });
        }
        if (queue.full) return res.status(503).json({ message: BUSY });
      }
      const until = new Date(Date.now() + TRIAL_KEEP_DAYS * DAY);
      const user = await guestFor(wallet, until);
      if (needsImport && !queue.busy(wallet)) {
        if (!enqueue(user.id, wallet)) return res.status(503).json({ message: BUSY });
        perIp.take(ip);
      }
      req.session.regenerate((err) => {
        if (err) return res.status(500).json({ message: "Could not start a session." });
        req.session.userId = user.id;
        req.session.guest = true;
        req.session.save(() => res.json({ ok: true }));
      });
    } catch (err) {
      console.error(`[trial] ${loggableError(err)}`);
      res.status(500).json({ message: "Could not open a journal for that wallet just now." });
    }
  });
}

/** Behind the wall: the guest's own import. */
export function registerTrialRoutes(app: Express): void {
  app.get("/api/trial/status", async (req: Request, res: Response) => {
    const s = req.session?.guest && req.userId ? await trialStatus(req.userId) : null;
    if (!s) return res.status(404).json({ message: "Not a trial journal" });
    res.json(s);
  });
}

/** Trial journals past their date, deleted. Hourly. */
export async function sweepTrials(now = new Date()): Promise<number> {
  const ids = await expiredGuests(now);
  for (const id of ids) {
    try {
      await deleteGuest(id);
    } catch (err) {
      console.error(`[trial] could not delete trial journal ${id}: ${loggableError(err)}`);
    }
  }
  if (ids.length) console.log(`[trial] deleted ${ids.length} expired trial journal${ids.length === 1 ? "" : "s"}`);
  return ids.length;
}

let sweeper: NodeJS.Timeout | null = null;
export function startTrialSweep(everyMs = 60 * 60_000): void {
  if (sweeper) return;
  const run = () => void sweepTrials().catch((err) => console.error(`[trial] sweep: ${loggableError(err)}`));
  setTimeout(run, 60_000).unref();
  sweeper = setInterval(run, everyMs);
  sweeper.unref();
}
