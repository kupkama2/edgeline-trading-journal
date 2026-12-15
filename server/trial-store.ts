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
import { accountSettings, trades, users, type User } from "@shared/schema";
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
  const theirs = await db.select({ ext: trades.externalId }).from(trades).where(and(eq(trades.userId, userId), isNotNull(trades.externalId)));
  const have = new Set(theirs.map((r) => r.ext!));
  const guestTrades = await db.select({ id: trades.id, ext: trades.externalId }).from(trades).where(eq(trades.userId, guestId));
  const moving = guestTrades.filter((t) => !t.ext || !have.has(t.ext)).map((t) => t.id);
  if (moving.length) await db.update(trades).set({ userId, account: name, styleId: null }).where(inArray(trades.id, moving));
  await deleteGuestNow(guestId);
  return { trades: moving.length, account: name };
}

/** How many trial journals there are now: for the admin's eye, and the log. */
export async function guestCount(): Promise<number> {
  const [row] = await db.select({ n: sqlx<number>`count(*)::int` }).from(users).where(isNotNull(users.guestWallet));
  return row?.n ?? 0;
}
