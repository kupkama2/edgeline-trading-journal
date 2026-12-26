import {
  trades,
  mistakeTags,
  tradeMistakes,
  weeklyReviews,
  tradingStyles,
  dailyNotes,
  tradeImages,
  tradeFills,
  accountSettings,
  users,
  accountBalances,
  terminalLog,
  chapters,
  readPrefs,
  type UpdateUserPrefs,
} from "@shared/schema";
import type {
  InsertTrade,
  UpdateTrade,
  MistakeTag,
  InsertMistakeTag,
  TradeWithTags,
  WeeklyReview,
  InsertWeeklyReview,
  TradingStyle,
  InsertTradingStyle,
  DailyNote,
  TradeImage,
  TradeFill,
  AccountSettings,
  TerminalLogRow,
  UpsertAccountSettings,
  AccountBalance,
  InsertAccountBalance,
  Chapter,
  InsertChapter,
  User,
  UserPrefs,
} from "@shared/schema";
import { DEMON_TAXONOMY, DEMON_LEGACY_ALIASES } from "@shared/demons";
import { targetFields } from "@shared/default-target";
import { noteFields } from "@shared/notes";
import { BREAKEVEN_AT, REPLAY_PLAN, REPLAY_VERSION, STOP_WIDTHS } from "@shared/placement";
import { collapseToInstrument } from "@shared/binance";
import { and, eq, desc, inArray, isNull, sql as sqlx, isNotNull, ne, gt, or, like } from "drizzle-orm";
import { notify } from "./events";
import type { AnyPgColumn, AnyPgTable } from "drizzle-orm/pg-core";
import { sql, db } from "./db";
import { SCHEMA_VERSION, SCHEMA_SQL } from "./schema-sql";
import { forgetAccountSettings, forgetTerminalUsers, newRelayToken } from "./account-store";
// Moved out of this file, passed on from here so every importer reads them where it always has.
export { stripLibpqOnlyParams, db } from "./db";
export { SCHEMA_SQL, SCHEMA_VERSION } from "./schema-sql";
export { forgetAccountSettings, tradingAccountsEverywhere, watchedAccountSettings, newRelayToken, accountByRelayToken, setHlAgentKey, setRelayFacts, setTrackedThrough, trackedAccountsEverywhere, terminalUsers, forgetTerminalUsers, invitations } from "./account-store";
export { screenerStore, thinStamps, calendarStore, screenerAiStore, sigilStore, followedValues, typedPositions, planLevelsStore, chartStateStore, callSheetGen, onSheetPage, SHEET_META_OUT, SHEET_META_SLOW, candlesChangedAfter, candleFrom, callSheetStore, astekzStore, chatStore, portfolioStore, candleStore, catalogue, hyperliquid } from "./stores";

/**
 * Whoever wants to hear that a trade opened or ended (Telegram, server/telegram.ts) says so here. Storage
 * does not import them: it is loaded by nearly everything, and a listener's own imports would come along.
 */
type TradeTold = (userId: number, what: "opened" | "closed", row: typeof trades.$inferSelect) => void;
let tradeTold: TradeTold | null = null;
export function onTradeTold(fn: TradeTold): void {
  tradeTold = fn;
}
const tellTrade: TradeTold = (userId, what, row) => {
  try {
    tradeTold?.(userId, what, row);
  } catch (err) {
    console.error("[storage] trade listener failed", err);
  }
};

/** The version the database says it is at, or null when it has never been told (or the table is not there yet). */
async function schemaVersionNow(): Promise<string | null> {
  try {
    const rows = await sql<{ version: string }[]>`SELECT version FROM schema_version WHERE id = 1`;
    return rows[0]?.version ?? null;
  } catch {
    return null;
  }
}

/** Whether the last initSchema ran the script or found it already applied: for the log and the tests. */
export let schemaRan: boolean | null = null;

export async function initSchema(opts: { /** Run the script whatever the database says: what a start with a changed script does. */ force?: boolean } = {}) {
  const force = opts.force === true || process.env.SCHEMA_FORCE === "1";
  if (force || (await schemaVersionNow()) !== SCHEMA_VERSION) {
    await sql.unsafe(SCHEMA_SQL);
    // Stamped only after the script went through: a start that failed part-way runs it all again.
    await sql`CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY, version TEXT NOT NULL, applied_at TEXT NOT NULL)`;
    await sql`INSERT INTO schema_version (id, version, applied_at) VALUES (1, ${SCHEMA_VERSION}, ${new Date().toISOString()}) ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at`;
    schemaRan = true;
  } else {
    schemaRan = false;
  }

  await syncDemonTaxonomy();
  await promoteSourceTagsOnce();
}

/**
 * The names that were being written as rationale TAGS before `source` was a
 * column: the trader tagged whose call it was because there was nowhere else
 * to put it. One-time promotion list — going forward the save paths promote
 * against each account's own source roster instead, so this list never needs
 * a fifth name.
 */
const LEGACY_SOURCE_TAGS = ["Severin", "Daniel", "CBS", "UB"];

/**
 * Move source names out of the tag lists and into the source column, on boot.
 *
 * Runs across every account, because it is a data-shape migration like the
 * demon split, not a preference: a tag that IS one of these names means the
 * same thing in any journal, and for a journal that never used them it is a
 * no-op. Row-by-row in TS rather than SQL because rationale_tags is a JSON
 * string and the app's own parser is the authority on what it holds.
 *
 * Only an unambiguous trade moves: no source set, exactly one of the names in
 * its tags. Two different names on one trade is a question, not an answer,
 * and a migration must never answer questions. Idempotent — once the tag has
 * moved out, the trade no longer matches.
 */
/**
 * Fold historical pair symbols into the coin they name.
 *
 * "ZKUSDT" and "ZK" were two instruments before the entry path learned to
 * collapse them, so a coin logged from a screenshot one week and typed by
 * hand the next arrived as two rows in every breakdown, each with its own
 * win rate and neither of them true.
 *
 * Not run at boot, unlike the other migrations here, because it needs the
 * Binance catalogue and a database migration has no business waiting on a
 * venue to answer. It runs the first time a catalogue is successfully loaded
 * instead — see ensureCatalogue — and is naturally idempotent: an already
 * collapsed symbol collapses to itself.
 *
 * Rows carrying a contract are never touched. A futures trade has its own
 * rollup rules and no business near a crypto-pair collapse.
 */
export async function collapsePairSymbolsOnce(
  cat: { symbol: string; baseAsset: string; quoteAsset: string; status: string; market: string }[],
): Promise<number> {
  if (cat.length === 0) return 0;
  const rows = await db
    .selectDistinct({ symbol: trades.symbol })
    .from(trades)
    .where(isNull(trades.contract));

  let changed = 0;
  for (const { symbol } of rows) {
    const collapsed = collapseToInstrument(symbol, cat as any);
    if (!collapsed || collapsed === symbol) continue;
    const done = await db
      .update(trades)
      .set({ symbol: collapsed })
      .where(and(eq(trades.symbol, symbol), isNull(trades.contract)))
      .returning({ id: trades.id });
    changed += done.length;
  }
  return changed;
}

export async function promoteSourceTagsOnce(): Promise<number> {
  const rows = await db
    .select({ id: trades.id, tags: trades.rationaleTags, source: trades.source })
    .from(trades)
    .where(and(isNull(trades.source), sqlx`${trades.rationaleTags} IS NOT NULL`));

  let moved = 0;
  for (const row of rows) {
    let arr: string[];
    try {
      const parsed = JSON.parse(row.tags ?? "[]");
      arr = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      continue;
    }
    const hits = LEGACY_SOURCE_TAGS.filter((n) =>
      arr.some((t) => t.trim().toLowerCase() === n.toLowerCase()),
    );
    if (hits.length !== 1) continue;
    const name = hits[0];
    const rest = arr.filter((t) => t.trim().toLowerCase() !== name.toLowerCase());
    await db
      .update(trades)
      .set({ source: name, rationaleTags: rest.length ? JSON.stringify(rest) : null })
      .where(eq(trades.id, row.id));
    moved++;
  }
  return moved;
}

/**
 * Hand every existing journal any demon the taxonomy has grown since that
 * account was created.
 *
 * seed() runs once, at account creation, which was fine while the taxonomy was
 * frozen. The moment a demon is added, every account that already exists —
 * including the only one that matters here — would never see it, and the new
 * entry would silently be a feature for future users only. Reconciling on boot
 * is what makes editing DEMON_TAXONOMY actually mean something.
 *
 * seedDemons is idempotent and gap-filling: it renames legacy aliases onto
 * their canonical demon, inserts what is missing, and renumbers. Custom demons
 * are never touched beyond their position in the list, and nothing is deleted,
 * so a boot that changes no taxonomy changes no rows.
 */
export async function syncDemonTaxonomy(): Promise<void> {
  const rows = await db.select({ id: users.id }).from(users);
  for (const row of rows) {
    await new DatabaseStorage(row.id).seedDemons();
  }
}

/**
 * Demons (mistake tags). The fixed taxonomy lives in shared/demons.ts; these
 * extras were seeded before the taxonomy existed and are kept as "custom"
 * demons so historical tagging isn't lost.
 */
const LEGACY_EXTRA_TAGS = [
  "Incorrect Stop Placement",
  "Moved Stop Early",
  "Revenge Trade",
  "FOMO Entry",
];

/** Starting points only — renameable and deletable like any other style. */
const DEFAULT_STYLES: { name: string; color: string }[] = [
  { name: "NQ Scalps", color: "amber" },
  { name: "Crypto Swings", color: "violet" },
];

/* ============================== accounts ============================== */

/**
 * The account table is the one thing NOT scoped to an account, for the obvious
 * reason: sign-in has to find you before it knows who you are. It is therefore
 * kept deliberately small and separate from DatabaseStorage, so there is no
 * instance anywhere that can read a trade without an owner attached.
 */
/*
 * The signed-in person's row is read at the top of every API request, to
 * check the account still exists. It changes when they sign in, change a
 * preference or are created, all of which are below and forget it; between
 * those it is remembered for half a minute, so a page that makes a dozen
 * requests reads it once. A row that is not there is never remembered.
 */
const USER_MEMO_MS = 30_000;
const userMemo = new Map<number, { at: number; row: User }>();
const forgetUser = (id?: number) => (id == null ? userMemo.clear() : void userMemo.delete(id));

export const accounts = {
  /** A row changed outside this object (server/trial-store.ts): read again next time. */
  forget(id?: number): void {
    forgetUser(id);
  },

  async byGoogleSub(sub: string): Promise<User | undefined> {
    const [row] = await db.select().from(users).where(eq(users.googleSub, sub));
    return row;
  },

  async byId(id: number): Promise<User | undefined> {
    const had = userMemo.get(id);
    if (had && Date.now() - had.at < USER_MEMO_MS) return { ...had.row };
    const [row] = await db.select().from(users).where(eq(users.id, id));
    if (row) userMemo.set(id, { at: Date.now(), row });
    else userMemo.delete(id);
    return row ? { ...row } : row;
  },

  async count(): Promise<number> {
    const [row] = await db.select({ n: sqlx<number>`count(*)::int` }).from(users);
    return row?.n ?? 0;
  },

  async owner(): Promise<User | undefined> {
    const [row] = await db.select().from(users).where(eq(users.isOwner, true));
    return row;
  },

  async prefs(id: number): Promise<UserPrefs> {
    const [row] = await db.select({ prefs: users.prefs }).from(users).where(eq(users.id, id));
    return readPrefs(row?.prefs);
  },

  /**
   * Merge a change into the stored prefs. Turning enforcement ON stamps the
   * moment, which is what decides which trades may close the record; any
   * other change leaves the stamp alone.
   */
  async setPrefs(id: number, patch: UpdateUserPrefs): Promise<UserPrefs> {
    const current = await accounts.prefs(id);
    const { guard, gate, ...rest } = patch;
    const next: UserPrefs = { ...current, ...rest, guard: { ...current.guard, ...(guard ?? {}) }, gate: { ...current.gate, ...(gate ?? {}) } };
    if (patch.reviewMode === "enforce" && current.reviewMode !== "enforce") {
      next.reviewEnforcedSince = new Date().toISOString();
    }
    await db.update(users).set({ prefs: JSON.stringify(next) }).where(eq(users.id, id));
    forgetUser(id);
    return next;
  },

  async touchLogin(id: number): Promise<void> {
    await db
      .update(users)
      .set({ lastLoginAt: new Date().toISOString() })
      .where(eq(users.id, id));
    forgetUser(id);
  },

  /**
   * Create the account and give it something to log against. A brand new
   * journal gets its own copy of the demon taxonomy and the starter styles —
   * per account, because renaming a style must not rename it for everyone.
   *
   * ORDER IS LOAD-BEARING. Adoption happens BEFORE seeding, because seeding
   * only fills gaps: seed first and the owner gets a starter "Crypto Swings"
   * created seconds before their real one is adopted, leaving two chips with
   * the same name and the history on only one of them. Claiming first means
   * the seed sees the journal that already exists and adds nothing.
   *
   * Both steps live here rather than at the call sites so the sequence cannot
   * be reassembled in the wrong order by the next caller.
   */
  async create(p: {
    googleSub: string;
    email: string;
    name?: string | null;
    picture?: string | null;
    isOwner?: boolean;
  }): Promise<User> {
    const [row] = await db
      .insert(users)
      .values({
        googleSub: p.googleSub,
        email: p.email,
        name: p.name ?? null,
        picture: p.picture ?? null,
        isOwner: p.isOwner ?? false,
        createdAt: new Date().toISOString(),
      })
      .returning();
    if (row.isOwner) await this.claimOwnership(row.id);
    await new DatabaseStorage(row.id).seed();
    return row;
  },

  /**
   * Adopt everything logged before sign-in existed.
   *
   * Runs exactly once, inside the creation of the first account, and only for
   * the account whose email matches OWNER_EMAIL. Every unowned row becomes
   * theirs; after this there are no unowned rows, so a second call updates
   * nothing. Keeping it here rather than in initSchema is deliberate — at boot
   * there is no way to know which Google account the history belongs to, and
   * guessing at that would be the one mistake with no undo.
   */
  async claimOwnership(userId: number): Promise<void> {
    // Parameterised per table rather than one interpolated multi-statement
    // string: the id comes from our own database, but a query builder that
    // cannot be handed a value it will not escape is one fewer thing to be
    // careful about forever.
    await db.update(trades).set({ userId }).where(isNull(trades.userId));
    await db.update(tradingStyles).set({ userId }).where(isNull(tradingStyles.userId));
    await db.update(mistakeTags).set({ userId }).where(isNull(mistakeTags.userId));
    await db.update(accountSettings).set({ userId }).where(isNull(accountSettings.userId));
    forgetAccountSettings();
    await db.update(weeklyReviews).set({ userId }).where(isNull(weeklyReviews.userId));
    await db.update(dailyNotes).set({ userId }).where(isNull(dailyNotes.userId));
  },
};

/** Up to this many trades, what hangs under them is asked for with one parameter an id; past it, with all the ids as one. */
const IDS_AS_LIST = 500;

export interface IStorage {
  seed(): Promise<void>;

  listTradingStyles(): Promise<TradingStyle[]>;
  createTradingStyle(s: InsertTradingStyle): Promise<TradingStyle>;
  updateTradingStyle(
    id: number,
    s: Partial<InsertTradingStyle>,
  ): Promise<TradingStyle | undefined>;
  deleteTradingStyle(id: number): Promise<void>;

  listTrades(): Promise<TradeWithTags[]>;
  listOpenTrades(): Promise<TradeWithTags[]>;
  /** Open and waiting for a fill: what a live price is wanted for. */
  listOnOrWaiting(): Promise<TradeWithTags[]>;
  listLiveTrades(since: string): Promise<TradeWithTags[]>;
  listTradesByIds(ids: number[]): Promise<TradeWithTags[]>;
  listTradesWithoutEntryType(): Promise<TradeWithTags[]>;
  getTrade(id: number): Promise<TradeWithTags | undefined>;
  createTrade(t: InsertTrade, tagIds?: number[]): Promise<TradeWithTags>;
  updateTrade(id: number, t: UpdateTrade, tagIds?: number[], opts?: { quiet?: boolean }): Promise<TradeWithTags | undefined>;
  deleteTrade(id: number): Promise<void>;

  listMistakeTags(): Promise<MistakeTag[]>;
  createMistakeTag(t: InsertMistakeTag): Promise<MistakeTag>;
  updateMistakeTag(id: number, t: Partial<InsertMistakeTag>): Promise<MistakeTag | undefined>;
  deleteMistakeTag(id: number): Promise<void>;

  listWeeklyReviews(): Promise<WeeklyReview[]>;
  createWeeklyReview(r: InsertWeeklyReview): Promise<WeeklyReview>;
  upsertWeeklyInsights(weekStart: string, insights: string): Promise<WeeklyReview>;

  listDailyNotes(): Promise<DailyNote[]>;
  upsertDailyNote(day: string, body: string): Promise<DailyNote>;

  /** undefined when the trade is not this account's — see DatabaseStorage. */
  addFill(tradeId: number, f: { kind: string; price: number; size: number; time: string; note?: string | null }): Promise<TradeFill | undefined>;
  deleteFill(id: number): Promise<void>;

  listAccountSettings(): Promise<AccountSettings[]>;
  upsertAccountSettings(s: UpsertAccountSettings): Promise<AccountSettings>;
  listAccountBalances(): Promise<AccountBalance[]>;
  addAccountBalance(b: InsertAccountBalance): Promise<AccountBalance>;
  deleteAccountBalance(id: number): Promise<void>;

  listChapters(): Promise<Chapter[]>;
  createChapter(c: InsertChapter): Promise<Chapter>;
  /** undefined when the chapter is not this account's. */
  updateChapter(id: number, c: InsertChapter): Promise<Chapter | undefined>;
  deleteChapter(id: number): Promise<void>;
  /** The trade a venue wrote, by the id the venue gave it. */
  tradeByExternalId(externalId: string): Promise<TradeWithTags | undefined>;
  listPendingByExternal(prefix: string): Promise<TradeWithTags[]>;

  listTradeImages(tradeId: number): Promise<TradeImage[]>;
  /** A trade's screenshots without their bytes: what the gallery lists before it loads each one. */
  listTradeImageRefs(tradeId: number): Promise<Omit<TradeImage, "data">[]>;
  /** One screenshot's stored data, when the trade is this account's. */
  tradeImageData(id: number): Promise<string | null>;
  countTradeImages(tradeId: number): Promise<number>;
  imageUsage(): Promise<{ images: number; bytes: number }>;
  addTradeImage(tradeId: number, kind: string, data: string): Promise<TradeImage | undefined>;
  deleteTradeImage(id: number): Promise<void>;
}

/** The database itself, or a transaction on it. */
type Reader = Pick<typeof db, "select" | "execute">;

/**
 * Everything one account can see and do.
 *
 * The owner id is a constructor argument rather than a parameter on each
 * method, and that is the entire security design: there is no instance of this
 * class without an account attached, so there is nowhere to write a query that
 * forgets to filter. `storageFor(userId)` is the only way to get one, and
 * routes never touch `db` directly.
 *
 * Child rows — fills, images, demon links — carry no owner column. They are
 * reached exclusively through their parent trade, so ownership has exactly one
 * definition and cannot drift between tables. Every method that takes a raw
 * child id therefore resolves the parent first and behaves as if the row does
 * not exist when it belongs to someone else.
 */
export class DatabaseStorage implements IStorage {
  /** Readable from outside: a cache kept per person is keyed on it (server/terminal.ts). */
  constructor(readonly userId: number) {}

  /** Runs when the account is created. Idempotent. */
  async seed() {
    await this.seedDemons();
    await this.seedStyles();
  }

  /**
   * Idempotently reconcile this account's mistake_tags with the demon
   * taxonomy: rename legacy names onto their canonical demon (preserving tag
   * ids, so existing trade links survive), then insert any canonical demon
   * that is still missing. Custom demons the user added are left untouched.
   */
  async seedDemons() {
    const existing = await db.select().from(mistakeTags).where(this.owns(mistakeTags));

    for (const tag of existing) {
      const canonical = DEMON_LEGACY_ALIASES[tag.name];
      if (canonical && !existing.some((t) => t.name === canonical)) {
        await db
          .update(mistakeTags)
          .set({ name: canonical })
          .where(eq(mistakeTags.id, tag.id));
        tag.name = canonical;
      }
    }

    const present = new Set(existing.map((t) => t.name));
    for (let i = 0; i < DEMON_TAXONOMY.length; i++) {
      const name = DEMON_TAXONOMY[i];
      if (present.has(name)) {
        // Keep taxonomy demons in canonical order at the top of the list.
        const row = existing.find((t) => t.name === name)!;
        if (row.sortOrder !== i) {
          await db.update(mistakeTags).set({ sortOrder: i }).where(eq(mistakeTags.id, row.id));
        }
        continue;
      }
      await db.insert(mistakeTags).values({ name, sortOrder: i, color: "red", userId: this.userId });
    }

    // Everything that is not canonical sits after the taxonomy block, keeping
    // its own relative order. Without this, growing the taxonomy walks a new
    // demon onto a sort_order a custom tag already holds, and the list order
    // flaps between page loads for as long as the tie lasts.
    const customs = existing
      .filter((t) => !DEMON_TAXONOMY.includes(t.name))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    for (let i = 0; i < customs.length; i++) {
      const want = DEMON_TAXONOMY.length + i;
      if (customs[i].sortOrder !== want) {
        await db.update(mistakeTags).set({ sortOrder: want }).where(eq(mistakeTags.id, customs[i].id));
      }
    }

    // Seed the pre-taxonomy extras only for a brand-new journal.
    if (existing.length === 0) {
      for (let i = 0; i < LEGACY_EXTRA_TAGS.length; i++) {
        await db.insert(mistakeTags).values({
          name: LEGACY_EXTRA_TAGS[i],
          sortOrder: DEMON_TAXONOMY.length + i,
          color: "red",
          userId: this.userId,
        });
      }
    }
  }

  /** Give a brand-new journal something to log against; never overwrite. */
  private async seedStyles() {
    const existing = await db.select().from(tradingStyles).where(this.owns(tradingStyles));
    if (existing.length > 0) return;
    for (let i = 0; i < DEFAULT_STYLES.length; i++) {
      await db
        .insert(tradingStyles)
        .values({ ...DEFAULT_STYLES[i], sortOrder: i, userId: this.userId });
    }
  }

  /* ------------------------------ scoping ------------------------------ */

  /** The filter every query on an owning table carries. */
  private owns(t: { userId: AnyPgColumn }) {
    return eq(t.userId, this.userId);
  }

  /** True when this trade is ours. The gate in front of every child row. */
  private async ownsTrade(tradeId: number): Promise<boolean> {
    const [row] = await db
      .select({ id: trades.id })
      .from(trades)
      .where(and(eq(trades.id, tradeId), this.owns(trades)));
    return Boolean(row);
  }

  /* --------------------------- trading styles --------------------------- */

  async listTradingStyles(): Promise<TradingStyle[]> {
    return db
      .select()
      .from(tradingStyles)
      .where(this.owns(tradingStyles))
      .orderBy(tradingStyles.sortOrder);
  }

  async createTradingStyle(s: InsertTradingStyle): Promise<TradingStyle> {
    const [row] = await db
      .insert(tradingStyles)
      .values({ ...(s as any), userId: this.userId })
      .returning();
    return row;
  }

  async updateTradingStyle(
    id: number,
    s: Partial<InsertTradingStyle>,
  ): Promise<TradingStyle | undefined> {
    const [row] = await db
      .update(tradingStyles)
      .set(s as any)
      .where(and(eq(tradingStyles.id, id), this.owns(tradingStyles)))
      .returning();
    return row;
  }

  /** Deleting a style orphans its trades rather than destroying trade history. */
  async deleteTradingStyle(id: number): Promise<void> {
    if (!(await this.ownsStyle(id))) return;
    await db
      .update(trades)
      .set({ styleId: null })
      .where(and(eq(trades.styleId, id), this.owns(trades)));
    await db
      .delete(tradingStyles)
      .where(and(eq(tradingStyles.id, id), this.owns(tradingStyles)));
  }

  private async ownsStyle(id: number): Promise<boolean> {
    const [row] = await db
      .select({ id: tradingStyles.id })
      .from(tradingStyles)
      .where(and(eq(tradingStyles.id, id), this.owns(tradingStyles)));
    return Boolean(row);
  }

  /* -------------------------------- tags -------------------------------- */

  private async tagIdsFor(tradeId: number): Promise<number[]> {
    const rows = await db
      .select()
      .from(tradeMistakes)
      .where(eq(tradeMistakes.tradeId, tradeId))
      .orderBy(tradeMistakes.id);
    return rows.map((r) => r.mistakeTagId);
  }

  /**
   * Replace a trade's demons, ignoring any tag id that isn't ours — a request
   * naming someone else's tag is dropped rather than honoured, so a link can
   * never cross accounts.
   */
  private async setTags(tradeId: number, tagIds: number[]) {
    await db.delete(tradeMistakes).where(eq(tradeMistakes.tradeId, tradeId));
    if (!tagIds.length) return;
    const owned = await db
      .select({ id: mistakeTags.id })
      .from(mistakeTags)
      .where(and(this.owns(mistakeTags), inArray(mistakeTags.id, tagIds)));
    for (const { id: mistakeTagId } of owned) {
      await db.insert(tradeMistakes).values({ tradeId, mistakeTagId });
    }
  }

  /* ------------------------------- trades ------------------------------- */

  /** The journal: every trade but the paper ones, unless asked for those too (the terminal is). */
  async listTrades(includePaper = false): Promise<TradeWithTags[]> {
    return this.tradesWhere(includePaper ? this.owns(trades) : and(this.owns(trades), eq(trades.paper, false)));
  }

  /**
   * The journal and its change mark, both read from one snapshot: the list is then exactly what the mark stands for,
   * whatever is written meanwhile.
   */
  async listTradesMarked(): Promise<{ mark: string; list: TradeWithTags[] }> {
    return db.transaction(
      async (tx) => {
        const [mark, list] = await Promise.all([this.tradesMark(tx), this.tradesWhere(and(this.owns(trades), eq(trades.paper, false)), tx)]);
        return { mark, list };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  /**
   * Changes whenever anything `listTrades` is made of does, whoever wrote it: which rows there are, and the
   * transaction that last wrote each (xmin), over the trades and the three tables that hang under them. A row written
   * again always carries a new one. The database's start time is in it because a restored backup may use the same
   * transaction numbers again. A table read by `tradesWhere` belongs here too.
   */
  async tradesMark(on: Reader = db): Promise<string> {
    const under = (t: AnyPgTable) =>
      sqlx`coalesce((SELECT string_agg(x.id || ':' || x.xmin, ',' ORDER BY x.id) FROM ${t} x JOIN ${trades} t ON t.id = x.trade_id WHERE t.user_id = ${this.userId} AND NOT t.paper), '')`;
    const rows = await on.execute<{ mark: string }>(sqlx`SELECT md5(concat_ws('|', pg_postmaster_start_time(),
      coalesce((SELECT string_agg(t.id || ':' || t.xmin, ',' ORDER BY t.id) FROM ${trades} t WHERE t.user_id = ${this.userId} AND NOT t.paper), ''),
      ${under(tradeMistakes)}, ${under(tradeImages)}, ${under(tradeFills)})) AS mark`);
    return rows[0].mark;
  }

  /**
   * The closed trades that may still have to be played again on the candles (server/placement.ts has the last word):
   * all but the ones whose replay is there in full, and the ones no venue had bars for when asked after `since`.
   */
  async listTradesToReplay(since: string): Promise<TradeWithTags[]> {
    const list = (n: number) => `\\[[^][,]+(,[^][,]+){${n - 1}}\\]`;
    const whole = `^\\{"v":${REPLAY_VERSION},[^][{}]*"w":${list(STOP_WIDTHS.length)},"be":${list(BREAKEVEN_AT.length)}[^][{}]*\\}$`;
    const none = `{"v":${REPLAY_VERSION},"none":"`;
    const asked = sqlx`substr(${trades.replay}, ${none.length + 1}::int, ${since.length}::int)`;
    // Below '3': a year that starts with a 2, so what is not a date is not taken for a late one.
    const settled = sqlx`(${trades.replay} ~ ${whole} OR (starts_with(${trades.replay}, ${none}) AND ${asked} > ${since} AND ${asked} < '3'))`;
    return this.tradesWhere(
      and(this.owns(trades), eq(trades.paper, false), eq(trades.status, "closed"), isNotNull(trades.exitPrice), isNotNull(trades.initialStop), or(isNull(trades.replay), sqlx`NOT ${settled}`)),
    );
  }

  /**
   * What each logged trade was worth a point, and nothing else about it: the
   * four columns the "last time this contract was logged" lookup reads
   * (shared/symbols.ts). Saving a trade used to fetch the whole journal for
   * it, every column of every trade with its fills and tags.
   */
  async pointValueHistory(): Promise<{ symbol: string; contract: string | null; pointValue: number | null; entryTime: string }[]> {
    return db
      .select({ symbol: trades.symbol, contract: trades.contract, pointValue: trades.pointValue, entryTime: trades.entryTime })
      .from(trades)
      .where(and(this.owns(trades), eq(trades.paper, false)));
  }

  /** The trades on now. What the marks, the open-position checks and the tracker need, without the whole journal behind them. */
  async listOpenTrades(): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.paper, false), eq(trades.status, "open")));
  }

  async listOnOrWaiting(): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.paper, false), inArray(trades.status, ["open", "pending"])));
  }

  /** The trades a chart is wanted for: on or pending, or closed since `since`. */
  async listLiveTrades(since: string): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.paper, false), or(inArray(trades.status, ["open", "pending"]), and(eq(trades.status, "closed"), gt(trades.exitTime, since)))));
  }

  /*
   * One query, filtered in the database. The journal page reads the whole
   * list once; the watch, the tracker and the chart warm read every twenty
   * seconds to a minute, and reading everything each time was most of what
   * the database sent out in a day.
   */
  private async tradesWhere(where: ReturnType<typeof and>, on: Reader = db): Promise<TradeWithTags[]> {
    const rows = await on.select().from(trades).where(where).orderBy(desc(trades.entryTime));
    if (rows.length === 0) return [];
    const ids = rows.map((t) => t.id);
    // Past a few hundred trades their ids go as one parameter, an array, not one each: ten thousand ids were three
    // statements of ten thousand parameters each, slow to write out, and none can pass 65,535. They are still the ids
    // of the rows just read, so a trade that leaves `where` between the two reads keeps what hangs under it.
    const under = (tradeId: AnyPgColumn) => (ids.length > IDS_AS_LIST ? sqlx`${tradeId} = ANY(${`{${ids.join(",")}}`}::int[])` : inArray(tradeId, ids));

    // The tags, the image counts and the fills at once: three round trips for the price of one. Each in a set order
    // (fills by time, then as they were added), the one `tagIdsFor` and `fillsFor` give for a trade read alone: the
    // ledger walks the fills in turn, and an add and a partial of the same moment are not the same either way round.
    const [links, counts, allFills] = await Promise.all([
      on.select().from(tradeMistakes).where(under(tradeMistakes.tradeId)).orderBy(tradeMistakes.id),
      // Counts only — the payloads stay in trade_images until a detail view asks.
      on
        .select({ tradeId: tradeImages.tradeId, n: sqlx<number>`count(*)::int` })
        .from(tradeImages)
        .where(under(tradeImages.tradeId))
        .groupBy(tradeImages.tradeId),
      on.select().from(tradeFills).where(under(tradeFills.tradeId)).orderBy(tradeFills.time, tradeFills.id),
    ]);
    const countFor = new Map(counts.map((c) => [c.tradeId, c.n]));
    // Grouped once. Filtering the whole tag and fill lists per trade was
    // trades × (tags + fills), and this runs on every journal read, every
    // trade created and every sync.
    const tagsFor = new Map<number, number[]>();
    for (const l of links) {
      const list = tagsFor.get(l.tradeId);
      if (list) list.push(l.mistakeTagId);
      else tagsFor.set(l.tradeId, [l.mistakeTagId]);
    }
    const fillsFor = new Map<number, typeof allFills>();
    for (const f of allFills) {
      const list = fillsFor.get(f.tradeId);
      if (list) list.push(f);
      else fillsFor.set(f.tradeId, [f]);
    }
    return rows.map((t) => ({
      ...t,
      mistakeTagIds: tagsFor.get(t.id) ?? [],
      imageCount: countFor.get(t.id) ?? 0,
      fills: fillsFor.get(t.id) ?? [],
    }));
  }

  async getTrade(id: number): Promise<TradeWithTags | undefined> {
    const [t] = await db
      .select()
      .from(trades)
      .where(and(eq(trades.id, id), this.owns(trades)));
    if (!t) return undefined;
    return {
      ...t,
      mistakeTagIds: await this.tagIdsFor(id),
      imageCount: await this.imageCountFor(id),
      fills: await this.fillsFor(id),
    };
  }

  /*
   * The narrow reads below stand in for `listTrades()` followed by a filter, where the caller wanted a few trades of
   * a long journal. Each gives the rows that filter kept, whole and in the journal's order, and never a paper trade.
   */

  /** The journal's trades among these ids: the ones a day's debrief names. Someone else's id finds nothing. */
  async listTradesByIds(ids: number[]): Promise<TradeWithTags[]> {
    // A number the id column cannot hold is no trade's id: passed over, where Postgres would refuse the whole read.
    const real = ids.filter((id) => id > 0 && id <= 2_147_483_647);
    if (real.length === 0) return [];
    return this.tradesWhere(and(this.owns(trades), eq(trades.paper, false), inArray(trades.id, real)));
  }

  /** The journal's trades whose way in (limit or market) was never recorded: what the venue is asked about. */
  async listTradesWithoutEntryType(): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.paper, false), isNull(trades.entryType)));
  }

  /**
   * Where and when he got in, one way: the six columns "did he take this setup" reads (shared/setup-watch.ts), for
   * every journal trade in that direction. No notes, fills, demons or screenshots come with them.
   */
  async entriesOf(
    direction: string,
  ): Promise<{ symbol: string; direction: string; entryPrice: number; entryTime: string; status: string; cancelReason: string | null }[]> {
    return db
      .select({ symbol: trades.symbol, direction: trades.direction, entryPrice: trades.entryPrice, entryTime: trades.entryTime, status: trades.status, cancelReason: trades.cancelReason })
      .from(trades)
      .where(and(this.owns(trades), eq(trades.paper, false), eq(trades.direction, direction)));
  }

  /** A trade as it is written: every writer comes through here — the form, an import, a sync — so the 1R default is applied once, here, for all of them. */
  private tradeRow(t: InsertTrade) {
    const withTarget = { ...(t as any), ...targetFields(t as any), ...noteFields(t as any) };
    if (withTarget.terminal) forgetTerminalUsers();
    // A finished trade logged with its note has been gone over in the logging.
    if (withTarget.status === "closed" && String(withTarget.notes ?? "").trim() && !withTarget.reviewedAt) withTarget.reviewedAt = new Date().toISOString();
    return { ...withTarget, userId: this.userId };
  }

  /**
   * Many trades at once, all or none: an import that fails part-way writes nothing, so trying it again cannot
   * double the rows that did go in.
   */
  async createTrades(ts: InsertTrade[]): Promise<TradeWithTags[]> {
    if (!ts.length) return [];
    const values = ts.map((t) => this.tradeRow(t));
    const rows = await db.transaction(async (tx) => {
      const out: (typeof trades.$inferSelect)[] = [];
      // In pieces: one insert carries at most 65,534 values.
      for (let i = 0; i < values.length; i += 200) out.push(...(await tx.insert(trades).values(values.slice(i, i + 200)).returning()));
      return out;
    });
    notify(this.userId, "trades");
    for (const row of rows) if (row.status === "open" && Date.now() - Date.parse(row.entryTime) < 15 * 60_000) tellTrade(this.userId, "opened", row);
    return rows.map((row) => ({ ...row, mistakeTagIds: [], imageCount: 0, fills: [] }));
  }

  async createTrade(t: InsertTrade, tagIds: number[] = []): Promise<TradeWithTags> {
    const [row] = await db.insert(trades).values(this.tradeRow(t)).returning();
    if (tagIds.length) await this.setTags(row.id, tagIds);
    notify(this.userId, "trades", { id: row.id });
    // A position met on the venue just now, not an old trade being logged or imported.
    if (row.status === "open" && Date.now() - Date.parse(row.entryTime) < 15 * 60_000) tellTrade(this.userId, "opened", row);
    return {
      ...row,
      mistakeTagIds: await this.tagIdsFor(row.id),
      imageCount: 0,
      fills: [],
    };
  }

  async updateTrade(
    id: number,
    t: UpdateTrade,
    tagIds?: number[],
    /** `quiet`: bookkeeping nobody is shown — the watch's "checked at" stamp — so no page is told to reload. */
    opts: { quiet?: boolean } = {},
  ): Promise<TradeWithTags | undefined> {
    /*
     * The 1R default, kept in step: judged on the row as it will be, so a
     * patch that moves the stop moves a default target with it, and one that
     * clears the target on a trade with a stop gets the default back.
     */
    const touchesTarget = ["initialStop", "initialTarget", "entryPrice", "direction", "status"].some((k) => k in t);
    // The plan changed: the trade played again on the candles no longer describes it, and is worked out afresh.
    const touchesPlan = REPLAY_PLAN.some((k) => k in t);
    // The one note, with the why derived from it (shared/notes.ts).
    const touchesNote = ["notes", "rationale", "reviewNote"].some((k) => k in t);
    let statusBefore: string | null = null;
    if (Object.keys(t).length > 0 && (touchesTarget || touchesNote)) {
      const [before] = await db.select().from(trades).where(and(eq(trades.id, id), this.owns(trades)));
      statusBefore = before?.status ?? null;
      if (before && touchesTarget) t = { ...t, ...targetFields({ ...before, ...(t as any) }, t as any) } as UpdateTrade;
      if (before && touchesNote) t = { ...t, ...noteFields(t as any, before) } as UpdateTrade;
    }
    if (touchesPlan) (t as any).replay = null;
    // Drizzle throws on an empty SET clause, so a tags-only patch just reads.
    const [row] =
      Object.keys(t).length > 0
        ? await db
            .update(trades)
            .set(t as any)
            .where(and(eq(trades.id, id), this.owns(trades)))
            .returning()
        : await db
            .select()
            .from(trades)
            .where(and(eq(trades.id, id), this.owns(trades)));
    if (!row) return undefined;
    // The status moved: a waiting trade filled, or a running one ended. Told once, as it happens.
    if ("status" in t && statusBefore && statusBefore !== row.status) {
      if (statusBefore === "pending" && row.status === "open") tellTrade(this.userId, "opened", row);
      else if (statusBefore === "open" && row.status === "closed") tellTrade(this.userId, "closed", row);
    }
    /*
     * The note is the review (shared/review.ts): a closed trade that has
     * words on it carries the stamp too, so every count that reads the
     * stamp — the week's debt, the XP — agrees with the one that reads the
     * note. Written once, after the row is what it will be.
     */
    if (row.status === "closed" && String(row.notes ?? "").trim() && !row.reviewedAt) {
      const [stamped] = await db
        .update(trades)
        .set({ reviewedAt: new Date().toISOString() })
        .where(and(eq(trades.id, id), this.owns(trades)))
        .returning();
      if (stamped) Object.assign(row, stamped);
    }
    if (tagIds) await this.setTags(id, tagIds);
    if (!opts.quiet) notify(this.userId, "trades", { id });
    return {
      ...row,
      mistakeTagIds: await this.tagIdsFor(id),
      imageCount: await this.imageCountFor(id),
      fills: await this.fillsFor(id),
    };
  }

  /**
   * Delete a trade and everything hanging off it.
   *
   * In one transaction, because there are no foreign keys to cascade for us:
   * four separate statements mean a crash between them leaves images and
   * fills pointing at a trade that no longer exists, which nothing will ever
   * surface again and nothing will ever clean up.
   */
  async deleteTrade(id: number): Promise<void> {
    if (!(await this.ownsTrade(id))) return;
    await db.transaction(async (tx) => {
      await tx.delete(tradeMistakes).where(eq(tradeMistakes.tradeId, id));
      await tx.delete(tradeImages).where(eq(tradeImages.tradeId, id));
      await tx.delete(tradeFills).where(eq(tradeFills.tradeId, id));
      await tx.delete(trades).where(and(eq(trades.id, id), this.owns(trades)));
    });
    notify(this.userId, "trades", { id, gone: true });
  }

  /* -------------------------------- fills ------------------------------- */

  private async fillsFor(tradeId: number): Promise<TradeFill[]> {
    return db
      .select()
      .from(tradeFills)
      .where(eq(tradeFills.tradeId, tradeId))
      .orderBy(tradeFills.time, tradeFills.id);
  }

  async addFill(
    tradeId: number,
    f: { kind: string; price: number; size: number; time: string; note?: string | null },
  ): Promise<TradeFill | undefined> {
    if (!(await this.ownsTrade(tradeId))) return undefined;
    const [row] = await db
      .insert(tradeFills)
      .values({ tradeId, kind: f.kind, price: f.price, size: f.size, time: f.time, note: f.note ?? null })
      .returning();
    notify(this.userId, "trades", { id: tradeId });
    return row;
  }

  async deleteFill(id: number): Promise<void> {
    const [fill] = await db.select().from(tradeFills).where(eq(tradeFills.id, id));
    if (!fill || !(await this.ownsTrade(fill.tradeId))) return;
    await db.delete(tradeFills).where(eq(tradeFills.id, id));
    notify(this.userId, "trades", { id: fill.tradeId });
  }

  /**
   * A trade logged in dollars put in coins, its fills with it, in one transaction: a restart part-way cannot leave
   * some fills in coins under a trade still marked as dollars, which the next pass would divide again.
   * Does nothing to a trade already in coins.
   */
  async sizeInCoins(tradeId: number): Promise<void> {
    const changed = await db.transaction(async (tx) => {
      const [t] = await tx
        .select()
        .from(trades)
        .where(and(eq(trades.id, tradeId), this.owns(trades)))
        .for("update");
      if (!t || t.sizeUnit !== "quote" || !(t.entryPrice > 0)) return false;
      await tx
        .update(tradeFills)
        .set({ size: sqlx`${tradeFills.size} / ${tradeFills.price}` })
        .where(and(eq(tradeFills.tradeId, tradeId), gt(tradeFills.price, 0)));
      await tx.update(trades).set({ size: t.size / t.entryPrice, sizeUnit: "base" }).where(eq(trades.id, tradeId));
      return true;
    });
    if (changed) notify(this.userId, "trades", { id: tradeId });
  }

  /* --------------------------- account settings -------------------------- */

  async listAccountSettings(): Promise<AccountSettings[]> {
    return db
      .select()
      .from(accountSettings)
      .where(this.owns(accountSettings))
      .orderBy(accountSettings.name);
  }

  /**
   * Move every trade from one account onto another.
   *
   * The case this exists for: an evaluation is passed and becomes a funded
   * account with a different name. The trades that got you there are real
   * trades and belong in the record — they were simply logged under the name
   * the account had at the time.
   *
   * One statement, so a half-moved account cannot exist. The source's
   * settings row goes with it: leaving it behind would keep a dead account in
   * every picker forever.
   */
  async mergeAccounts(from: string, into: string): Promise<number> {
    const a = from.trim();
    const b = into.trim();
    if (!a || !b || a.toLowerCase() === b.toLowerCase()) return 0;
    return db.transaction(async (tx) => {
      const moved = await tx
        .update(trades)
        .set({ account: b })
        .where(and(eq(trades.account, a), this.owns(trades)))
        .returning({ id: trades.id });
      // The balance history goes with the trades. Left behind, the merged
      // account lost its curve and the old name lived on in every balance list.
      await tx
        .update(accountBalances)
        .set({ account: b })
        .where(and(eq(accountBalances.account, a), this.owns(accountBalances)));
      await tx
        .delete(accountSettings)
        .where(and(eq(accountSettings.name, a), this.owns(accountSettings)));
      return moved.length;
    }).finally(forgetAccountSettings);
  }

  async upsertAccountSettings(s: UpsertAccountSettings): Promise<AccountSettings> {
    const name = s.name.trim();
    const [existing] = await db
      .select()
      .from(accountSettings)
      .where(and(eq(accountSettings.name, name), this.owns(accountSettings)));
    if (existing) {
      const [row] = await db
        .update(accountSettings)
        .set({
          feeMode: s.feeMode,
          makerFee: s.makerFee,
          takerFee: s.takerFee,
          // Omitted means "leave it as it is": the fee editor saves without
          // knowing about kinds, and it must not quietly relive an account.
          ...(s.kind ? { kind: s.kind } : {}),
          ...(s.track !== undefined ? { track: s.track } : {}),
          ...(s.wallet !== undefined ? { wallet: s.wallet } : {}),
          // A relay: its token is minted once and kept until the relay is given up.
          ...(s.relay === true ? { relayToken: existing.relayToken ?? newRelayToken() } : s.relay === false ? { relayToken: null, binanceKey: null, binanceSecret: null, binanceTrade: false, binanceIpLocked: null } : {}),
          // The route has already sealed the secret and checked the key's
          // permissions by the time it gets here; null on the key clears both.
          ...(s.binanceKey !== undefined
            ? {
                binanceKey: s.binanceKey,
                binanceSecret: s.binanceKey ? (s.binanceSecret ?? null) : null,
                // A new key brings its own venue and permission; clearing
                // the key puts both back to the harmless defaults.
                binanceEnv: s.binanceKey ? (s.binanceEnv ?? "live") : "live",
                binanceTrade: s.binanceKey ? (s.binanceTrade ?? false) : false,
                binanceIpLocked: s.binanceKey ? (s.binanceIpLocked ?? null) : null,
              }
            : {}),
        })
        .where(eq(accountSettings.id, existing.id))
        .returning();
      forgetAccountSettings();
      return row;
    }
    const [row] = await db
      .insert(accountSettings)
      .values({
        name,
        feeMode: s.feeMode,
        makerFee: s.makerFee,
        takerFee: s.takerFee,
        kind: s.kind ?? "live",
        track: s.track ?? false,
        wallet: s.wallet ?? null,
        relayToken: s.relay === true ? newRelayToken() : null,
        binanceKey: s.binanceKey ?? null,
        binanceSecret: s.binanceKey ? (s.binanceSecret ?? null) : null,
        binanceEnv: s.binanceKey ? (s.binanceEnv ?? "live") : "live",
        binanceTrade: s.binanceKey ? (s.binanceTrade ?? false) : false,
        binanceIpLocked: s.binanceKey ? (s.binanceIpLocked ?? null) : null,
        userId: this.userId,
      })
      .returning();
    forgetAccountSettings();
    return row;
  }

  /* ------------------------------- balances ------------------------------ */

  async listAccountBalances(): Promise<AccountBalance[]> {
    return db
      .select()
      .from(accountBalances)
      .where(this.owns(accountBalances))
      .orderBy(accountBalances.at);
  }

  async addAccountBalance(b: InsertAccountBalance): Promise<AccountBalance> {
    const [row] = await db
      .insert(accountBalances)
      .values({
        account: b.account.trim(),
        at: b.at ?? new Date().toISOString(),
        balance: b.balance,
        note: b.note ?? null,
        userId: this.userId,
      })
      .returning();
    return row;
  }

  async deleteAccountBalance(id: number): Promise<void> {
    await db
      .delete(accountBalances)
      .where(and(eq(accountBalances.id, id), this.owns(accountBalances)));
  }

  /* ------------------------------- chapters ------------------------------ */

  async listChapters(): Promise<Chapter[]> {
    return db.select().from(chapters).where(this.owns(chapters)).orderBy(chapters.startedAt, chapters.id);
  }

  async createChapter(c: InsertChapter): Promise<Chapter> {
    const [row] = await db
      .insert(chapters)
      .values({
        startedAt: c.startedAt ?? new Date().toISOString(),
        name: c.name?.trim() || null,
        note: c.note?.trim() || null,
        createdAt: new Date().toISOString(),
        userId: this.userId,
      })
      .returning();
    return row;
  }

  async updateChapter(id: number, c: InsertChapter): Promise<Chapter | undefined> {
    const patch: Partial<typeof chapters.$inferInsert> = {};
    if (c.startedAt !== undefined) patch.startedAt = c.startedAt;
    if (c.name !== undefined) patch.name = c.name?.trim() || null;
    if (c.note !== undefined) patch.note = c.note?.trim() || null;
    if (Object.keys(patch).length === 0) {
      const [row] = await db.select().from(chapters).where(and(eq(chapters.id, id), this.owns(chapters)));
      return row;
    }
    const [row] = await db
      .update(chapters)
      .set(patch)
      .where(and(eq(chapters.id, id), this.owns(chapters)))
      .returning();
    return row;
  }

  async deleteChapter(id: number): Promise<void> {
    await db.delete(chapters).where(and(eq(chapters.id, id), this.owns(chapters)));
  }

  /** Every trade the terminal sent and is still responsible for reading back. */
  /** The trades the terminal or the tracker has a hand in: with `openOnly`, those still on or waiting to fill. */
  /** The server's replay of a trade, kept on it. Quiet: no page is told to reload for it. */
  async setReplay(id: number, replay: string): Promise<void> {
    await db.update(trades).set({ replay }).where(and(eq(trades.id, id), this.owns(trades)));
  }

  /** The terminal trades on now, status "open" alone: what the tracker reads every pass, from the open-trades index. */
  async listTerminalOpen(): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.status, "open"), isNotNull(trades.terminal), ne(trades.terminal, "")));
  }

  async listTerminalTrades(openOnly = false): Promise<TradeWithTags[]> {
    // A ref, not an empty string: a trade logged by hand carries "" there, and is nobody's errand.
    const base = and(this.owns(trades), isNotNull(trades.terminal), ne(trades.terminal, ""), ne(trades.status, "cancelled"));
    return this.tradesWhere(openOnly ? and(base, inArray(trades.status, ["open", "pending"])) : base);
  }

  /**
   * The terminal trades the watch still has something to do for: the ones
   * on, and the closed ones still owed an errand. A closed trade is owed its
   * plan's answer while it closed after `since`, and, when a reader is set
   * up (`wantReview`), its review for as long as it has none. Every other
   * closed trade is finished business: the pass that took the closed ones
   * read them all, fills and tags too, every five minutes, to do nothing
   * with each, and for an account whose trades all come from the tracker
   * that was the whole journal.
   *
   * The review is looked for in the ref's text, where it is written as a
   * key of its own; "reviewTriedAt" is a different key and does not match.
   */
  async listTerminalTradesOwed(since: string, wantReview: boolean): Promise<TradeWithTags[]> {
    const base = and(this.owns(trades), isNotNull(trades.terminal), ne(trades.terminal, ""), ne(trades.status, "cancelled"));
    const closedAfter = sqlx`COALESCE(${trades.exitTime}, ${trades.entryTime}) > ${since}`;
    const unreviewed = sqlx`${trades.terminal} NOT LIKE ${'%"review":%'}`;
    const owed = wantReview ? or(closedAfter, unreviewed) : closedAfter;
    return this.tradesWhere(and(base, or(inArray(trades.status, ["open", "pending"]), and(eq(trades.status, "closed"), owed))));
  }

  async logTerminal(row: Omit<typeof terminalLog.$inferInsert, "userId" | "id">): Promise<void> {
    await db.insert(terminalLog).values({ ...row, userId: this.userId });
  }

  async listTerminalLog(limit = 50): Promise<TerminalLogRow[]> {
    return db
      .select()
      .from(terminalLog)
      .where(this.owns(terminalLog))
      .orderBy(desc(terminalLog.id))
      .limit(limit);
  }

  /** The actions of one kind already logged for a trade: what was told about it, so a restart does not tell it twice. */
  async terminalActionsFor(tradeId: number, prefix: string): Promise<string[]> {
    const rows = await db
      .select({ action: terminalLog.action })
      .from(terminalLog)
      .where(and(this.owns(terminalLog), eq(terminalLog.tradeId, tradeId), like(terminalLog.action, `${prefix.replace(/[%_\\]/g, "\\$&")}%`)));
    return rows.map((r) => r.action);
  }

  /** Trades waiting for a fill whose venue id starts with `prefix`: the resting orders an account's tracker wrote. */
  async listPendingByExternal(prefix: string): Promise<TradeWithTags[]> {
    return this.tradesWhere(and(this.owns(trades), eq(trades.status, "pending"), like(trades.externalId, `${prefix.replace(/[%_\\]/g, "\\$&")}%`)));
  }

  async tradeByExternalId(externalId: string): Promise<TradeWithTags | undefined> {
    const [row] = await db
      .select({ id: trades.id })
      .from(trades)
      .where(and(eq(trades.externalId, externalId), this.owns(trades)))
      .limit(1);
    return row ? this.getTrade(row.id) : undefined;
  }

  /* -------------------------------- images ------------------------------- */

  private async imageCountFor(tradeId: number): Promise<number> {
    const [row] = await db
      .select({ n: sqlx<number>`count(*)::int` })
      .from(tradeImages)
      .where(eq(tradeImages.tradeId, tradeId));
    return row?.n ?? 0;
  }

  /**
   * How much of the database YOUR screenshots occupy: the bytes of each one's
   * text, which IS the stored size for a text column — the honest number to
   * hold against Neon's free-tier 512 MB. Scoped to this account: someone
   * else's screenshots are not your storage problem.
   *
   * octet_length, not length: Postgres keeps a long value's size beside it,
   * so the bytes are known without reading the screenshot, while counting
   * characters reads every screenshot whole, every time. A screenshot is a
   * base64 data URL, one byte a character, so the two are the same number.
   */
  async imageUsage(): Promise<{ images: number; bytes: number }> {
    // Joined to the account's trades in the database. Reading every trade id and sending them back, one parameter
    // each, grew with the journal and could not pass Postgres's 65,535 parameters: no answer past that many trades.
    const [row] = await db
      .select({
        images: sqlx<number>`count(*)::int`,
        bytes: sqlx<number>`coalesce(sum(octet_length(${tradeImages.data})), 0)::bigint`,
      })
      .from(tradeImages)
      .innerJoin(trades, eq(trades.id, tradeImages.tradeId))
      .where(this.owns(trades));
    return { images: row?.images ?? 0, bytes: Number(row?.bytes ?? 0) };
  }

  async listTradeImages(tradeId: number): Promise<TradeImage[]> {
    if (!(await this.ownsTrade(tradeId))) return [];
    return db
      .select()
      .from(tradeImages)
      .where(eq(tradeImages.tradeId, tradeId))
      .orderBy(tradeImages.id);
  }

  async listTradeImageRefs(tradeId: number): Promise<Omit<TradeImage, "data">[]> {
    if (!(await this.ownsTrade(tradeId))) return [];
    return db
      .select({ id: tradeImages.id, tradeId: tradeImages.tradeId, kind: tradeImages.kind, createdAt: tradeImages.createdAt })
      .from(tradeImages)
      .where(eq(tradeImages.tradeId, tradeId))
      .orderBy(tradeImages.id);
  }

  async tradeImageData(id: number): Promise<string | null> {
    const [img] = await db.select({ tradeId: tradeImages.tradeId, data: tradeImages.data }).from(tradeImages).where(eq(tradeImages.id, id));
    if (!img || !(await this.ownsTrade(img.tradeId))) return null;
    return img.data;
  }

  async countTradeImages(tradeId: number): Promise<number> {
    return this.imageCountFor(tradeId);
  }

  async addTradeImage(
    tradeId: number,
    kind: string,
    data: string,
  ): Promise<TradeImage | undefined> {
    if (!(await this.ownsTrade(tradeId))) return undefined;
    const [row] = await db
      .insert(tradeImages)
      .values({ tradeId, kind, data, createdAt: new Date().toISOString() })
      .returning();
    return row;
  }

  async deleteTradeImage(id: number): Promise<void> {
    const [img] = await db.select().from(tradeImages).where(eq(tradeImages.id, id));
    if (!img || !(await this.ownsTrade(img.tradeId))) return;
    await db.delete(tradeImages).where(eq(tradeImages.id, id));
  }

  /* ------------------------------- demons -------------------------------- */

  async listMistakeTags(): Promise<MistakeTag[]> {
    return db
      .select()
      .from(mistakeTags)
      .where(this.owns(mistakeTags))
      // id breaks ties: sort_order alone leaves the order of equal rows to the
      // planner, so a list can come back shuffled between two identical reads.
      .orderBy(mistakeTags.sortOrder, mistakeTags.id);
  }

  async createMistakeTag(t: InsertMistakeTag): Promise<MistakeTag> {
    const [row] = await db
      .insert(mistakeTags)
      .values({ ...(t as any), userId: this.userId })
      .returning();
    return row;
  }

  async updateMistakeTag(
    id: number,
    t: Partial<InsertMistakeTag>,
  ): Promise<MistakeTag | undefined> {
    const [row] = await db
      .update(mistakeTags)
      .set(t as any)
      .where(and(eq(mistakeTags.id, id), this.owns(mistakeTags)))
      .returning();
    return row;
  }

  async deleteMistakeTag(id: number): Promise<void> {
    const [tag] = await db
      .select({ id: mistakeTags.id })
      .from(mistakeTags)
      .where(and(eq(mistakeTags.id, id), this.owns(mistakeTags)));
    if (!tag) return;
    await db.delete(tradeMistakes).where(eq(tradeMistakes.mistakeTagId, id));
    await db.delete(mistakeTags).where(and(eq(mistakeTags.id, id), this.owns(mistakeTags)));
  }

  /* --------------------------- weekly reviews ---------------------------- */

  async listWeeklyReviews(): Promise<WeeklyReview[]> {
    return db
      .select()
      .from(weeklyReviews)
      .where(this.owns(weeklyReviews))
      .orderBy(desc(weeklyReviews.weekStart));
  }

  async createWeeklyReview(r: InsertWeeklyReview): Promise<WeeklyReview> {
    // One statement against the (user_id, week_start) unique index, as a day's note is written: two at once is one row.
    const [row] = await db
      .insert(weeklyReviews)
      .values({ ...(r as any), userId: this.userId })
      .onConflictDoUpdate({ target: [weeklyReviews.userId, weeklyReviews.weekStart], set: r as any })
      .returning();
    return row;
  }

  /**
   * Store the week's insights without touching its manual plan. Kept separate
   * from createWeeklyReview because that one replaces the row wholesale, which
   * would silently wipe a "fix one" plan the trader wrote by hand.
   */
  async upsertWeeklyInsights(weekStart: string, insights: string): Promise<WeeklyReview> {
    const [row] = await db
      .insert(weeklyReviews)
      .values({
        weekStart,
        insights,
        submittedAt: new Date().toISOString(),
        userId: this.userId,
      } as any)
      .onConflictDoUpdate({ target: [weeklyReviews.userId, weeklyReviews.weekStart], set: { insights } })
      .returning();
    return row;
  }

  /* ----------------------------- daily notes ----------------------------- */

  async listDailyNotes(): Promise<DailyNote[]> {
    return db
      .select()
      .from(dailyNotes)
      .where(this.owns(dailyNotes))
      .orderBy(desc(dailyNotes.day));
  }

  /**
   * Last write wins, whole-body. The note is one file edited in one textarea,
   * so field-level merging has nothing to merge — and an upsert keyed on the
   * day means "save" never has to know whether today's file exists yet.
   */
  async upsertDailyNote(day: string, body: string): Promise<DailyNote> {
    const updatedAt = new Date().toISOString();
    /*
     * One statement, against the (user_id, day) unique index. Select-then-
     * insert lost a race whenever two autosaves of a new day's note were in
     * flight at once — the debounce plus a slow database is enough — and the
     * one rejected was usually the later, longer text.
     */
    const [row] = await db
      .insert(dailyNotes)
      .values({ day, body, updatedAt, userId: this.userId })
      .onConflictDoUpdate({ target: [dailyNotes.userId, dailyNotes.day], set: { body, updatedAt } })
      .returning();
    return row;
  }

  /** The plan's reading, kept with the note. Only on the note as it was read: a newer text keeps its own. */
  async setDailyNoteParsed(day: string, body: string, parsed: string): Promise<void> {
    await db
      .update(dailyNotes)
      .set({ parsed })
      .where(and(this.owns(dailyNotes), eq(dailyNotes.day, day), eq(dailyNotes.body, body)));
  }
}

/** The only way to get a storage instance. There is no unscoped one. */
export function storageFor(userId: number): DatabaseStorage {
  return new DatabaseStorage(userId);
}
