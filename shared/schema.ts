import { ENTRY_TYPES } from "./entry-type";
import {
  pgTable,
  text,
  integer,
  serial,
  boolean,
  doublePrecision,
  primaryKey,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { exitReasonEnum, missingRisk, noManagementOutcomeEnum } from "./trade-helpers";
import { DEFAULT_PREFS } from "./prefs-default";

/*
 * The helpers a browser needs at run time live in their own files, so the
 * client can have them without this one: this file is the database's tables
 * and the request schemas built from them, and a page that only wants to
 * read a JSON column should not have to load either. They are exported from
 * here as before for everything on the server.
 */
export { exitReasonEnum, missingRisk, needsRisk, noManagementOutcomeEnum, parseExtraTargets, parsePlaybook, playbookSchema, type TradePlaybook } from "./trade-helpers";
export { DEFAULT_PREFS };
import { DEFAULT_GUARDRAILS, guardRailsPatchSchema, guardRailsSchema, readGuardRails } from "./guardrails";
import { DEFAULT_GATE, gateSettingsPatchSchema, gateSettingsSchema, readGate } from "./gate";

/* =============================== users ============================== */

/**
 * One row per person with a journal.
 *
 * Identity is Google's, not ours: `googleSub` is the stable subject id from
 * the ID token and is the only thing joined on. Email is stored for display
 * and for the allowlist, but never used as the key — people change the email
 * on a Google account, and a journal that loses its owner because they renamed
 * their mailbox would be a very expensive kind of tidy.
 *
 * No password column, deliberately. There is nothing here to leak, nothing to
 * reset, and no second way in to get wrong.
 */
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  /** Google's `sub` claim — stable for the life of the account. */
  googleSub: text("google_sub").notNull().unique(),
  email: text("email").notNull(),
  name: text("name"),
  picture: text("picture"),
  /**
   * The account that inherited everything logged before sign-in existed.
   * Exactly one row can carry it; see the migration in server/storage.ts.
   */
  isOwner: boolean("is_owner").notNull().default(false),
  createdAt: text("created_at").notNull(),
  lastLoginAt: text("last_login_at"),
  /**
   * The person's own settings, as JSON (see userPrefsSchema). On the user row
   * rather than in the browser so a rule you set yourself — how hard to push
   * the review — holds on the phone as well as the laptop.
   */
  prefs: text("prefs"),
  /** A trial journal (server/trial.ts): the Hyperliquid wallet it was read from. Null for every real account. */
  guestWallet: text("guest_wallet"),
  /** When the trial journal is deleted unless its visitor signs up. */
  guestUntil: text("guest_until"),
  /** When its wallet was last read: a second visit within the hour reads nothing again. */
  guestSyncedAt: text("guest_synced_at"),
});

export type User = typeof users.$inferSelect;

export const reviewModeEnum = z.enum(["off", "remind", "enforce"]);
export const userPrefsSchema = z.object({
  reviewMode: reviewModeEnum,
  /**
   * When "enforce" was last switched on. Only trades that finished after it
   * can close the record — turning the rule on must not lock anyone out over
   * a backlog they never agreed to be held to.
   */
  reviewEnforcedSince: z.string().nullable(),
  /** The signed-in person's own loss and tilt limits (shared/guardrails.ts). */
  guard: guardRailsSchema,
  /** The pre-trade gate: the questions, and where it stands in the way (shared/gate.ts). */
  gate: gateSettingsSchema,
});
export type UserPrefs = z.infer<typeof userPrefsSchema>;
export const updateUserPrefsSchema = z.object({ reviewMode: reviewModeEnum, guard: guardRailsPatchSchema, gate: gateSettingsPatchSchema }).partial().strict();
export type UpdateUserPrefs = z.infer<typeof updateUserPrefsSchema>;

/** Stored prefs, read leniently: a field that is missing or malformed takes its default. */
export function readPrefs(raw: string | null | undefined): UserPrefs {
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const o = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  const mode = reviewModeEnum.safeParse(o.reviewMode);
  return {
    reviewMode: mode.success ? mode.data : DEFAULT_PREFS.reviewMode,
    reviewEnforcedSince: typeof o.reviewEnforcedSince === "string" ? o.reviewEnforcedSince : null,
    guard: readGuardRails(o.guard),
    gate: readGate(o.gate),
  };
}

/** What the client is told about itself. Never the sub, which is a secret id. */
export interface SessionUser {
  id: number;
  email: string;
  name: string | null;
  picture: string | null;
  isOwner: boolean;
}

/* ========================== tradingStyles =========================== */

/**
 * A trading style doubles as the account: "NQ scalps" and "crypto swings" are
 * different books with different hold times and R profiles, so their stats,
 * demon streaks and guardrails must never pool. Every trade belongs to at most
 * one style (null = logged before styles existed, shown as "Unassigned").
 */
export const tradingStyles = pgTable("trading_styles", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  color: text("color").notNull().default("slate"),
  sortOrder: integer("sort_order").notNull().default(0),
  /**
   * The hours this book is supposed to trade, "HH:MM" local, both optional.
   * The hour-of-day breakdown can show that 14:00 loses money; the window is
   * how that finding becomes enforcement — logging an entry outside it gets a
   * warning at the moment the decision is being made, not in next week's stats.
   */
  sessionStart: text("session_start"),
  sessionEnd: text("session_end"),
  /**
   * How many entries a day this book allows before the next one is tilt by
   * default. Null means the book has no number, and the meter uses only the
   * other signs.
   */
  maxTradesPerDay: integer("max_trades_per_day"),
  /**
   * Dollars this book normally risks. A scalper's risk is the same most of
   * the time, and typing it on every line is the friction that stops the
   * logging — so it is set once here and overridden on the line when a
   * trade was different.
   */
  defaultRisk: doublePrecision("default_risk"),
});

const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24h)")
  .nullable()
  .optional();

export const insertTradingStyleSchema = createInsertSchema(tradingStyles)
  .omit({ id: true, userId: true })
  .extend({
    name: z.string().min(1),
    sessionStart: hhmm,
    sessionEnd: hhmm,
    maxTradesPerDay: z.number().int().positive().nullable().optional(),
    defaultRisk: z.number().positive().nullable().optional(),
  });

export type InsertTradingStyle = z.infer<typeof insertTradingStyleSchema>;
export type TradingStyle = typeof tradingStyles.$inferSelect;

/* ============================== trades ============================== */

export const trades = pgTable("trades", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  styleId: integer("style_id"),
  /**
   * The INSTRUMENT — "BTC", "NQ", "AAPL". What the stats group by, and what a
   * trader means when they say what they traded. Every expiry and every
   * contract size of the same underlying share it, which is the whole point.
   */
  symbol: text("symbol").notNull(),
  /**
   * The CONTRACT as written — "MBTZ6", "NANOBITH7" — when the trade was one.
   * Kept beside the instrument rather than folded into it because the two
   * answer different questions: the instrument groups the record, the contract
   * is what remembers how big one of them is. NULL for spot and equities,
   * where there is no contract to distinguish.
   */
  contract: text("contract"),
  direction: text("direction").notNull(), // 'long' | 'short'
  size: doublePrecision("size").notNull(),
  /**
   * How `size` is denominated. Futures are sized in contracts ("base"); crypto
   * is usually sized by USD notional ("quote"), which is how the venues report
   * it and how it is actually decided. Storing the unit beats converting on the
   * way in — the number you typed is the number you see.
   * Defaults to "base" so every pre-existing row keeps its meaning.
   */
  sizeUnit: text("size_unit").notNull().default("base"), // 'base' | 'quote'
  /**
   * Dollars per point of price movement, per contract. Derived from the symbol
   * as typed ("MNQU6" → 2) and stored on the trade, so history keeps the value
   * that applied when it was logged even if the contract table changes later.
   * 1 for crypto/equities, where price is already in quote currency.
   */
  pointValue: doublePrecision("point_value").notNull().default(1),
  entryPrice: doublePrecision("entry_price").notNull(),
  // Nullable because a PENDING trade is just a resting limit order — it has an
  // entry and nothing else yet. Both become required the moment it fills; see
  // insertTradeSchema's refinement.
  initialStop: doublePrecision("initial_stop"),
  /**
   * Every time the stop was moved, as a JSON StopMove[] (same text-column
   * convention as extraTargets). NULL means it never was.
   *
   * initialStop above stays exactly where it was set: it is the denominator
   * of every R on this trade, and rebasing it each time a stop is pulled up
   * would make the same trade a different number every time you managed it.
   * See shared/stops.ts.
   */
  stopMoves: text("stop_moves"),
  initialTarget: doublePrecision("initial_target"),
  /**
   * Planned scale-out levels beyond the first target, stored as a JSON
   * number[] (same text-column convention as rationaleTags). initialTarget
   * stays TP1 and keeps driving every R:R and planned-R figure — extra TPs
   * are where the partials are MEANT to happen, not a redefinition of the
   * plan's reward. NULL for the common single-target trade.
   */
  extraTargets: text("extra_targets"),
  /**
   * How the venue says the trade was managed: the stop placed and moved, the
   * take-profits rested and filled, the order that closed it. JSON
   * OrderStory (shared/order-story.ts), written only by a venue sync.
   */
  orderStory: text("order_story"),
  entryTime: text("entry_time").notNull(), // ISO
  exitPrice: doublePrecision("exit_price"),
  exitTime: text("exit_time"),
  status: text("status").notNull().default("open"), // 'pending' | 'open' | 'closed'
  /**
   * The trade should not have been taken: a verdict on the entry, never on
   * the outcome — a tilt trade that won is still tilt. Tilt trades stay
   * recorded and stay out of the plan book, so every headline number runs
   * without them unless the tilt book is asked for. See shared/tilt.ts.
   */
  tilt: boolean("tilt").notNull().default(false),
  /**
   * The opposite verdict, about the execution rather than the idea: you
   * waited for it, sized it, and left it alone. Nothing to do with whether
   * it paid — a trade can be executed perfectly and lose. The two flags are
   * exclusive; see exclusiveVerdict in shared/well-traded.ts.
   */
  wellTraded: boolean("well_traded").notNull().default(false),
  /**
   * The other answer to the same question: the execution was poor — chased
   * it, sized it wrong, managed it badly — whatever it paid. Never true
   * beside wellTraded (shared/well-traded.ts, exclusiveVerdict). Tilt is a
   * separate verdict on whether it should have been taken at all, and can
   * stand beside this one.
   */
  tradedPoorly: boolean("traded_poorly").notNull().default(false),
  /** The pre-trade gate's answers, as JSON (shared/gate.ts). Null: never asked, or not yet answered. */
  gate: text("gate"),
  /*
   * Recorded as a RESULT rather than as prices.
   *
   * A scalp is in and out inside a minute, and made to be logged in three
   * words: the ticker, what it made, and what it risked. There are no
   * levels to record and no chart to read it against — asking for entry,
   * stop, target and exit is what stops these being logged at all, and a
   * day of unlogged trades is the day you most need on the record.
   *
   * So the two numbers are stored as themselves. netPnl is the result as
   * it hit the account, already net of fees. riskAmount is what was at
   * risk, typed or taken from the style's default, and it is what makes R
   * possible on a trade with no stop: R is simply one over the other.
   * Both null on every ordinary trade, where prices say it better.
   */
  scalp: boolean("scalp").notNull().default(false),
  netPnl: doublePrecision("net_pnl"),
  riskAmount: doublePrecision("risk_amount"),
  /*
   * How far it went with you and against you, in the same money as the
   * result — the best and the worst it was ever showing. Optional, added
   * afterwards when a scalp turns out to be worth a second look: quick to
   * log is the whole point, and a form that asks for these up front is the
   * form the scalp log exists to avoid. In dollars rather than prices
   * because a scalp has no entry price to measure a price against; over the
   * risk they give exactly the MFE and MAE in R that every other trade has.
   */
  netMfe: doublePrecision("net_mfe"),
  netMae: doublePrecision("net_mae"),
  /*
   * Gone back over, on purpose, after the fact.
   *
   * Logging a trade and reviewing it are different acts at different
   * moments: one is done in the ninety seconds after the exit, with the
   * screen still in front of you, and the other is done cold on a Sunday
   * with the week laid out. A journal that never separates them is a
   * journal nobody re-reads, which is most of what a journal is for.
   *
   * reviewNote is what the second pass has to say — kept apart from notes,
   * which is what the close had to say, because overwriting one with the
   * other loses the half that was written while it was fresh.
   */
  reviewedAt: text("reviewed_at"),
  reviewNote: text("review_note"),
  exitReason: text("exit_reason"), // see exitReasonEnum — the fact, not the verdict
  /**
   * Why a trade ended without ever becoming a real position. Distinct from
   * exitReason, which describes how a position that DID exist was closed.
   */
  cancelReason: text("cancel_reason"), // 'not_filled' | 'pulled' | 'changed_mind'
  /**
   * How the trade was entered: 'limit' (rested on the book and was filled)
   * or 'market' (took liquidity: a market order, a stop, or a limit priced
   * through the book). Null when nothing says. Venue syncs read it from the
   * entry order's maker/taker flag, the terminal from the order it sent; a
   * person can set it or correct it. See shared/entry-type.ts.
   */
  entryType: text("entry_type"),
  /** The trade played again on the candles (shared/replay.ts), as JSON. Written by the server alone. */
  replay: text("replay"),
  /**
   * For an order that never filled: would the target have been reached anyway?
   * This is the counterfactual that makes "Didn't Take Planned Trade" costly
   * rather than merely annoying — missing a winner is the expensive half.
   */
  wouldHaveHitTarget: boolean("would_have_hit_target"),
  /**
   * Worst and best price WHILE THE TRADE WAS ON — entry to exit, nothing
   * after. The distinction is load-bearing: "it went higher" is two different
   * events. Higher BEFORE the exit and back down is giving a move back (a
   * late exit, the roundtrip family); higher AFTER the exit is a move you
   * were no longer in (an early exit). One field holding both reads every
   * missed run as a surrendered one, which inverts the verdict — the exact
   * bug that motivated postExitPeak below.
   */
  mae: doublePrecision("mae"),
  mfe: doublePrecision("mfe"),
  /**
   * The favourable extreme AFTER the exit, before price traded beyond the
   * original stop level. The endpoint is the thesis dying by the trade's own
   * definition — without one, "it would have gone higher" is true of
   * everything eventually and the field would measure patience, not exits.
   *
   * One rule covers both exit kinds. Closed at profit: how far it ran without
   * you before your stop level broke. Stopped out: you exited AT the stop, so
   * any further adverse print ends the counterfactual immediately — a value
   * here means price reversed from your stop without a new extreme first,
   * i.e. you were wicked out of a working trade. ≈exit means the stop was
   * right: it never came back.
   */
  postExitPeak: doublePrecision("post_exit_peak"),
  /**
   * The ADVERSE extreme after the exit — how much further it went against you
   * once you were out.
   *
   * The mirror of postExitPeak, and the only field in the journal that can
   * say an exit was RIGHT. Everything else here measures what an exit cost:
   * give-back above the tick, a run left behind above that. A log that only
   * ever prices the cost of getting out teaches one lesson — hold longer,
   * stop wider — and that lesson ends an account.
   *
   * Both exit kinds again. Stopped out: how far it kept falling after taking
   * you out, which IS the question "was my stop too tight" — a big number
   * means the stop saved you real money, ≈0 next to a high postExitPeak means
   * you were wicked out of a working trade. Closed in profit: how far it
   * dropped after you left, i.e. give-back you avoided by going when you did.
   */
  postExitAdverse: doublePrecision("post_exit_adverse"),
  noManagementOutcome: text("no_management_outcome"),
  /**
   * WHO answered noManagementOutcome — "manual" or "auto".
   *
   * Provenance rather than decoration. That field is what potentialR and
   * managementDeltaR are built from, and once a price feed can write into it,
   * "the market said so" and "I said so" have to stay distinguishable: a bad
   * symbol match or a gap in the candles would otherwise be indistinguishable
   * from your own judgement, forever. A manual answer is never overwritten by
   * an automatic one.
   */
  outcomeSource: text("outcome_source"),
  /** When the feed last looked, so a re-check knows what to skip. */
  outcomeCheckedAt: text("outcome_checked_at"),
  /**
   * Which book to read this trade's prices from, said by hand.
   *
   * "binance:BTCUSDT:futures" / "hyperliquid:BTC". Set only when the ticker
   * could not be matched — or was matched to the wrong thing — and it beats
   * every automatic rule, because somebody choosing a pair knows something
   * the parser does not. See shared/price-pair.ts.
   */
  pricePair: text("price_pair"),
  /** When the level was actually reached, for the notification and the chart. */
  outcomeHitAt: text("outcome_hit_at"), // 'target_first' | 'stop_first' | 'undetermined'
  setupScreenshot: text("setup_screenshot"),
  outcomeScreenshot: text("outcome_screenshot"),
  notes: text("notes"),
  rationale: text("rationale"), // raw quick-entry comment, e.g. "vah, 786 retest"
  rationaleTags: text("rationale_tags"), // JSON string[] — AI-normalized setup concepts
  playbook: text("playbook"), // JSON TradePlaybook — optional setup/edge checklist
  /**
   * Where the trade was executed — "Binance Futures", "Apex eval", "IBKR
   * real". Free text on purpose: accounts come and go (prop evals expire,
   * brokers change) and a managed table would make every one of them a
   * chore. The entry card re-offers every name already used, so spelling
   * stays consistent without any admin UI. NULL = not recorded.
   */
  account: text("account"),
  /**
   * Where the IDEA came from — a coach, a group, a person whose calls you
   * copy or trade alongside. "Daniel", "Severin", "CBS", "UB".
   *
   * Its own column rather than a tag, because the question it answers is
   * arithmetic and not description: following someone is a decision with an
   * expectancy, and "is this person +EV for me" needs a clean partition of
   * the log — every trade has exactly one origin, and a tag can be applied
   * twice or collide with a setup name. Free text with a picker of what you
   * have used before, exactly like `account`: the roster changes as groups
   * do, and a managed table would make every new name a chore.
   *
   * NULL means your own idea, which is the honest default and the baseline
   * every source gets compared against.
   */
  source: text("source"),
  /**
   * Total commission/fees paid on this trade, in dollars, both sides
   * included. When present it is DEDUCTED inside computeMetrics, so the R
   * and P&L shown everywhere are net — the number that actually hits the
   * account. NULL (the default, and all history) means "not recorded" and
   * changes nothing.
   */
  fees: doublePrecision("fees"),
  /**
   * Net funding over the hold, as it hit the account: positive received,
   * negative paid. Estimated from the venue's rate history for perps; null
   * until estimated, and never for anything that is not a perp.
   */
  funding: doublePrecision("funding"),
  fundingCheckedAt: text("funding_checked_at"),
  /**
   * Where the trade came from when a venue wrote it rather than a person:
   * "hl:<coin>:<first fill id>". Re-syncing finds the trade by this and
   * fills in its exit instead of logging it twice.
   */
  externalId: text("external_id"),
  /**
   * When a waiting trade's entry order was taken off the venue on purpose (ISO): the trade stays among the
   * waiting ones, risk and all, and one click rests the same order again. The tracker leaves it alone meanwhile.
   */
  pausedAt: text("paused_at"),
  /**
   * Limits placed together as one trade (a ladder across a zone, sent in one click) share this. Waiting, they are
   * listed as one; filled, the position they build is that one trade. A set whose trade closed before a limit
   * filled gives that limit, and those still waiting, a set of their own: the next fill is a new trade.
   */
  setId: text("set_id"),
  /** The legs of one pair trade (a long against a short, or a basket of them) share this. Each leg stays its own trade; lists show the pair as one. */
  pairId: text("pair_id"),
  /**
   * What the order was placed on, as the Terminal's ticket saw it when it went out: the level the entry sits on
   * (a fib ratio, a coach's level, a daily level, the VWAP), the chart's timeframe, the stop and target as set.
   * JSON EntryContext (shared/entry-context.ts). Written once; no venue sync touches it.
   */
  entryContext: text("entry_context"),
  /**
   * The orders behind a trade the terminal sent — JSON, see
   * shared/terminal.ts. Only the terminal writes it, and only trades that
   * carry it are read back from the venue by it.
   */
  terminal: text("terminal"),
  /**
   * Practice, not record: a trade the terminal sent to a testnet. It is kept
   * so the terminal can manage it and so its own page works, and it is left
   * out of the journal — every list, every figure — because testnet fills
   * are not results.
   */
  paper: boolean("paper").notNull().default(false),
  /**
   * When a venue sync recognised this hand-logged trade as one of its own
   * (see shared/claim.ts). Null for a trade the sync created, or never saw.
   * A claimed trade's entry and size are the person's, and stay theirs on
   * every later sync.
   */
  claimedAt: text("claimed_at"),
  /**
   * When the price feed last wrote this trade's MAE, MFE or aftermath, by
   * the method that reads the hold's edges at one minute. Null for numbers
   * typed by hand, or written by the older method that kept the exit bar
   * whole — which the trade page offers to re-measure.
   */
  pathMeasuredAt: text("path_measured_at"),
  /**
   * "default" when initialTarget was filled in as 1R because none was given
   * (shared/default-target.ts); null when it was set by a person or a venue.
   * A default moves with the stop and the entry, and the plan's verdict is
   * never settled against it.
   */
  targetSource: text("target_source"),
  /**
   * When an open trade was marked "majority out": most of it is off and the
   * rest is running, so it drops below the ones still to manage. Still open,
   * still counted. See shared/managed.ts.
   */
  managedAt: text("managed_at"),
  /**
   * What the last AI read of the review note set, and a fingerprint of the
   * text it read (JSON NoteReadRecord, shared/note-read.ts). Lets a changed
   * note be read again and replace only what the read itself had written.
   */
  noteRead: text("note_read"),
  /**
   * Green flags — JSON string[] of what went RIGHT ("Perfect Entry", "Let It
   * Run"). The positive counterpart to mistake tags, and sliced the same way
   * on Analysis so "perfect entry" earns an expectancy figure rather than a
   * pat on the back. NULL for every trade that hasn't been marked.
   */
  highlights: text("highlights"),
  /**
   * Execution grades — how the three decisions inside the trade actually went.
   * 'early' | 'perfect' | 'late' for the entry and the exit, 'tight' | 'good' |
   * 'wide' for the stop. Self-reported and entirely optional; NULL means "not
   * graded" and is excluded from every share and average, never counted as
   * average. See shared/grades.ts for what each grade claims and what it costs.
   */
  entryGrade: text("entry_grade"),
  stopGrade: text("stop_grade"),
  exitGrade: text("exit_grade"),
});

/* ------------------------------- playbook ------------------------------ */

export const directionEnum = z.enum(["long", "short"]);
/** 'base' = contracts/coins, 'quote' = USD(T) notional. */
export const sizeUnitEnum = z.enum(["base", "quote"]);
/**
 * 'pending' is a resting limit order that has not filled — logged so you can
 * see how many positions could open, with rationale added later. It carries no
 * risk yet, so it is excluded from every P&L, demon and guardrail calculation
 * (all of which key off 'closed').
 */
export const statusEnum = z.enum(["pending", "open", "closed", "cancelled"]);

/**
 * Why a trade never became a position.
 *
 * 'never_placed' is the missed trade: the setup was seen and the order was
 * never sent. It is kept in the same table as everything else on purpose — a
 * trade you talked yourself out of is a decision with a price, and the only way
 * to put a number on it is to store the plan next to the trades you did take.
 */
export const cancelReasonEnum = z.enum([
  "not_filled",
  "pulled",
  "changed_mind",
  "never_placed",
]);
/** What each axis of shared/grades.ts accepts, mirrored for request validation. */
export const entryGradeEnum = z.enum(["early", "perfect", "late"]);
export const stopGradeEnum = z.enum(["tight", "good", "wide"]);
export const exitGradeEnum = z.enum(["early", "perfect", "late"]);

const tradeFields = createInsertSchema(trades)
  // `replay` is the server's own working: never taken from a request.
  .omit({ id: true, userId: true, replay: true })
  .extend({
    symbol: z.string().min(1),
    styleId: z.number().int().nullable().optional(),
    direction: directionEnum,
    status: statusEnum.optional(),
    sizeUnit: sizeUnitEnum.optional(),
    initialStop: z.number().nullable().optional(),
    initialTarget: z.number().nullable().optional(),
    exitReason: exitReasonEnum.nullable().optional(),
    entryGrade: entryGradeEnum.nullable().optional(),
    stopGrade: stopGradeEnum.nullable().optional(),
    exitGrade: exitGradeEnum.nullable().optional(),
    cancelReason: cancelReasonEnum.nullable().optional(),
    entryType: z.enum(ENTRY_TYPES).nullable().optional(),
    wouldHaveHitTarget: z.boolean().nullable().optional(),
    noManagementOutcome: noManagementOutcomeEnum.nullable().optional(),
  });

/**
 * A pending trade may have no stop and no target — it is only a resting order.
 * Once it is open or closed both are mandatory: 1R is defined as entry-to-stop,
 * so a live position without a stop would silently poison every R-based metric.
 */
/**
 * The two ways a trade's state and its exit price can contradict each other.
 *
 * The editor already refuses both (see resolveLifecycle in trade-outcome.tsx),
 * but the server did not, and a rule that lives only in one client is a rule
 * every other writer — the CSV importer, the batch fill importer, a curl —
 * gets to break. Both contradictions are silent once stored:
 *
 *   closed with no exit   — the row says "closed" in the journal and drops
 *                           out of every statistic, because closedTrades()
 *                           needs an exit price to compute anything
 *   open with an exit     — the row shows a P&L and is counted nowhere
 *
 * Neither is a trade that happened. Cancelled is grouped with pending: an
 * order that never became a position has no price it left at.
 */
export const lifecycleConflict = (v: {
  status?: string | null;
  exitPrice?: number | null;
  /** A scalp closes on a result, so it has no exit price to be missing. */
  scalp?: boolean | null;
}): { field: "exitPrice"; message: string }[] => {
  const status = v.status ?? "open";
  const priced = v.exitPrice != null;
  if (v.scalp) return [];
  if (status === "closed" && !priced) {
    return [{ field: "exitPrice", message: "A closed trade needs an exit price" }];
  }
  if (status !== "closed" && priced) {
    return [
      {
        field: "exitPrice",
        message: `${status === "open" ? "An open" : status === "cancelled" ? "A cancelled" : "A pending"} trade cannot carry an exit price — clear it, or mark the trade closed`,
      },
    ];
  }
  return [];
};

function requireRiskOnceLive(
  v: {
    status?: string | null;
    initialStop?: number | null;
    initialTarget?: number | null;
    exitPrice?: number | null;
  },
  ctx: z.RefinementCtx,
) {
  for (const field of missingRisk(v)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `${field} is required once a trade is open or closed`,
    });
  }
  for (const { field, message } of lifecycleConflict(v)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message });
  }
}

/**
 * A scalp that has been given real prices is a scalp no longer.
 *
 * The trade page offers it in as many words — fill in an entry and a stop
 * and it becomes an ordinary trade — and until this existed the offer did
 * nothing: the prices were stored and then ignored, because every figure
 * still came from the typed result. One row claiming both a typed P&L and a
 * set of prices has two answers to every question, so the promotion clears
 * the result columns and hands the trade to the price arithmetic that the
 * rest of the journal runs on.
 *
 * It takes the full set, because a trade with prices but no stop would be
 * refused by the rule above the moment it stopped being a scalp.
 */
export function promoteScalp<
  T extends {
    scalp?: boolean | null;
    entryPrice?: number | null;
    exitPrice?: number | null;
    initialStop?: number | null;
    initialTarget?: number | null;
  },
>(
  merged: T,
  /**
   * The patch as it arrived, when there is one.
   *
   * A patch that says `scalp: true` in so many words is somebody deciding
   * this row is a scalp, and promotion must not immediately undo it. Without
   * this, marking a priced trade as a scalp was a button that appeared to do
   * nothing: the write landed, the rule fired on the same request, and the
   * flag came straight back off.
   */
  patch?: { scalp?: boolean | null } | null,
): { scalp: false; netPnl: null; riskAmount: null; netMfe: null; netMae: null } | null {
  if (patch?.scalp === true) return null;
  if (!merged.scalp) return null;
  const priced =
    merged.entryPrice != null &&
    merged.entryPrice > 0 &&
    merged.exitPrice != null &&
    merged.initialStop != null &&
    merged.initialTarget != null;
  if (!priced) return null;
  return { scalp: false, netPnl: null, riskAmount: null, netMfe: null, netMae: null };
}

export const insertTradeSchema = tradeFields.superRefine(requireRiskOnceLive);

/**
 * Partial updates can't be refined the same way — a PATCH that only sets tags
 * carries no status, and the rule needs the merged row. Routes enforce it after
 * merging instead; see assertRiskOnceLive in server/routes.ts.
 */
export const updateTradeSchema = tradeFields.partial();

export type InsertTrade = z.infer<typeof insertTradeSchema>;
export type UpdateTrade = z.infer<typeof updateTradeSchema>;
export type Trade = typeof trades.$inferSelect;

/* ============================== invites ============================= */

/**
 * Who is allowed to sign in, beyond the owner.
 *
 * NOT scoped to an account, for the same reason the users table isn't:
 * sign-in has to decide whether to let someone in before it knows who they
 * are. Only the owner can read or write it.
 *
 * An email rather than a token, because the gate is Google's identity, not a
 * secret we hand out: the invite says "if this Google account shows up, let it
 * in", and a link that anyone could forward would undo that. Stored
 * lowercased so the UNIQUE index does the case-insensitivity for us — one
 * person cannot be invited twice under two spellings.
 */
export const invites = pgTable("invites", {
  id: serial("id").primaryKey(),
  /** Lowercased on the way in; the column is the identity. */
  email: text("email").notNull().unique(),
  /** Who added them. Null for rows created from the ALLOWED_EMAILS env var. */
  invitedBy: integer("invited_by"),
  createdAt: text("created_at").notNull(),
});

export type Invite = typeof invites.$inferSelect;

/* ========================= the binance catalogue ==================== */

/**
 * Every spot pair Binance lists, cached.
 *
 * Kept as a table rather than fetched per request because it answers two
 * different questions and both want it instantly: what does "HYPE" mean when
 * someone types it, and which trades can be resolved against real candles at
 * all. It changes when a coin lists or delists — daily is far more often than
 * necessary — and a stale catalogue degrades gracefully, since an unmatched
 * symbol simply means the journal declines to answer rather than guessing.
 */
export const binanceSymbols = pgTable("binance_symbols", {
  /** The pair as Binance names it: "BTCUSDT". Identity with `market`. */
  symbol: text("symbol").notNull(),
  /**
   * Which book: "futures" (USD-M perps) or "spot". Part of the key, because
   * BTCUSDT names one of each and they are different prices — basis, funding,
   * and a liquidation wick that only ever prints on the perp.
   */
  market: text("market").notNull(),
  baseAsset: text("base_asset").notNull(),
  quoteAsset: text("quote_asset").notNull(),
  /** "TRADING" or otherwise. Delisted pairs stay, for trades that used them. */
  status: text("status").notNull(),
  fetchedAt: text("fetched_at").notNull(),
});

export type BinanceSymbolRow = typeof binanceSymbols.$inferSelect;

/**
 * Hyperliquid's perp universe, cached from the venue.
 *
 * One row per coin — Hyperliquid has no spot pair to tell apart from the
 * perp, so the coin IS the instrument. Delisted coins stay, flagged, because
 * an old trade on one still has to be recognised as a Hyperliquid perp.
 */
export const hyperliquidSymbols = pgTable(
  "hyperliquid_symbols",
  {
    /** As the venue writes it: "BTC", "kPEPE". */
    name: text("name").notNull(),
    /**
     * The perp DEX listing it. Empty string is the venue's own universe —
     * the coin perps — and a name is a builder-deployed book, which is where
     * the equity and commodity perps live.
     *
     * Empty rather than null because it is half the primary key, and two
     * books really can list the same ticker: "NVDA" is not an asset until you
     * say whose NVDA.
     */
    dex: text("dex").notNull().default(""),
    maxLeverage: integer("max_leverage"),
    delisted: boolean("delisted").notNull().default(false),
    fetchedAt: text("fetched_at").notNull(),
    /** Where the venue listed it: a table has no order of its own, and the picker shows the venue's. */
    pos: integer("pos").notNull().default(0),
  },
  (t) => ({ pk: primaryKey({ columns: [t.name, t.dex] }) }),
);
export type HyperliquidSymbolRow = typeof hyperliquidSymbols.$inferSelect;

/* ========================== account settings ======================== */

/**
 * Fee schedule for an account name, keyed by the same free-text name trades
 * carry. Maker = limit orders, taker = market orders, defined per side:
 * percent mode reads the rates as % of notional, perContract mode as dollars
 * per contract. Only accounts whose fees you care about need a row here —
 * everything else simply has no schedule and no suggestions.
 */
export const accountSettings = pgTable("account_settings", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  feeMode: text("fee_mode").notNull().default("percent"), // 'percent' | 'perContract'
  makerFee: doublePrecision("maker_fee").notNull().default(0), // limit orders, per side
  takerFee: doublePrecision("taker_fee").notNull().default(0), // market orders, per side
  /**
   * What this account IS, which decides whether its trades count by default.
   *
   * An evaluation is somebody else's money under somebody else's rules, with
   * a drawdown limit and a profit target that change how a trade gets managed.
   * Averaged into the live record it is not a bigger sample, it is a different
   * game contaminating the one you are trying to measure — so its trades stay
   * out of every default view until the account is opened on purpose, or
   * passes and is marked funded.
   *
   * "live" by default, so every account that already exists is unaffected.
   */
  kind: text("kind").notNull().default("live"), // 'live' | 'evaluation'
  /** Hyperliquid wallet address, when this account IS one. Fills sync from it. */
  wallet: text("wallet"),
  /**
   * The private key of a Hyperliquid API (agent) wallet the account's wallet approved, sealed like the Binance
   * secret (server/secrets.ts). It can place and cancel orders for that wallet and cannot withdraw. Never sent
   * to the browser: the client is told only that there is one and the address it signs as.
   */
  hlAgentKey: text("hl_agent_key"),
  /**
   * A Binance API key, when this account is one. Read-only by rule — the
   * server refuses to store a key that can withdraw or trade — and the secret
   * is sealed before it is written (server/secrets.ts). The GET route never
   * returns the secret; the client sees the key's last four characters.
   */
  binanceKey: text("binance_key"),
  binanceSecret: text("binance_secret"),
  /**
   * Which Binance the key belongs to. The testnet is a separate venue with
   * its own keys and play money; a key for one is nonsense on the other.
   */
  binanceEnv: text("binance_env").notNull().default("live"), // 'live' | 'testnet'
  /**
   * Whether the key may place orders. Off, the key is held to the read-only
   * rules; on, to the trading rules (shared/terminal.ts), which are stricter
   * about everything except trading.
   */
  binanceTrade: boolean("binance_trade").notNull().default(false),
  /**
   * Whether the venue said the key is locked to trusted IPs, at the time it
   * was saved. A trading key that works from anywhere is allowed only by an
   * explicit server setting, and the terminal says so in red.
   */
  binanceIpLocked: boolean("binance_ip_locked"),
  /**
   * Whether the journal watches this account's venue on its own: a position
   * that appears becomes a trade, and every stop or target moved, every
   * take and add, is written as it happens (server/tracker.ts). Read-only —
   * a wallet address or any Binance key is enough.
   */
  track: boolean("track").notNull().default(false),
  /**
   * The relay's token, when this account's Binance calls go through a relay
   * the trader runs on a machine of their own (server/relay.ts). The key
   * then lives on that machine, never here: the server asks the relay, the
   * relay asks Binance from an address nobody else is spending.
   */
  relayToken: text("relay_token"),
  /**
   * How far the tracker has read this account's fills (ISO). The next pass
   * picks up from here, so a round trip that opened and closed while nothing
   * was watching — a relay asleep, the server down — is still written when
   * the watch comes back. Null until the first pass: tracking starts from
   * the moment it is turned on, never from history.
   */
  trackedThrough: text("tracked_through"),
});

/**
 * What the terminal did, one row per call to the venue that could move money:
 * who, when, which account, what was asked, what came back. Appended, never
 * edited — the record of a mistake is the only way to work out what it was.
 */
export const terminalLog = pgTable("terminal_log", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  at: text("at").notNull(),
  account: text("account").notNull(),
  action: text("action").notNull(),
  tradeId: integer("trade_id"),
  request: text("request"),
  response: text("response"),
  ok: boolean("ok").notNull(),
});
export type TerminalLogRow = typeof terminalLog.$inferSelect;

/**
 * What an account was worth, when.
 *
 * A balance is logged, not computed: deposits, withdrawals and the venue's
 * own accounting all move it in ways the journal cannot see. Each row is a
 * snapshot, and the equity behind any trade is the latest snapshot taken
 * before it — which is why a row's date matters as much as its number.
 */
/**
 * A price the reader asked to be told about, with their own words. Told once (Telegram), then kept as fired.
 * `coin` is the venue's name of a Hyperliquid market; `side` is which way the price has to come from.
 */
export const priceAlerts = pgTable("price_alerts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  coin: text("coin").notNull(),
  price: doublePrecision("price").notNull(),
  side: text("side").notNull(), // 'above' | 'below'
  text: text("text").notNull().default(""),
  createdAt: text("created_at").notNull(),
  firedAt: text("fired_at"),
  /** The trade it belongs to: dropped when that trade ends. */
  tradeId: integer("trade_id"),
  /** Fires on a candle of this timeframe closing past the price, not on a touch. */
  closeTf: text("close_tf"),
  /** 'ai' when the chat set it. */
  madeBy: text("made_by").notNull().default(""),
});

/**
 * What the server watches for the owner while the browser is closed: a waiting order to pull on a condition, a
 * Fib that follows the high, an alert on a Fib's levels, an order whose entry follows a level. See
 * shared/terminal-rules.ts for what each kind holds in `params` (set when armed) and `state` (what the watcher
 * moves). `tradeId` ties a rule to the waiting trade it acts on.
 */
export const terminalRules = pgTable("terminal_rules", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  kind: text("kind").notNull(), // 'cancel_if' | 'fib' | 'fib_alert' | 'pegged_order'
  coin: text("coin").notNull(),
  tradeId: integer("trade_id"),
  params: text("params").notNull(),
  state: text("state").notNull().default("{}"),
  status: text("status").notNull().default("live"), // 'live' | 'done' | 'stopped'
  note: text("note"),
  createdAt: text("created_at").notNull(),
  armedAt: text("armed_at").notNull(),
  firedAt: text("fired_at"),
  endedAt: text("ended_at"),
});
export type TerminalRuleRow = typeof terminalRules.$inferSelect;

/**
 * A setup he wants but has not placed (shared/setup-watch.ts): a long or short at a ratio of the current leg, or at
 * a price, with its stop and target. The server keeps the level on the leg, tells him when price comes near, and
 * at the touch records what it would have paid. `params` is set when it is made, `state` is what the watch moves.
 */
export const setupWatches = pgTable("setup_watches", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  coin: text("coin").notNull(),
  params: text("params").notNull(),
  state: text("state").notNull().default("{}"),
  status: text("status").notNull().default("live"), // 'live' | 'done' | 'expired' | 'stopped'
  note: text("note").notNull().default(""),
  createdAt: text("created_at").notNull(),
  endedAt: text("ended_at"),
});
export type SetupWatchRow = typeof setupWatches.$inferSelect;

export const accountBalances = pgTable("account_balances", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  account: text("account").notNull(),
  /** ISO instant the balance was true at. */
  at: text("at").notNull(),
  balance: doublePrecision("balance").notNull(),
  note: text("note"),
});

/**
 * A fresh start. See shared/chapters.ts: a date from which the journal
 * starts over, with everything before it kept and set aside.
 */
export const chapters = pgTable("chapters", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  /** ISO instant the chapter began; every trade entered from here on is its. */
  startedAt: text("started_at").notNull(),
  name: text("name"),
  /** What was left behind, and what is meant to change. */
  note: text("note"),
  createdAt: text("created_at").notNull(),
});

export const insertChapterSchema = z.object({
  startedAt: z.string().min(1).optional(),
  name: z.string().trim().max(60).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
export const updateChapterSchema = insertChapterSchema;
export type Chapter = typeof chapters.$inferSelect;
export type InsertChapter = z.infer<typeof insertChapterSchema>;

export const insertAccountBalanceSchema = z.object({
  account: z.string().min(1).max(80),
  at: z.string().min(1).optional(),
  balance: z.number().finite(),
  note: z.string().max(200).nullable().optional(),
});
export type AccountBalance = typeof accountBalances.$inferSelect;
export type InsertAccountBalance = z.infer<typeof insertAccountBalanceSchema>;

export const feeModeEnum = z.enum(["percent", "perContract"]);
export const accountKindEnum = z.enum(["live", "evaluation"]);
export const upsertAccountSettingsSchema = z.object({
  name: z.string().min(1).max(80),
  feeMode: feeModeEnum,
  makerFee: z.number().min(0),
  takerFee: z.number().min(0),
  kind: accountKindEnum.optional(),
  /** True mints a relay token for the account (keeping one it has); false removes it. Omitted leaves it alone. */
  relay: z.boolean().optional(),
  /** Omitted leaves it alone; null clears it. */
  wallet: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "A Hyperliquid address is 0x followed by 40 hex characters")
    .nullable()
    .optional(),
  /**
   * Both or neither: a key is useless without its secret and the secret is
   * meaningless without its key. Omitted leaves the stored pair alone; null
   * on the key clears both.
   */
  binanceKey: z.string().min(16).max(128).nullable().optional(),
  binanceSecret: z.string().min(16).max(128).optional(),
  /** Sent with a key; ignored without one. */
  binanceEnv: z.enum(["live", "testnet"]).optional(),
  binanceTrade: z.boolean().optional(),
  /** Set by the server from the venue's answer, never by the client. */
  binanceIpLocked: z.boolean().nullable().optional(),
  /** Watch the venue for this account and journal what it does. */
  track: z.boolean().optional(),
});

/** Move every trade from one account onto another — an eval that got funded. */
export const mergeAccountsSchema = z.object({
  from: z.string().min(1).max(80),
  into: z.string().min(1).max(80),
});

export type AccountSettings = typeof accountSettings.$inferSelect;
export type UpsertAccountSettings = z.infer<typeof upsertAccountSettingsSchema>;

/* ============================ mistakeTags =========================== */

export const mistakeTags = pgTable("mistake_tags", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  color: text("color").notNull().default("red"),
});

export const insertMistakeTagSchema = createInsertSchema(mistakeTags)
  .omit({ id: true, userId: true })
  .extend({ name: z.string().min(1) });

export type InsertMistakeTag = z.infer<typeof insertMistakeTagSchema>;
export type MistakeTag = typeof mistakeTags.$inferSelect;

/* =========================== tradeMistakes ========================== */

export const tradeMistakes = pgTable("trade_mistakes", {
  id: serial("id").primaryKey(),
  tradeId: integer("trade_id").notNull(),
  mistakeTagId: integer("mistake_tag_id").notNull(),
});

export const insertTradeMistakeSchema = createInsertSchema(tradeMistakes).omit({
  id: true,
});

export type InsertTradeMistake = z.infer<typeof insertTradeMistakeSchema>;
export type TradeMistake = typeof tradeMistakes.$inferSelect;

/* ======================== weekly combat plans ======================= */

export const weeklyReviews = pgTable("weekly_reviews", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  weekStart: text("week_start").notNull(), // yyyy-MM-dd (Monday)
  plans: text("plans"), // JSON: [{ tagId, tagName, plan }] — the manual "fix one" plan
  /** JSON WeeklyInsights — AI reading of the week's notes against its numbers. */
  insights: text("insights"),
  submittedAt: text("submitted_at").notNull(),
});

export const insertWeeklyReviewSchema = createInsertSchema(weeklyReviews)
  .omit({ id: true, userId: true })
  .extend({
    plans: z.string().nullable().optional(),
    insights: z.string().nullable().optional(),
  });

export type InsertWeeklyReview = z.infer<typeof insertWeeklyReviewSchema>;
export type WeeklyReview = typeof weeklyReviews.$inferSelect;

/* =========================== daily notes ============================ */

/**
 * One free-form file per trading day.
 *
 * This is deliberately a single text blob, not structured fields: the point is
 * to be able to dump whatever happened — state of mind, what the market did,
 * why a trade was skipped — at any moment of the day without a form in the way.
 * Structure comes later, from reading it next to the day's computed numbers;
 * the daily report derives everything quantitative from the trades themselves.
 */
export const dailyNotes = pgTable("daily_notes", {
  id: serial("id").primaryKey(),
  /** Owning account. Injected by the storage layer, never by a request. */
  userId: integer("user_id").notNull(),
  day: text("day").notNull().unique(), // yyyy-MM-dd, local trading day
  body: text("body").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
  /** The plan read into positions to get into, out of, to watch, and general points (JSON of PlanRead). */
  parsed: text("parsed"),
});

export const upsertDailyNoteSchema = z.object({
  body: z.string(),
});

export type DailyNote = typeof dailyNotes.$inferSelect;

/* ============================ trade images ============================ */

/**
 * Screenshots attached to a trade — the visual record, kept for review.
 *
 * A separate table, and that separation IS the feature: a base64 chart is
 * ~300x the trade row it belongs to, and stored inline it would ride along in
 * every /api/trades response forever. Here images are fetched only when a
 * trade's detail is opened; the list endpoint carries a count and nothing
 * else. This is why screenshots used to be parsed-then-discarded — the cost
 * problem lived in the placement, not the keeping.
 */
export const tradeImages = pgTable("trade_images", {
  id: serial("id").primaryKey(),
  tradeId: integer("trade_id").notNull(),
  /** What the shot shows: the plan, the aftermath, or anything else. */
  kind: text("kind").notNull().default("other"), // 'setup' | 'outcome' | 'other'
  /** Downscaled data-URL. The client shrinks before upload; the server caps size. */
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
});

export const imageKindEnum = z.enum(["setup", "outcome", "other"]);

export const addTradeImageSchema = z.object({
  kind: imageKindEnum.optional(),
  // ~2 MB of base64 ≈ a 1.5 MB image — far above what the client's downscale
  // produces, low enough that nobody stores a screen recording in a row.
  data: z.string().min(1).max(2_000_000),
});

export type TradeImage = typeof tradeImages.$inferSelect;

/* ============================= trade fills ============================= */

/**
 * Scaling events on a running trade: profit taken off, or size added on.
 *
 * A fill is not a trade — it is a movement inside one position's life, and
 * modelling it that way (rather than as sibling trades) is what keeps the
 * journal honest: one idea, one row, one R, however many pieces it was
 * executed in. Adds move the weighted average entry; partials realise P&L
 * against that average; the final close settles whatever is left.
 *
 * `size` is denominated in the TRADE's sizeUnit — contracts for a futures
 * book, USD notional for crypto — so the number typed here is the number the
 * venue showed.
 */
export const tradeFills = pgTable("trade_fills", {
  id: serial("id").primaryKey(),
  tradeId: integer("trade_id").notNull(),
  kind: text("kind").notNull(), // 'add' | 'partial'
  price: doublePrecision("price").notNull(),
  size: doublePrecision("size").notNull(),
  time: text("time").notNull(), // ISO
  note: text("note"),
});

export const fillKindEnum = z.enum(["add", "partial"]);

export const addFillSchema = z.object({
  kind: fillKindEnum,
  price: z.number().positive(),
  size: z.number().positive(),
  time: z.string().optional(),
  note: z.string().max(300).nullable().optional(),
});

export type TradeFill = typeof tradeFills.$inferSelect;

/* ===================== API payloads (screenshots) =================== */

export const parseScreenshotSchema = z.object({
  /*
   * Capped like every other blob here. The body limit is 25 MB and this goes
   * straight to a vision model: an image that size is a slow, expensive
   * failure rather than a parse, and the client downscales to a fraction of
   * this before it ever gets here. 6 MB of base64 is roughly a 4.5 MB image —
   * far above anything the app produces, far below anything that hurts.
   */
  image: z.string().min(1).max(6_000_000),
  kind: z.enum(["setup", "outcome", "orders", "close", "fills", "history", "positions"]),
  context: z
    .object({
      symbol: z.string().optional(),
      direction: directionEnum.optional(),
      entryPrice: z.number().optional(),
      initialStop: z.number().optional(),
      initialTarget: z.number().optional(),
      /*
       * Which screen this came off, where the trader has said. The orders
       * prompt describes three quite different table shapes and has to work
       * out which it is looking at; being told removes the guess, and the
       * guess is where it goes wrong — a Binance row and a broker DOM row
       * carry the same fields under different names.
       */
      venue: z.enum(["binance", "tradingview"]).optional(),
    })
    .optional(),
});

export const analyzeRationaleSchema = z.object({
  text: z.string().min(1),
});

export type AnalyzeRationaleRequest = z.infer<typeof analyzeRationaleSchema>;

/** "What happened", in the trader's words, with the numbers it is about. */
export const readCloseSchema = z.object({
  text: z.string().min(1).max(2000),
  context: z.object({
    direction: directionEnum,
    entryPrice: z.number().nullable().optional(),
    initialStop: z.number().nullable().optional(),
    initialTarget: z.number().nullable().optional(),
    exitPrice: z.number().nullable().optional(),
    /** The journal's own green flags beyond the taxonomy, so they can be read too. */
    highlights: z.array(z.string()).optional(),
  }),
});

export type ReadCloseRequest = z.infer<typeof readCloseSchema>;

export interface AnalyzeRationaleResult {
  tags: string[];
}

export type ParseScreenshotRequest = z.infer<typeof parseScreenshotSchema>;

/** A day talked through: the words, and which of the day's trades they may be about. */
export const debriefRequestSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  text: z.string().trim().min(10).max(8000),
  tradeIds: z.array(z.number().int()).max(100),
});

/**
 * One row from an orders-table screenshot. Same shape the text importer emits,
 * so a screenshot and a paste feed the identical preview and commit path.
 */
export interface OrderRowParseResult {
  symbol: string | null;
  direction: "long" | "short" | null;
  size: number | null;
  sizeUnit: "base" | "quote" | null;
  entryPrice: number | null;
  initialStop: number | null;
  initialTarget: number | null;
  entryTime: string | null;
}

/** One row of a broker's filled-order log, as read off the screenshot. */
export interface FillRowParseResult {
  symbol: string | null;
  side: "buy" | "sell" | null;
  kind: string | null;
  qty: number | null;
  price: number | null;
  time: string | null;
  stopPrice: number | null;
  limitPrice: number | null;
  status: "filled" | "cancelled" | "working" | "other";
}

export interface SetupParseResult {
  /** True when the image was a multi-row orders table rather than one trade. */
  looksLikeOrdersTable?: boolean;
  /** Several open positions on a Positions tab: imported together. */
  looksLikePositionsTab?: boolean;
  symbol: string | null;
  direction: "long" | "short" | null;
  entryPrice: number | null;
  initialStop: number | null;
  initialTarget: number | null;
  /** Scale-out levels beyond the first target, nearest first — a venue's resting limit closes. */
  extraTargets?: number[] | null;
  entryTime: string | null;
  size: number | null;
  /** "quote" when the size was printed as a currency amount ("5,093.13 USDT"); "base" for coins or contracts. */
  sizeUnit?: "base" | "quote" | null;
  /** True when the screenshot shows an order that has not filled yet — the trade is pending, not open. */
  isResting?: boolean;
  /** True when the screenshot already shows the trade as completed/closed. */
  isClosed?: boolean | null;
  exitPrice?: number | null;
  exitTime?: string | null;
  exitReason?: z.infer<typeof exitReasonEnum> | null;
  /** The venue's own net realised P&L on a closed position, as printed; fees and funding already taken. */
  realizedPnl?: number | null;
}

export interface OutcomeParseResult {
  mae: number | null;
  mfe: number | null;
  postExitPeak?: number | null;
  postExitAdverse?: number | null;
  noManagementOutcome: "target_first" | "stop_first" | "undetermined" | null;
}

/* ==================== trade with tags (read model) ================== */

export interface TradeWithTags extends Trade {
  mistakeTagIds: number[];
  /** How many screenshots are attached — the images themselves never ride in
      the list; they're fetched per trade when the detail opens. */
  imageCount: number;
  /** Scaling events, oldest first. A handful of floats per row, so unlike
      images they ride with the list — the metrics need them everywhere. */
  fills: TradeFill[];
}
