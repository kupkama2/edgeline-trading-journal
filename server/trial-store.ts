/**
 * Trial journals in the database: one per wallet, deleted after a few days
 * unless the visitor signs up, and moved into their own account if they do.
 *
 * A trial journal is an ordinary account (users row, seeded styles and tags,
 * one account named after the venue holding the wallet) with a `guest_wallet`
 * and a `guest_until`. Being ordinary is the point: every page reads it the
 * way it reads anybody's journal, and the sync writes it the way it writes
 * anybody's. Its Google id is `guest:<wallet>`, which no Google account can
 * ever have, so nobody signs in to it except through the trial's own door.
 */
import { and, eq, inArray, isNotNull, lt, sql as sqlx } from "drizzle-orm";
import { accountSettings, trades, users, type TradeWithTags, type User } from "@shared/schema";
import { findClaim, venueTradeOfRow } from "@shared/claim";
import { parseTerminalRef } from "@shared/terminal";
import { db, sql } from "./db";
import { accounts, forgetAccountSettings, storageFor } from "./storage";
import { oneAtATime } from "./venue-sync";

/** The name of the account a trial's trades are written under. Names "Hyperliquid", so the journal knows its venue. */
export const TRIAL_ACCOUNT = "Hyperliquid";
const subFor = (wallet: string) => `guest:${wallet.toLowerCase()}`;
export const isGuest = (u: Pick<User, "guestWallet"> | null | undefined): boolean => Boolean(u?.guestWallet);

export async function guestByWallet(wallet: string): Promise<User | undefined> {
  return accounts.byGoogleSub(subFor(wallet));
}

/** The trial journal for a wallet, made if there is none, kept until `until`. */
export async function guestFor(wallet: string, until: Date): Promise<User> {
  const w = wallet.toLowerCase();
  let user = await guestByWallet(w);
  if (!user) {
    try {
      user = await accounts.create({ googleSub: subFor(w), email: `trial-${w.slice(2, 10)}@edgeline.invalid`, name: `${w.slice(0, 6)}…${w.slice(-4)}` });
    } catch (err) {
      // Two visitors pasting the same wallet at once: the second insert meets the unique id, and finds the first.
      user = await guestByWallet(w);
      if (!user) throw err;
    }
    await storageFor(user.id).upsertAccountSettings({ name: TRIAL_ACCOUNT, feeMode: "percent", makerFee: 0.015, takerFee: 0.045, wallet: w });
  }
  await db.update(users).set({ guestWallet: w, guestUntil: until.toISOString() }).where(eq(users.id, user.id));
  accounts.forget(user.id);
  return (await accounts.byId(user.id))!;
}

/**
 * Has this person had an account here before? A trial sign-up lets in
 * newcomers only: someone the owner removed keeps their users row, and must
 * not be able to invite themselves back through a trial.
 */
export async function hadAccount(googleSub: string, email: string): Promise<boolean> {
  const e = email.trim().toLowerCase();
  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .where(sqlx`${users.googleSub} = ${googleSub} OR lower(${users.email}) = ${e}`)
    .limit(1);
  return Boolean(u);
}

/** Is this still a trial journal? Read from the table, not the cache: a sign-up may have just deleted it. */
export async function guestStillThere(id: number): Promise<boolean> {
  const [u] = await db.select({ w: users.guestWallet }).from(users).where(eq(users.id, id));
  return Boolean(u?.w);
}

export async function markGuestSynced(id: number, at = new Date()): Promise<void> {
  await db.update(users).set({ guestSyncedAt: at.toISOString() }).where(eq(users.id, id));
  accounts.forget(id);
}

/** Every table with a user_id column, asked of the database: a table added later is not forgotten here. */
async function ownedTables(): Promise<string[]> {
  const rows = await sql<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
     WHERE column_name = 'user_id' AND table_schema = current_schema()
       AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE')`;
  return rows.map((r) => r.table_name).filter((t) => /^[a-z_][a-z0-9_]*$/.test(t) && t !== "users");
}

/**
 * An account and everything it owns, gone. Only ever called for a trial
 * journal: refuses any account that is not one, so a slip elsewhere cannot
 * turn it on a real journal.
 */
export function deleteGuest(id: number): Promise<void> {
  // Under the import's own lock: an import running for it finishes first, and one queued behind finds it gone.
  return oneAtATime(`hl:${id}`, () => deleteGuestNow(id));
}

async function deleteGuestNow(id: number): Promise<void> {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u || !isGuest(u)) return;
  // Trades first: their fills, images and tags go with them (ON DELETE CASCADE).
  await db.delete(trades).where(eq(trades.userId, id));
  for (const t of await ownedTables()) await sql.unsafe(`DELETE FROM "${t}" WHERE user_id = $1`, [id]);
  await db.delete(users).where(and(eq(users.id, id), isNotNull(users.guestWallet)));
  accounts.forget(id);
  forgetAccountSettings();
}

/** Trial journals past their date. */
export async function expiredGuests(now = new Date()): Promise<number[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.guestWallet), lt(users.guestUntil, now.toISOString())));
  return rows.map((r) => r.id);
}

/**
 * A visitor signed up: their trial's trades become their own.
 *
 * The account holding the wallet comes with them. If they already have an
 * account by that name on another wallet, the trial's is renamed beside it;
 * if they already follow this very wallet, the trades join that account and
 * any they already have (by the venue's id) are not doubled. Then the trial
 * journal is deleted.
 */
export function adoptGuest(guestId: number, userId: number): Promise<{ trades: number; account: string } | null> {
  if (guestId === userId) return Promise.resolve(null);
  // Under the trial's import lock, as deleteGuest: nothing is written to it after its trades have moved.
  return oneAtATime(`hl:${guestId}`, () => adoptGuestNow(guestId, userId));
}

async function adoptGuestNow(guestId: number, userId: number): Promise<{ trades: number; account: string } | null> {
  const [g] = await db.select().from(users).where(eq(users.id, guestId));
  if (!g || !isGuest(g)) return null;
  const wallet = g.guestWallet!;
  const mine = await storageFor(userId).listAccountSettings();
  const same = mine.find((a) => (a.wallet ?? "").toLowerCase() === wallet);
  const taken = new Set(mine.map((a) => a.name));
  let name = same?.name ?? TRIAL_ACCOUNT;
  if (!same && taken.has(name)) name = `${TRIAL_ACCOUNT} ${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
  for (let n = 2; !same && taken.has(name); n++) name = `${TRIAL_ACCOUNT} ${wallet.slice(0, 6)} ${n}`;

  if (!same) {
    await db.update(accountSettings).set({ userId, name }).where(and(eq(accountSettings.userId, guestId), eq(accountSettings.name, TRIAL_ACCOUNT)));
    forgetAccountSettings();
  }
  // Trades they already have by the venue's id stay theirs; the trial's copy goes with the trial.
  const me = storageFor(userId);
  const theirs = await me.listTrades();
  const have = new Set(theirs.map((r) => r.externalId).filter(Boolean));
  /*
   * A position they logged by hand is the same trade as the trial's copy: the
   * hand-logged one is stamped with the venue's id and given the blanks, as
   * the sync's claim does, and the copy goes with the trial. Candidates are
   * their unstamped trades on the account the trial's go to, or on none: an
   * account of the same name on another wallet is another wallet's trades.
   */
  const accountsHere = new Set([name, ""]);
  const candidates = theirs.filter((t) => !t.externalId && !parseTerminalRef(t.terminal) && accountsHere.has(t.account ?? ""));
  const claimed = new Set<number>();
  const moving: number[] = [];
  let joined = 0;
  for (const g of await storageFor(guestId).listTrades()) {
    if (g.externalId && have.has(g.externalId)) continue;
    const mine = findClaim(venueTradeOfRow(g), candidates.filter((c) => !claimed.has(c.id)));
    if (mine) {
      claimed.add(mine.id);
      await me.updateTrade(mine.id, adoptPatch(mine, g));
      joined += 1;
    } else moving.push(g.id);
  }
  if (moving.length) await db.update(trades).set({ userId, account: name, styleId: null }).where(inArray(trades.id, moving));
  await deleteGuestNow(guestId);
  return { trades: moving.length + joined, account: name };
}

/**
 * What a trial's copy of a position gives the same position logged by hand:
 * the venue's id, and only the blanks. Their entry, size and words stand.
 */
export function adoptPatch(mine: TradeWithTags, g: TradeWithTags): Record<string, unknown> {
  const p: Record<string, unknown> = { externalId: g.externalId, claimedAt: new Date().toISOString() };
  if (mine.fees == null && g.fees != null) p.fees = g.fees;
  if (!mine.pricePair && g.pricePair) p.pricePair = g.pricePair;
  if (mine.status === "open" && g.status === "closed") {
    p.status = "closed";
    p.exitPrice = g.exitPrice;
    p.exitTime = g.exitTime;
  }
  if (mine.initialStop == null && g.initialStop != null) p.initialStop = g.initialStop;
  const ownTarget = (mine as any).targetSource === "default" ? null : mine.initialTarget;
  if (ownTarget == null && g.initialTarget != null && (g as any).targetSource !== "default") p.initialTarget = g.initialTarget;
  if (mine.entryType == null && g.entryType) p.entryType = g.entryType;
  if ((g as any).orderStory) p.orderStory = (g as any).orderStory;
  if (!mine.stopMoves && g.stopMoves) p.stopMoves = g.stopMoves;
  if (!mine.extraTargets && g.extraTargets) p.extraTargets = g.extraTargets;
  const closed = (p.status ?? mine.status) === "closed";
  if (closed && (mine.exitReason == null || mine.exitReason === "other") && g.exitReason && g.exitReason !== "other") p.exitReason = g.exitReason;
  return p;
}

/** How many trial journals there are now: for the admin's eye, and the log. */
export async function guestCount(): Promise<number> {
  const [row] = await db.select({ n: sqlx<number>`count(*)::int` }).from(users).where(isNotNull(users.guestWallet));
  return row?.n ?? 0;
}
