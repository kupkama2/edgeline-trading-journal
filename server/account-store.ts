/** Accounts, members and the venue accounts they trade, read across users: sign-in, invitations, the tracker's and the relay's lookups. */
import {
  trades,
  accountSettings,
  users,
  invites,
} from "@shared/schema";
import type {
  AccountSettings,
  User,
  Invite,
} from "@shared/schema";
import { and, eq, inArray, sql as sqlx } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db } from "./db";

/* ============================== the watch ============================== */

/**
 * Who has a terminal trade still running — every account, not one. The
 * server's watch reads those trades back whether or not anybody is signed
 * in, so it has to be able to ask across accounts; it then scopes every
 * write to the account it found.
 */
/*
 * The watch asks the same three questions of account_settings every twenty
 * seconds, for everyone, whether or not anybody is at the page: who may
 * trade, who is tracked, and one person's accounts. The answers change only
 * when a settings row is written, and every such write is in this file, so
 * they are remembered here and forgotten on any of them. The age limit is a
 * second net for a row changed by hand in the database, nothing else.
 */
const SETTINGS_MEMO_MS = 60_000;
let settingsMemo: { at: number; trading?: AccountSettings[]; tracked?: AccountSettings[]; byUser: Map<number, AccountSettings[]> } = { at: 0, byUser: new Map() };
const settingsFresh = () => {
  if (Date.now() - settingsMemo.at > SETTINGS_MEMO_MS) settingsMemo = { at: Date.now(), byUser: new Map() };
  return settingsMemo;
};
/** Any write to account_settings calls this; the next question is asked of the database again. */
export function forgetAccountSettings(): void {
  settingsMemo = { at: 0, byUser: new Map() };
}
const copies = (rows: AccountSettings[]) => rows.map((r) => ({ ...r }));

/** Every account with a key that may trade, across every user — each gets a user-data stream. */
export async function tradingAccountsEverywhere(): Promise<AccountSettings[]> {
  const memo = settingsFresh();
  if (!memo.trading) memo.trading = await db.select().from(accountSettings).where(eq(accountSettings.binanceTrade, true));
  return copies(memo.trading);
}

/** One person's accounts, for the watch's pass: the same rows listAccountSettings gives, remembered between passes. */
export async function watchedAccountSettings(userId: number): Promise<AccountSettings[]> {
  const memo = settingsFresh();
  let rows = memo.byUser.get(userId);
  if (!rows) {
    rows = await db.select().from(accountSettings).where(eq(accountSettings.userId, userId)).orderBy(accountSettings.name);
    memo.byUser.set(userId, rows);
  }
  return copies(rows);
}

/** A relay token: 32 random bytes, hex. Shown to the owner, given to the relay, never guessable. */
export const newRelayToken = () => randomBytes(32).toString("hex");

/** The account a relay token names, whoever it belongs to. */
export async function accountByRelayToken(token: string): Promise<AccountSettings | undefined> {
  if (!token) return undefined;
  const [row] = await db.select().from(accountSettings).where(eq(accountSettings.relayToken, token));
  return row;
}

/** Keep (sealed by the caller) or clear an account's Hyperliquid API wallet key. */
export async function setHlAgentKey(id: number, sealed: string | null): Promise<void> {
  await db.update(accountSettings).set({ hlAgentKey: sealed }).where(eq(accountSettings.id, id));
  forgetAccountSettings();
}

/** What the relay learned about its key on arrival: which venue it is for, and whether it may trade. */
export async function setRelayFacts(id: number, facts: { binanceEnv: "live" | "testnet"; binanceTrade: boolean; binanceKeyHint: string }): Promise<void> {
  await db
    .update(accountSettings)
    .set({ binanceEnv: facts.binanceEnv, binanceTrade: facts.binanceTrade, binanceKey: facts.binanceKeyHint || null, binanceSecret: null, binanceIpLocked: null })
    .where(eq(accountSettings.id, id));
  forgetAccountSettings();
}

/** How far the tracker has read an account's fills; the next pass picks up here. */
export async function setTrackedThrough(id: number, iso: string): Promise<void> {
  await db.update(accountSettings).set({ trackedThrough: iso }).where(eq(accountSettings.id, id));
  forgetAccountSettings();
}

/** Every account anybody asked the journal to watch (server/tracker.ts). */
export async function trackedAccountsEverywhere(): Promise<AccountSettings[]> {
  const memo = settingsFresh();
  if (!memo.tracked) memo.tracked = await db.select().from(accountSettings).where(eq(accountSettings.track, true));
  return copies(memo.tracked);
}

/** Who has a terminal trade on: asked by the watch every pass, so the answer is kept for a minute. */
let terminalUsersKept: { at: number; ids: number[] } | null = null;
export async function terminalUsers(): Promise<number[]> {
  if (terminalUsersKept && Date.now() - terminalUsersKept.at < 60_000) return terminalUsersKept.ids;
  const ids = await terminalUsersNow();
  terminalUsersKept = { at: Date.now(), ids };
  return ids;
}
/** A new terminal trade is seen by the next pass, not a minute later. */
export function forgetTerminalUsers(): void {
  terminalUsersKept = null;
}
async function terminalUsersNow(): Promise<number[]> {
  const rows = await db
    .selectDistinct({ userId: trades.userId })
    .from(trades)
    // A ref, not an empty string: a hand-logged trade carries "" and is nobody's errand.
    .where(and(sqlx`${trades.terminal} IS NOT NULL AND ${trades.terminal} <> ''`, inArray(trades.status, ["pending", "open"])));
  return rows.map((r) => r.userId);
}

export const invitations = {
  async list(): Promise<Invite[]> {
    return db.select().from(invites).orderBy(invites.email);
  },

  async has(email: string): Promise<boolean> {
    const e = email.trim().toLowerCase();
    if (!e) return false;
    const [row] = await db.select({ id: invites.id }).from(invites).where(eq(invites.email, e));
    return Boolean(row);
  },

  /** Idempotent: inviting someone already invited is a no-op, not an error. */
  async add(email: string, invitedBy: number | null): Promise<Invite | undefined> {
    const e = email.trim().toLowerCase();
    if (!e) return undefined;
    const [row] = await db
      .insert(invites)
      .values({ email: e, invitedBy, createdAt: new Date().toISOString() })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
    const [existing] = await db.select().from(invites).where(eq(invites.email, e));
    return existing;
  },

  async remove(email: string): Promise<void> {
    await db.delete(invites).where(eq(invites.email, email.trim().toLowerCase()));
  },

  /** Every account that exists, for the members list. */
  async members(): Promise<User[]> {
    return db.select().from(users).orderBy(users.id);
  },
};
