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
  invites,
  binanceSymbols,
  hyperliquidSymbols,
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
  Invite,
  BinanceSymbolRow,
  UserPrefs,
} from "@shared/schema";
import { DEMON_TAXONOMY, DEMON_LEGACY_ALIASES } from "@shared/demons";
import { targetFields } from "@shared/default-target";
import { noteFields } from "@shared/notes";
import { collapseToInstrument } from "@shared/binance";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, desc, inArray, isNull, sql as sqlx, isNotNull, ne, gt, or, like } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { notify } from "./events";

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
import { gunzipSync, gzipSync } from "node:zlib";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/*
 * Under the tests with no database, a pure function imported from a server module must not need one: a placeholder
 * that is never connected to (postgres.js connects on the first query), and every test that does query skips
 * itself on the missing DATABASE_URL. Anywhere else, no database is a refusal to start.
 */
const DATABASE_URL = process.env.DATABASE_URL || (process.env.VITEST ? "postgres://no-database@127.0.0.1:1/none" : "");
if (!DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env and add your Postgres connection string.",
  );
}

/**
 * Drop query parameters that are libpq client options rather than server
 * settings. postgres.js forwards anything it doesn't recognise as a startup
 * parameter, and Postgres then refuses the connection outright:
 *
 *   unrecognized configuration parameter "channel_binding"
 *
 * Neon puts `channel_binding=require` in the connection string it gives you,
 * so pasting that string in unedited would crash the server on boot. psql and
 * node-postgres both tolerate it, which is why it only breaks here.
 *
 * Stripping is string-level on purpose — round-tripping through URL would
 * re-encode a password containing reserved characters.
 */
const LIBPQ_ONLY_PARAMS = ["channel_binding"];

export function stripLibpqOnlyParams(url: string): string {
  const q = url.indexOf("?");
  if (q === -1) return url;
  const kept = url
    .slice(q + 1)
    .split("&")
    .filter((p) => !LIBPQ_ONLY_PARAMS.some((k) => p.toLowerCase().startsWith(`${k}=`)));
  return kept.length ? `${url.slice(0, q)}?${kept.join("&")}` : url.slice(0, q);
}

/* Neon's pooled endpoint is PgBouncer in transaction mode, which can't hold
   prepared statements across checkouts — hence `prepare: false`. */
const sql = postgres(stripLibpqOnlyParams(DATABASE_URL), { prepare: false });

export const db = drizzle(sql);

/**
 * Bootstrap tables. Postgres supports IF NOT EXISTS on both tables and columns,
 * so this stays a single idempotent statement — no migration tooling needed for
 * a single-user database, and no separate ensureColumn() helper.
 */
/*
 * THE SCHEMA SCRIPT. Every statement in it is safe to run again, and it used
 * to run in full on every start: some hundreds of statements, a few of them
 * scans, before the server would answer anything.
 *
 * It now runs only when it has changed. Its version is a hash of its own
 * text, kept in the one row of schema_version: EDIT THE SCRIPT AND IT RUNS
 * ON THE NEXT START, with nothing else to remember. A database that has no
 * version, or another one, gets the whole script as before. To run it
 * regardless (a table dropped by hand, say), start once with SCHEMA_FORCE=1.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS trading_styles (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'slate',
  sort_order INTEGER NOT NULL DEFAULT 0,
  session_start TEXT,
  session_end TEXT
);
-- The hours each book is supposed to trade; NULL means "no window set".
ALTER TABLE trading_styles ADD COLUMN IF NOT EXISTS session_start TEXT;
ALTER TABLE trading_styles ADD COLUMN IF NOT EXISTS session_end TEXT;
ALTER TABLE trading_styles ADD COLUMN IF NOT EXISTS max_trades_per_day INTEGER;
ALTER TABLE trading_styles ADD COLUMN IF NOT EXISTS default_risk DOUBLE PRECISION;
CREATE TABLE IF NOT EXISTS trades (
  id SERIAL PRIMARY KEY,
  style_id INTEGER,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  size DOUBLE PRECISION NOT NULL,
  size_unit TEXT NOT NULL DEFAULT 'base',
  point_value DOUBLE PRECISION NOT NULL DEFAULT 1,
  entry_price DOUBLE PRECISION NOT NULL,
  -- Nullable: a pending trade is a resting order with no risk defined yet.
  initial_stop DOUBLE PRECISION,
  initial_target DOUBLE PRECISION,
  extra_targets TEXT,
  entry_time TEXT NOT NULL,
  exit_price DOUBLE PRECISION,
  exit_time TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  exit_reason TEXT,
  cancel_reason TEXT,
  would_have_hit_target BOOLEAN,
  mae DOUBLE PRECISION,
  mfe DOUBLE PRECISION,
  no_management_outcome TEXT,
  setup_screenshot TEXT,
  outcome_screenshot TEXT,
  notes TEXT,
  rationale TEXT,
  rationale_tags TEXT,
  playbook TEXT
);
-- Pending trades are resting limit orders with no stop or target yet, so these
-- two columns had to lose NOT NULL. Both DDL statements are no-ops once applied.
ALTER TABLE trades ALTER COLUMN initial_stop DROP NOT NULL;
ALTER TABLE trades ALTER COLUMN initial_target DROP NOT NULL;
-- Existing rows were all sized in contracts/coins, which is exactly 'base'.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS size_unit TEXT NOT NULL DEFAULT 'base';
-- 1 is the correct default for existing rows: it reproduces the previous
-- (unmultiplied) arithmetic exactly, so no historical figure silently shifts.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS point_value DOUBLE PRECISION NOT NULL DEFAULT 1;
-- A trade that never became a position: why, and (if it simply never filled)
-- whether the target would have been reached anyway.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS funding DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS funding_checked_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS claimed_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS path_measured_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS target_source TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS managed_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS note_read TEXT;
-- A verdict on the entry, off by default: nothing recorded before it existed
-- was tilt until somebody says so (or the migration below does).
ALTER TABLE trades ADD COLUMN IF NOT EXISTS tilt BOOLEAN NOT NULL DEFAULT FALSE;
-- The opposite verdict, off by default: nothing already logged was marked
-- well traded, and nobody wants a streak they did not earn.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS well_traded BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS traded_poorly BOOLEAN NOT NULL DEFAULT FALSE;
-- Recorded as a result rather than as prices: the scalp log's three words.
-- Off and null everywhere else, so every trade already logged is untouched.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS scalp BOOLEAN NOT NULL DEFAULT FALSE;
-- How a trade was entered: 'limit' or 'market' (shared/entry-type.ts).
ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_type TEXT;
-- The trade played again on the candles, as JSON (shared/replay.ts).
ALTER TABLE trades ADD COLUMN IF NOT EXISTS replay TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS net_pnl DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS risk_amount DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS net_mfe DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS net_mae DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS reviewed_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS review_note TEXT;
-- Retired: a boot-time promotion of scalps that had been given real prices.
--
-- It repaired rows written before promotion was implemented, when the trade
-- page offered it in as many words and nothing carried it out — the prices
-- were stored and then ignored while every figure still came from the typed
-- result. That repair has run on every boot since and there is nothing left
-- for it to find.
--
-- It cannot stay, because a trade can now be marked a scalp BY HAND after the
-- fact, and a priced row deliberately flagged as a scalp is indistinguishable
-- from the rows this was written to fix. Left in, it would quietly undo that
-- mark on every restart: a button that works until the server bounces is
-- worse than one that never worked. The rule still runs where it belongs —
-- in the PATCH route, where it can see whether the flag was the trader's
-- doing (shared/schema.ts, promoteScalp).
ALTER TABLE trades ADD COLUMN IF NOT EXISTS would_have_hit_target BOOLEAN;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS rationale TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS rationale_tags TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS playbook TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS style_id INTEGER;
-- Planned scale-out levels beyond TP1, as a JSON number[]. NULL = one target.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS extra_targets TEXT;
-- Which account the trade ran in ("Binance Futures", "Apex eval", …).
ALTER TABLE trades ADD COLUMN IF NOT EXISTS account TEXT;
-- Whose idea it was — a coach or group whose calls you copy. NULL = your own,
-- which is both the honest default for all history and the baseline every
-- source is measured against.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS source TEXT;
-- The favourable extreme AFTER exit, before the original stop level broke.
-- MAE/MFE are strictly in-trade; this is the counterfactual leg. NULL for all
-- history, which is honest: old MFE values are ambiguous about which side of
-- the exit they came from, and nothing can recover that after the fact.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS post_exit_peak DOUBLE PRECISION;
-- And its mirror: the ADVERSE extreme after exit. The only field that can say
-- an exit was right rather than costly, which is what makes "was my stop too
-- tight" answerable instead of always reading as "widen it".
ALTER TABLE trades ADD COLUMN IF NOT EXISTS post_exit_adverse DOUBLE PRECISION;
-- Who answered noManagementOutcome, and when the feed last looked. Provenance
-- becomes load-bearing the moment a price feed can write into that field: a
-- bad symbol match must never be indistinguishable from the trader's own
-- judgement, and a manual answer is never overwritten by an automatic one.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS outcome_source TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS outcome_checked_at TEXT;
-- Which book to read a trade's prices from, when the ticker could not say.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS price_pair TEXT;
-- Every time the stop was moved, as a JSON StopMove[]. The initial stop never
-- changes — it is the R denominator — so this is where management is kept.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS stop_moves TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS outcome_hit_at TEXT;
-- Commission paid on the trade, both sides, in dollars. Deducted in metrics.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS fees DOUBLE PRECISION;
-- Green flags: JSON string[] of what went right on the trade.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS highlights TEXT;
-- The contract as written, beside the instrument it belongs to. NULL for
-- everything logged before the split, which is correct: those rows recorded
-- whatever the user typed into the instrument field, and there is nothing
-- left to recover it from.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS contract TEXT;
-- Execution grades: how the entry, the stop and the exit actually went.
-- NULL = not graded, which is not the same as average and is never counted so.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_grade TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS stop_grade TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS exit_grade TEXT;
-- 'manual_early'/'manual_late' packed a fact (closed by hand) and a judgement
-- (it was mistimed) into one column, so neither could be counted on its own.
-- Split them: the judgement becomes an exit grade, the fact becomes the reason.
-- Lossless, and a no-op on every run after the first.
UPDATE trades SET exit_grade = CASE exit_reason
    WHEN 'manual_early' THEN 'early' ELSE 'late' END
  WHERE exit_reason IN ('manual_early', 'manual_late') AND exit_grade IS NULL;
UPDATE trades SET exit_reason = 'discretion'
  WHERE exit_reason IN ('manual_early', 'manual_late');
-- Fee schedule per account name: maker/taker per side, % of notional or $
-- per contract. Free-standing — an account needs no row to exist on trades.
CREATE TABLE IF NOT EXISTS account_settings (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  fee_mode TEXT NOT NULL DEFAULT 'percent',
  maker_fee DOUBLE PRECISION NOT NULL DEFAULT 0,
  taker_fee DOUBLE PRECISION NOT NULL DEFAULT 0
);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS wallet TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS binance_key TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS binance_secret TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS binance_env TEXT NOT NULL DEFAULT 'live';
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS binance_trade BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS binance_ip_locked BOOLEAN;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS track BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS relay_token TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS tracked_through TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS hl_agent_key TEXT;
CREATE TABLE IF NOT EXISTS price_alerts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  coin TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL,
  side TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  fired_at TEXT
);
-- An alert can belong to a trade (gone when the trade ends), wait for a candle to close past its price rather than a
-- touch, and say who made it ('ai' when the chat set it).
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS trade_id INTEGER;
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS close_tf TEXT;
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS made_by TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS terminal_rules (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  coin TEXT NOT NULL,
  trade_id INTEGER,
  params TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'live',
  note TEXT,
  created_at TEXT NOT NULL,
  armed_at TEXT NOT NULL,
  fired_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS terminal_rules_live ON terminal_rules (status) WHERE status = 'live';
ALTER TABLE trades ADD COLUMN IF NOT EXISTS paused_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS terminal TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS paper BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS gate TEXT;
-- Bars already read, kept across restarts (server/candles.ts). Keyed by
-- venue, pair, timeframe and window; a window that ended in the past is
-- the same bars forever, and 'until' says how long the row may be served.
CREATE TABLE IF NOT EXISTS candle_cache (
  key TEXT PRIMARY KEY,
  until BIGINT NOT NULL,
  body TEXT NOT NULL,
  written_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS terminal_log (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  account TEXT NOT NULL,
  action TEXT NOT NULL,
  trade_id INTEGER,
  request TEXT,
  response TEXT,
  ok BOOLEAN NOT NULL
);
-- The relative-strength screener (server/screener.ts): each run's computed
-- table, the perp snapshot it was built on (the only OI history there is),
-- the latest series per coin for the charts, and the one settings row.
CREATE TABLE IF NOT EXISTS screener_runs (
  id SERIAL PRIMARY KEY,
  at TEXT NOT NULL,
  took_ms INTEGER NOT NULL,
  body TEXT NOT NULL,
  errors INTEGER NOT NULL DEFAULT 0,
  universe INTEGER NOT NULL DEFAULT 0,
  settings TEXT
);
CREATE TABLE IF NOT EXISTS screener_snapshots (
  at TEXT NOT NULL,
  coin TEXT NOT NULL,
  funding DOUBLE PRECISION,
  open_interest DOUBLE PRECISION,
  volume DOUBLE PRECISION,
  mark DOUBLE PRECISION,
  PRIMARY KEY (at, coin)
);
CREATE TABLE IF NOT EXISTS screener_series (
  coin TEXT NOT NULL,
  interval TEXT NOT NULL,
  body TEXT NOT NULL,
  written_at TEXT NOT NULL,
  PRIMARY KEY (coin, interval)
);
-- The owner's portfolio (server/portfolio.ts): the addresses followed, the
-- costs entered for wallet tokens, and the value over time.
CREATE TABLE IF NOT EXISTS portfolio_addresses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  address TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS portfolio_addresses_one ON portfolio_addresses (user_id, kind, lower(address));
CREATE TABLE IF NOT EXISTS portfolio_costs (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  cost DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS portfolio_pnl (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  pnl DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS portfolio_hidden (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  user_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  pnl DOUBLE PRECISION NOT NULL,
  body TEXT,
  PRIMARY KEY (user_id, at)
);
-- The macro and earnings calendar (server/calendar.ts), downloaded once a day.
CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  tag TEXT NOT NULL,
  at TEXT NOT NULL,
  impact TEXT NOT NULL,
  session TEXT,
  forecast TEXT,
  previous TEXT,
  fetched_at TEXT NOT NULL
);
-- The AI's read of a screener run (server/screener-ai.ts), twice a day.
CREATE TABLE IF NOT EXISTS screener_ai (
  id SERIAL PRIMARY KEY,
  at TEXT NOT NULL,
  run_id INTEGER,
  model TEXT,
  body TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS screener_settings (
  id INTEGER PRIMARY KEY,
  body TEXT NOT NULL
);
ALTER TABLE screener_snapshots ADD COLUMN IF NOT EXISTS oracle DOUBLE PRECISION;
-- The owner's chat (server/chat.ts): conversations, and each message as the model's API takes it back.
CREATE TABLE IF NOT EXISTS chat_threads (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  model TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  thread_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  meta TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_thread ON chat_messages (thread_id, id);
-- What the owner wants the chat to know about them: their style, their rules. Sent with every question.
CREATE TABLE IF NOT EXISTS chat_notes (
  user_id INTEGER PRIMARY KEY,
  body TEXT NOT NULL
);
-- Sigil Core: a fund's holdings, one snapshot a day from the tracker's export, and what changed since the one before.
CREATE TABLE IF NOT EXISTS sigil_snapshots (
  day TEXT PRIMARY KEY,
  captured_at TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sigil_changes (
  day TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sigil_history (
  day TEXT PRIMARY KEY,
  value DOUBLE PRECISION NOT NULL,
  count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sigil_assets (
  symbol TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sigil_meta (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
-- Positions whose value the owner types in (a stake reported weekly), and a value a day for anything followed from outside.
CREATE TABLE IF NOT EXISTS typed_positions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  entry_usd DOUBLE PRECISION,
  created_at TEXT NOT NULL
);
-- Which part of the page a typed position sits with: 'sigil' beside Sigil Core, null among the other positions.
ALTER TABLE typed_positions ADD COLUMN IF NOT EXISTS grp TEXT;
CREATE TABLE IF NOT EXISTS followed_values (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (kind, key, day)
);
-- The day's plan as levels on a chart: one row a day and symbol, the levels as JSON. The account's own, like its daily notes.
CREATE TABLE IF NOT EXISTS plan_levels (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  symbol TEXT NOT NULL,
  levels TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day, symbol)
);
-- Everything on the account's charts (drawings, indicators, styles, timeframes, favourites), a row a setting, so
-- another device opens to the same charts. An empty body is a setting taken away, kept so the removal syncs too.
CREATE TABLE IF NOT EXISTS chart_state (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
-- The Call Sheet: the documents the hourly reading of the coaches' channels writes, and the candles its levels are drawn on.
CREATE TABLE IF NOT EXISTS call_sheet_docs (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (collection, id)
);
-- The Astekz portfolio as its public page states it, read once a day; and how the last read went.
CREATE TABLE IF NOT EXISTS astekz_snapshots (
  day TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS astekz_status (
  id INTEGER PRIMARY KEY,
  tried_at TEXT NOT NULL,
  error TEXT
);
-- What the screener flagged, when: priced afterwards for the track record.
CREATE TABLE IF NOT EXISTS screener_flag_log (
  at TEXT NOT NULL,
  coin TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (at, coin, kind)
);
-- Where Hyperliquid's largest accounts would be liquidated, per run and coin
-- (shared/liq-heatmap.ts liqFineOf, gzipped): the Terminal's real heatmap.
CREATE TABLE IF NOT EXISTS liq_history (
  at TEXT NOT NULL,
  coin TEXT NOT NULL,
  mark DOUBLE PRECISION NOT NULL,
  accounts INTEGER NOT NULL,
  body_gz BYTEA NOT NULL,
  PRIMARY KEY (coin, at)
);
ALTER TABLE screener_series ADD COLUMN IF NOT EXISTS body_gz BYTEA;
ALTER TABLE screener_runs ADD COLUMN IF NOT EXISTS body_gz BYTEA;
ALTER TABLE candle_cache ADD COLUMN IF NOT EXISTS body_gz BYTEA;
CREATE TABLE IF NOT EXISTS account_balances (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  account TEXT NOT NULL,
  at TEXT NOT NULL,
  balance DOUBLE PRECISION NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS chapters (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  name TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chapters_user_id ON chapters (user_id);
CREATE TABLE IF NOT EXISTS mistake_tags (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT 'red'
);
CREATE TABLE IF NOT EXISTS trade_mistakes (
  id SERIAL PRIMARY KEY,
  trade_id INTEGER NOT NULL,
  mistake_tag_id INTEGER NOT NULL
);
-- Retire the four timing demons into the grade axes that replaced them.
--
-- "Exited Too Soon" and an exit graded early were the same claim in two
-- places, and two places is worse than one: the demon fed streaks and the
-- discipline score while the grade fed the take-profit arithmetic, so ticking
-- one, both, or the wrong one told three different stories about one trade.
--
-- Copy first, delete second: every tick becomes a grade on the matching axis
-- unless that axis was already graded by hand, in which case the hand-set
-- value wins. Only these exact names are touched, so a custom demon that
-- happens to read similarly is left alone. A no-op once the tags are gone.
UPDATE trades t SET entry_grade = 'early'
  FROM trade_mistakes tm JOIN mistake_tags mt ON mt.id = tm.mistake_tag_id
  WHERE tm.trade_id = t.id AND mt.name = 'Entered Too Soon' AND t.entry_grade IS NULL;
UPDATE trades t SET entry_grade = 'late'
  FROM trade_mistakes tm JOIN mistake_tags mt ON mt.id = tm.mistake_tag_id
  WHERE tm.trade_id = t.id AND mt.name = 'Entered Too Late' AND t.entry_grade IS NULL;
UPDATE trades t SET exit_grade = 'early'
  FROM trade_mistakes tm JOIN mistake_tags mt ON mt.id = tm.mistake_tag_id
  WHERE tm.trade_id = t.id AND mt.name = 'Exited Too Soon' AND t.exit_grade IS NULL;
UPDATE trades t SET exit_grade = 'late'
  FROM trade_mistakes tm JOIN mistake_tags mt ON mt.id = tm.mistake_tag_id
  WHERE tm.trade_id = t.id AND mt.name = 'Exited Too Late' AND t.exit_grade IS NULL;
DELETE FROM trade_mistakes WHERE mistake_tag_id IN (
  SELECT id FROM mistake_tags
   WHERE name IN ('Entered Too Soon', 'Entered Too Late', 'Exited Too Soon', 'Exited Too Late')
);
DELETE FROM mistake_tags
 WHERE name IN ('Entered Too Soon', 'Entered Too Late', 'Exited Too Soon', 'Exited Too Late');
-- "Trade Not In Plan" was the tilt verdict recorded as a demon: a tag picked
-- on close, counted in streaks, and left in every statistic. The verdict is
-- now a column that takes the trade OUT of the statistics, which is what the
-- claim meant all along. Same shape as the grade retirement above: copy the
-- tick onto the column, then remove the demon. Both spellings the tag ever
-- had are covered. A no-op once the tag is gone.
UPDATE trades t SET tilt = TRUE
  FROM trade_mistakes tm JOIN mistake_tags mt ON mt.id = tm.mistake_tag_id
  WHERE tm.trade_id = t.id AND mt.name IN ('Trade Not In Plan', 'Trade Not In Trading Plan');
DELETE FROM trade_mistakes WHERE mistake_tag_id IN (
  SELECT id FROM mistake_tags WHERE name IN ('Trade Not In Plan', 'Trade Not In Trading Plan')
);
DELETE FROM mistake_tags WHERE name IN ('Trade Not In Plan', 'Trade Not In Trading Plan');
CREATE TABLE IF NOT EXISTS weekly_reviews (
  id SERIAL PRIMARY KEY,
  week_start TEXT NOT NULL,
  plans TEXT,
  insights TEXT,
  submitted_at TEXT NOT NULL
);
-- A review can now carry AI insights, a manual plan, or both, so neither is
-- required on its own.
ALTER TABLE weekly_reviews ALTER COLUMN plans DROP NOT NULL;
ALTER TABLE weekly_reviews ADD COLUMN IF NOT EXISTS insights TEXT;
-- One free-form file per trading day; the day's numbers are derived from the
-- trades at read time, so only the written half is stored.
CREATE TABLE IF NOT EXISTS trade_images (
  id SERIAL PRIMARY KEY,
  trade_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- The one query pattern is "images for this trade" — index it.
CREATE INDEX IF NOT EXISTS trade_images_trade_id ON trade_images (trade_id);
CREATE TABLE IF NOT EXISTS trade_fills (
  id SERIAL PRIMARY KEY,
  trade_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL,
  size DOUBLE PRECISION NOT NULL,
  time TEXT NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS trade_fills_trade_id ON trade_fills (trade_id);
CREATE TABLE IF NOT EXISTS daily_notes (
  id SERIAL PRIMARY KEY,
  day TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- ======================== accounts and ownership ========================
-- Identity is Google's; see shared/schema.ts for why the sub and not the email
-- is the key.
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS prefs TEXT;

-- Every table that owns rows gains an owner. Left nullable on purpose: the
-- rows that predate sign-in have no owner until the first Google account
-- claims them (see claimOwnership), and a NULL matches no scoped query, so
-- unclaimed data is invisible rather than shared. Failing closed beats a
-- NOT NULL that cannot be satisfied at boot.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE trading_styles ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE mistake_tags ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS user_id INTEGER;
-- What the account IS. 'live' for everything that already exists, so adding
-- the distinction cannot retroactively hide anybody's record.
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'live';
ALTER TABLE weekly_reviews ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE daily_notes ADD COLUMN IF NOT EXISTS user_id INTEGER;
ALTER TABLE daily_notes ADD COLUMN IF NOT EXISTS parsed TEXT;

-- The two global uniques have to become per-account, or the second person to
-- write a note on a day the first already used collides with a row they can
-- neither see nor edit. The old constraint names are Postgres's own defaults.
ALTER TABLE daily_notes DROP CONSTRAINT IF EXISTS daily_notes_day_key;
ALTER TABLE account_settings DROP CONSTRAINT IF EXISTS account_settings_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS daily_notes_user_day ON daily_notes (user_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS account_settings_user_name
  ON account_settings (user_id, name);

-- Undo the starter rows that a mis-ordered first sign-in left behind.
--
-- The owner's account used to seed its starter styles and demons BEFORE
-- adopting the pre-sign-in journal, so it created a fresh "Crypto Swings"
-- moments before claiming the real one — two chips, same name, history on
-- only one. create() now claims first, but the duplicates it already made
-- have to go.
--
-- Deletes only a row that (a) has no trades attached and (b) has a same-named
-- twin belonging to the same account that either does have trades or is
-- older. So the row carrying the history always survives, an accidental
-- twin never outranks it, and two genuinely-used styles sharing a name are
-- both left alone. Idempotent: once there are no unused duplicates, it is a
-- no-op forever.
DELETE FROM trading_styles t
 WHERE t.user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM trades tr WHERE tr.style_id = t.id)
   AND EXISTS (
     SELECT 1 FROM trading_styles o
      WHERE o.user_id = t.user_id AND o.name = t.name AND o.id <> t.id
        AND (EXISTS (SELECT 1 FROM trades tr2 WHERE tr2.style_id = o.id) OR o.id < t.id)
   );
DELETE FROM mistake_tags m
 WHERE m.user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM trade_mistakes tm WHERE tm.mistake_tag_id = m.id)
   AND EXISTS (
     SELECT 1 FROM mistake_tags o
      WHERE o.user_id = m.user_id AND o.name = m.name AND o.id <> m.id
        AND (EXISTS (SELECT 1 FROM trade_mistakes tm2 WHERE tm2.mistake_tag_id = o.id)
             OR o.id < m.id)
   );

-- Who may sign in, beyond the owner. Not owner-scoped: it is consulted before
-- we know who is knocking. Email is the identity, lowercased on the way in so
-- the UNIQUE index makes "one person, one invite" true regardless of spelling.
-- The pair list gained a "market" column when futures became the primary book,
-- and the primary key had to widen with it: BTCUSDT names a perp AND a spot
-- pair, at different prices. This is a cache with nothing to preserve, so the
-- old shape is dropped once and refetched rather than migrated in place.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'binance_symbols')
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_name = 'binance_symbols' AND column_name = 'market'
     )
  THEN DROP TABLE binance_symbols;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS binance_symbols (
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  base_asset TEXT NOT NULL,
  quote_asset TEXT NOT NULL,
  status TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (symbol, market)
);
CREATE TABLE IF NOT EXISTS hyperliquid_symbols (
  name TEXT PRIMARY KEY,
  max_leverage INTEGER,
  delisted BOOLEAN NOT NULL DEFAULT FALSE,
  fetched_at TEXT NOT NULL
);
-- Which perp DEX lists the coin. '' is the venue's own universe; a name is a
-- builder-deployed book (HIP-3), which is where the equity and commodity
-- perps live. Two books can list the same ticker, so the key has to carry it.
ALTER TABLE hyperliquid_symbols ADD COLUMN IF NOT EXISTS dex TEXT NOT NULL DEFAULT '';
-- The single-column key predates the second book. Dropping it by its own
-- generated name and rebuilding on both columns; a no-op once rebuilt.
ALTER TABLE hyperliquid_symbols DROP CONSTRAINT IF EXISTS hyperliquid_symbols_pkey;
ALTER TABLE hyperliquid_symbols ADD CONSTRAINT hyperliquid_symbols_pkey
  PRIMARY KEY (name, dex);
-- The venue's order, kept: rows come back from a table in no order at all.
ALTER TABLE hyperliquid_symbols ADD COLUMN IF NOT EXISTS pos INTEGER NOT NULL DEFAULT 0;
-- Drop a catalogue fetched before this column existed, once.
--
-- The universe refreshes only when the cache is a day old, so code that
-- suddenly knows how to fetch MORE of it does not get to run: it is handed
-- yesterday's rows and reports, honestly and uselessly, that there are no
-- builder books. The counts then read 178 perps / 0 books / no error, which
-- is exactly what a venue with no builder books looks like — the one failure
-- shape that cannot be told apart from success.
--
-- So the shape change invalidates the cache. Bump the date whenever what is
-- stored here changes again. Idempotent: the refetch writes a newer
-- fetched_at, and the next boot matches nothing.
-- Bumped: the parser that reads a book's universe changed after the previous
-- cutoff, so a catalogue fetched in between is one the old reader wrote and
-- contains none of the builder perps the new one would have kept.
DELETE FROM hyperliquid_symbols WHERE fetched_at < '2026-09-18T17:30:00.000Z';
CREATE TABLE IF NOT EXISTS invites (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  invited_by INTEGER,
  created_at TEXT NOT NULL
);

-- Every read is now filtered by owner, so every table wants the index.
CREATE INDEX IF NOT EXISTS trades_user_id ON trades (user_id);
CREATE INDEX IF NOT EXISTS trading_styles_user_id ON trading_styles (user_id);
CREATE INDEX IF NOT EXISTS mistake_tags_user_id ON mistake_tags (user_id);
CREATE INDEX IF NOT EXISTS account_settings_user_id ON account_settings (user_id);
CREATE INDEX IF NOT EXISTS weekly_reviews_user_id ON weekly_reviews (user_id);
-- One review a week per account. Nothing enforced it, so two requests at once
-- (a double press, two tabs) each found no row and each wrote one. Weeks
-- already written twice are folded into their LATEST row, the one last seen,
-- which takes from the newest earlier one whatever it lacks, before the index
-- goes on.
UPDATE weekly_reviews k
   SET plans = COALESCE(k.plans, (SELECT d.plans FROM weekly_reviews d WHERE d.user_id = k.user_id AND d.week_start = k.week_start AND d.id < k.id AND d.plans IS NOT NULL ORDER BY d.id DESC LIMIT 1)),
       insights = COALESCE(k.insights, (SELECT d.insights FROM weekly_reviews d WHERE d.user_id = k.user_id AND d.week_start = k.week_start AND d.id < k.id AND d.insights IS NOT NULL ORDER BY d.id DESC LIMIT 1))
 WHERE EXISTS (SELECT 1 FROM weekly_reviews e WHERE e.user_id = k.user_id AND e.week_start = k.week_start AND e.id < k.id)
   AND NOT EXISTS (SELECT 1 FROM weekly_reviews e WHERE e.user_id = k.user_id AND e.week_start = k.week_start AND e.id > k.id);
DELETE FROM weekly_reviews a USING weekly_reviews b
 WHERE a.user_id = b.user_id AND a.week_start = b.week_start AND a.id < b.id;
CREATE UNIQUE INDEX IF NOT EXISTS weekly_reviews_user_week ON weekly_reviews (user_id, week_start);
CREATE INDEX IF NOT EXISTS daily_notes_user_id ON daily_notes (user_id);

-- For the reads the server repeats on a clock, with nobody at the page.
-- Every list of trades fetches its mistake tags by trade id.
CREATE INDEX IF NOT EXISTS trade_mistakes_trade_id ON trade_mistakes (trade_id);
-- The watch, the tracker and the chart warm ask for the trades that are on: a small part of a table that only grows.
CREATE INDEX IF NOT EXISTS trades_live ON trades (user_id) WHERE status IN ('open', 'pending');
-- The tracker and the syncs find a trade by the venue's id for it, once per position.
CREATE INDEX IF NOT EXISTS trades_external_id ON trades (external_id) WHERE external_id IS NOT NULL;
-- One live trade per venue id: two passes (or two servers during a deploy) that both
-- miss the other's row cannot write the same order or fill twice. Cancelled rows are
-- history and left out. Should a duplicate already exist the index waits, and the
-- server still starts.
DO $$ BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS trades_user_external_id_live ON trades (user_id, external_id) WHERE external_id IS NOT NULL AND status <> 'cancelled';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'trades_user_external_id_live not made: two live trades share a venue id';
END $$;
-- A coin's own history, newest first: the key is (at, coin), which serves a moment across coins and not this.
CREATE INDEX IF NOT EXISTS screener_snapshots_coin_at ON screener_snapshots (coin, at);

-- The three tables that hang off a trade get real foreign keys, so a deleted
-- trade cannot leave them behind.
--
-- Application code has always deleted them by hand, and that worked; what it
-- could not do is make the wrong thing impossible. A row orphaned by a crash
-- between two statements, or by a future code path that forgets one of them,
-- is invisible forever — nothing lists it and nothing cleans it up. The
-- database can simply refuse to have any.
--
-- Orphans are cleared first, because an existing one would make the ALTER
-- fail and take the whole boot with it. Wrapped so that a database which
-- already has the constraint boots unchanged.
DELETE FROM trade_images WHERE trade_id NOT IN (SELECT id FROM trades);
DELETE FROM trade_fills WHERE trade_id NOT IN (SELECT id FROM trades);
DELETE FROM trade_mistakes WHERE trade_id NOT IN (SELECT id FROM trades);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trade_images_trade_fk') THEN
    ALTER TABLE trade_images ADD CONSTRAINT trade_images_trade_fk
      FOREIGN KEY (trade_id) REFERENCES trades (id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trade_fills_trade_fk') THEN
    ALTER TABLE trade_fills ADD CONSTRAINT trade_fills_trade_fk
      FOREIGN KEY (trade_id) REFERENCES trades (id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trade_mistakes_trade_fk') THEN
    ALTER TABLE trade_mistakes ADD CONSTRAINT trade_mistakes_trade_fk
      FOREIGN KEY (trade_id) REFERENCES trades (id) ON DELETE CASCADE;
  END IF;
END $$;

-- One note per trade (shared/notes.ts): the why, the close note and the
-- review note, joined in that order into notes, nothing dropped. Each piece is
-- added only when the note does not already hold it, and the review note is
-- emptied once moved, so a second run finds nothing to do.
UPDATE trades
   SET notes = NULLIF(concat_ws(E'\n\n',
         CASE WHEN btrim(COALESCE(rationale, '')) <> '' AND strpos(COALESCE(notes, ''), btrim(rationale)) = 0
              THEN btrim(rationale) END,
         NULLIF(btrim(COALESCE(notes, '')), ''),
         CASE WHEN btrim(COALESCE(review_note, '')) <> '' AND strpos(COALESCE(notes, ''), btrim(review_note)) = 0
              THEN btrim(review_note) END), ''),
       review_note = NULL
 WHERE btrim(COALESCE(review_note, '')) <> ''
    OR (btrim(COALESCE(rationale, '')) <> '' AND strpos(COALESCE(notes, ''), btrim(rationale)) = 0);

-- A target of 1R wherever there is a stop and none was given, marked so it
-- can be told from a real one. Idempotent: a row with a target is untouched.
-- Last, because it reads columns (scalp, among others) that the statements
-- above add: on a fresh database they do not exist until then.
UPDATE trades
   SET initial_target = ROUND((CASE WHEN direction = 'short'
                                    THEN entry_price - ABS(entry_price - initial_stop)
                                    ELSE entry_price + ABS(entry_price - initial_stop) END)::numeric, 10)::double precision,
       target_source = 'default'
 WHERE initial_target IS NULL
   AND initial_stop IS NOT NULL
   AND initial_stop <> entry_price
   AND status <> 'cancelled'
   AND COALESCE(scalp, false) = false
   AND (CASE WHEN direction = 'short' THEN initial_stop > entry_price ELSE initial_stop < entry_price END)
   AND (CASE WHEN direction = 'short' THEN entry_price - ABS(entry_price - initial_stop) > 0 ELSE true END);

-- The terminal's trades from before entry_type: the plan it sent is in its
-- log, and the plan says market or limit. Read with a pattern rather than a
-- JSON cast, so one malformed log row cannot stop the server from starting.
-- Idempotent: only rows still without an entry type.
UPDATE trades t
   SET entry_type = substring(l.request from '"entryType":"(market|limit)"')
  FROM terminal_log l
 WHERE l.trade_id = t.id
   AND l.user_id = t.user_id
   AND l.action = 'journal'
   AND t.entry_type IS NULL
   AND t.terminal IS NOT NULL
   AND substring(l.request from '"entryType":"(market|limit)"') IS NOT NULL;

-- Every id counter at least past its table's highest id. A copied or restored
-- database can carry counters behind its rows, and the next insert would then
-- collide with a row already there. Only ever moved forward.
DO $$
DECLARE r record; hi bigint; cur bigint; called boolean;
BEGIN
  FOR r IN SELECT c.table_name, c.column_name, pg_get_serial_sequence(format('%I', c.table_name), c.column_name) AS seq
             FROM information_schema.columns c
             JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND pg_get_serial_sequence(format('%I', c.table_name), c.column_name) IS NOT NULL
  LOOP
    EXECUTE format('SELECT max(%I) FROM %I', r.column_name, r.table_name) INTO hi;
    EXECUTE format('SELECT last_value, is_called FROM %s', r.seq) INTO cur, called;
    -- The next id handed out is cur + 1 once called, cur before: moved only when that is not past hi.
    IF hi IS NOT NULL AND (CASE WHEN called THEN cur ELSE cur - 1 END) < hi THEN
      PERFORM setval(r.seq, hi, true);
    END IF;
  END LOOP;
END $$;
`;

/** The script's own fingerprint: what the database is compared with. */
export const SCHEMA_VERSION = createHash("sha256").update(SCHEMA_SQL).digest("hex").slice(0, 20);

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

/**
 * The allowlist, as data rather than as an environment variable.
 *
 * Sits beside `accounts` and outside DatabaseStorage for the same reason:
 * both are consulted before there is an account to scope to. Everything here
 * is owner-gated at the route, not here — this layer only stores rows.
 */
/**
 * The cached Binance pair list.
 *
 * Account-agnostic on purpose: which coins Binance lists is a fact about the
 * world, not about a journal, so one copy serves everyone and no owner scoping
 * applies. Replaced wholesale rather than diffed — a listing that vanished
 * from the feed should vanish here, and reconciling additions and removals by
 * hand is a bug surface for no benefit at this size.
 */
/** Bars read before, kept across restarts. Every call is best effort: a cache that fails is a cache that misses. */
/** The screener's rows (server/screener.ts). Global, not per account: the market is the same for everyone. */
/*
 * The big JSON blobs — a coin's month of candles, a run's table, a chart's
 * window — are kept gzipped. A month of hourly candles is 85 KB as text and
 * near 12 KB packed, and every byte read back from the database counts
 * against the host's transfer allowance (Neon's free plan allows 5 GB a
 * month; the screener alone reads every series at each boot). Rows written
 * before this keep their text, and a read takes whichever is there.
 */
const pack = (json: string): Buffer => gzipSync(Buffer.from(json, "utf8"));
const unpack = (gz: Buffer | Uint8Array | null | undefined, text: string | null | undefined): string | null => {
  if (gz && gz.length) return gunzipSync(Buffer.from(gz)).toString("utf8");
  return text && text.length ? text : null;
};

export const screenerStore = {
  async settings(): Promise<unknown> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM screener_settings WHERE id = 1`;
    try {
      return rows[0] ? JSON.parse(rows[0].body) : null;
    } catch {
      return null;
    }
  },
  async saveSettings(body: unknown): Promise<void> {
    const text = JSON.stringify(body);
    await sql`INSERT INTO screener_settings (id, body) VALUES (1, ${text}) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body`;
  },
  async latestRun(): Promise<{ id: number; at: string; tookMs: number; body: string; errors: number; universe: number; settings: string | null } | null> {
    const rows = await sql<{ id: number; at: string; took_ms: number; body: string | null; body_gz: Buffer | null; errors: number; universe: number; settings: string | null }[]>`
      SELECT id, at, took_ms, body, body_gz, errors, universe, settings FROM screener_runs ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    return r ? { id: r.id, at: r.at, tookMs: r.took_ms, body: unpack(r.body_gz, r.body) ?? "", errors: r.errors, universe: r.universe, settings: r.settings } : null;
  },
  /** The newest run at or before `target` and no older than `floor`: what "a day ago" is read from. */
  async runNear(target: string, floor: string): Promise<{ at: string; body: string } | null> {
    const rows = await sql<{ at: string; body: string | null; body_gz: Buffer | null }[]>`
      SELECT at, body, body_gz FROM screener_runs WHERE at <= ${target} AND at >= ${floor} ORDER BY at DESC LIMIT 1`;
    const r = rows[0];
    return r ? { at: r.at, body: unpack(r.body_gz, r.body) ?? "" } : null;
  },
  /** Every coin's 24h volume in the snapshot at or before `target`, no older than `tolerance`. */
  async volumesNear(target: string, tolerance: string): Promise<Map<string, number>> {
    const rows = await sql<{ coin: string; volume: number | null }[]>`
      SELECT DISTINCT ON (coin) coin, volume FROM screener_snapshots
      WHERE at <= ${target} AND at >= ${tolerance} ORDER BY coin, at DESC`;
    return new Map(rows.filter((r) => r.volume != null).map((r) => [r.coin, r.volume!]));
  },
  /** What the screener flagged and when: one row per coin and kind, for the track record. */
  async logFlags(at: string, rows: { coin: string; kind: string }[]): Promise<void> {
    if (!rows.length) return;
    await sql`INSERT INTO screener_flag_log ${sql(rows.map((r) => ({ at, coin: r.coin, kind: r.kind })))} ON CONFLICT DO NOTHING`;
  },
  async flagsSince(since: string): Promise<{ at: string; coin: string; kind: string }[]> {
    return sql<{ at: string; coin: string; kind: string }[]>`SELECT at, coin, kind FROM screener_flag_log WHERE at >= ${since} ORDER BY at`;
  },
  async saveRun(r: { at: string; tookMs: number; body: string; errors: number; universe: number; settings: string }): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO screener_runs (at, took_ms, body, body_gz, errors, universe, settings)
      VALUES (${r.at}, ${r.tookMs}, ${""}, ${pack(r.body)}, ${r.errors}, ${r.universe}, ${r.settings}) RETURNING id`;
    return rows[0].id;
  },
  /** The whole snapshot in one statement: a few hundred rows is one round trip, not a few hundred. */
  async saveSnapshot(at: string, rows: { coin: string; funding: number | null; openInterest: number | null; volume: number | null; mark: number | null; oracle?: number | null }[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ at, coin: r.coin, funding: r.funding, open_interest: r.openInterest, volume: r.volume, mark: r.mark, oracle: r.oracle ?? null }));
      await sql`INSERT INTO screener_snapshots ${sql(chunk)} ON CONFLICT (at, coin) DO NOTHING`;
    }
  },
  /** The snapshot before `before` for every coin: what "OI change" is measured against. */
  async previousSnapshot(before: string): Promise<Map<string, { at: string; funding: number | null; openInterest: number | null; mark: number | null }>> {
    const rows = await sql<{ at: string; coin: string; funding: number | null; open_interest: number | null; mark: number | null }[]>`
      SELECT DISTINCT ON (coin) at, coin, funding, open_interest, mark FROM screener_snapshots WHERE at < ${before} AND at >= ${new Date(Date.parse(before) - 6 * 3600_000).toISOString()} ORDER BY coin, at DESC`;
    return new Map(rows.map((r) => [r.coin, { at: r.at, funding: r.funding, openInterest: r.open_interest, mark: r.mark }]));
  },
  /** For every coin, the snapshot at or before `target` and no older than `tolerance` before it. */
  async snapshotNear(target: string, tolerance: string): Promise<Map<string, { at: string; openInterest: number | null; mark: number | null }>> {
    const rows = await sql<{ at: string; coin: string; open_interest: number | null; mark: number | null }[]>`
      SELECT DISTINCT ON (coin) at, coin, open_interest, mark FROM screener_snapshots
      WHERE at <= ${target} AND at >= ${tolerance} ORDER BY coin, at DESC`;
    return new Map(rows.map((r) => [r.coin, { at: r.at, openInterest: r.open_interest, mark: r.mark }]));
  },
  /** Every coin's mark in the snapshots since `since`, oldest first: what the AI read's calls are priced from. */
  async marksSince(since: string, coins: string[]): Promise<{ at: string; coin: string; mark: number }[]> {
    if (!coins.length) return [];
    return sql<{ at: string; coin: string; mark: number }[]>`
      SELECT at, coin, mark FROM screener_snapshots WHERE at >= ${since} AND coin IN ${sql(coins)} AND mark IS NOT NULL ORDER BY at`;
  },
  async latestSnapshotAt(): Promise<string | null> {
    const rows = await sql<{ at: string }[]>`SELECT at FROM screener_snapshots ORDER BY at DESC LIMIT 1`;
    return rows[0]?.at ?? null;
  },
  /** Every perp in the most recent snapshot: the whole list the venue gave, filtered or not. */
  async latestSnapshot(): Promise<{ at: string; coins: { coin: string; volume: number | null; mark: number | null }[] } | null> {
    const latest = await sql<{ at: string }[]>`SELECT at FROM screener_snapshots ORDER BY at DESC LIMIT 1`;
    const at = latest[0]?.at;
    if (!at) return null;
    const rows = await sql<{ coin: string; volume: number | null; mark: number | null }[]>`SELECT coin, volume, mark FROM screener_snapshots WHERE at = ${at}`;
    return { at, coins: rows };
  },
  async snapshotsFor(coin: string, since: string): Promise<{ at: string; funding: number | null; openInterest: number | null; volume: number | null; mark: number | null; oracle: number | null }[]> {
    const rows = await sql<{ at: string; funding: number | null; open_interest: number | null; volume: number | null; mark: number | null; oracle: number | null }[]>`
      SELECT at, funding, open_interest, volume, mark, oracle FROM screener_snapshots WHERE coin = ${coin} AND at >= ${since} ORDER BY at`;
    return rows.map((r) => ({ at: r.at, funding: r.funding, openInterest: r.open_interest, volume: r.volume, mark: r.mark, oracle: r.oracle }));
  },
  /** Both of a coin's series in one statement. */
  async saveSeries(coin: string, hourly: unknown[], daily: unknown[]): Promise<void> {
    const written_at = new Date().toISOString();
    const rows = [
      { coin, interval: "1h", body: "", body_gz: pack(JSON.stringify(hourly)), written_at },
      { coin, interval: "1d", body: "", body_gz: pack(JSON.stringify(daily)), written_at },
    ];
    await sql`INSERT INTO screener_series ${sql(rows)} ON CONFLICT (coin, interval) DO UPDATE SET body = EXCLUDED.body, body_gz = EXCLUDED.body_gz, written_at = EXCLUDED.written_at`;
  },
  async series(coin: string, interval: "1h" | "1d"): Promise<string | null> {
    const rows = await sql<{ body: string | null; body_gz: Buffer | null }[]>`SELECT body, body_gz FROM screener_series WHERE coin = ${coin} AND interval = ${interval}`;
    return rows[0] ? unpack(rows[0].body_gz, rows[0].body) : null;
  },
  async seriesFor(coins: string[], interval: "1h" | "1d"): Promise<Map<string, string>> {
    if (coins.length === 0) return new Map();
    const rows = await sql<{ coin: string; body: string | null; body_gz: Buffer | null }[]>`SELECT coin, body, body_gz FROM screener_series WHERE interval = ${interval} AND coin IN ${sql(coins)}`;
    return new Map(rows.map((r) => [r.coin, unpack(r.body_gz, r.body) ?? ""]));
  },
  /** Everything but the settings, gone: a clean slate for a test. */
  async clearAll(): Promise<void> {
    await sql`DELETE FROM screener_flag_log`;
    await sql`DELETE FROM screener_snapshots`;
    await sql`DELETE FROM screener_runs`;
    await sql`DELETE FROM screener_series`;
  },
  /** One run's fine liquidation map, every coin that had positions in it. */
  async saveLiqHistory(at: string, accounts: number, rows: { coin: string; mark: number; cells: unknown }[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200).map((r) => ({ at, coin: r.coin, mark: r.mark, accounts, body_gz: pack(JSON.stringify(r.cells)) }));
      await sql`INSERT INTO liq_history ${sql(chunk)} ON CONFLICT (coin, at) DO NOTHING`;
    }
  },
  /** A coin's fine liquidation maps after `since`, oldest first. */
  async liqHistory(coin: string, since: string): Promise<{ at: string; mark: number; accounts: number; body: string }[]> {
    const rows = await sql<{ at: string; mark: number; accounts: number; body_gz: Buffer }[]>`
      SELECT at, mark, accounts, body_gz FROM liq_history WHERE coin = ${coin} AND at > ${since} ORDER BY at`;
    return rows.map((r) => ({ at: r.at, mark: r.mark, accounts: r.accounts, body: unpack(r.body_gz, null) ?? "[]" }));
  },
  async pruneLiqHistory(before: string): Promise<void> {
    await sql`DELETE FROM liq_history WHERE at < ${before}`;
  },
  /** Snapshots and runs older than their windows, gone. Series are one row per coin and replace themselves. */
  async prune(before: string, runsBefore = before): Promise<void> {
    await sql`DELETE FROM screener_snapshots WHERE at < ${before}`;
    await sql`DELETE FROM screener_flag_log WHERE at < ${before}`;
    await sql`DELETE FROM screener_runs WHERE at < ${runsBefore}`;
  },
};

export const calendarStore = {
  /** A source's events from `from` on replaced by what it just gave: a release moved or dropped is not kept. */
  async replace(kind: string, from: string, events: { id: string; kind: string; title: string; tag: string; at: string; impact: string; session?: string; forecast?: string | null; previous?: string | null }[]): Promise<void> {
    const fetched_at = new Date().toISOString();
    await sql.begin(async (tx: any) => {
      await tx`DELETE FROM calendar_events WHERE kind = ${kind} AND at >= ${from}`;
      if (events.length) {
        const rows = events.map((e) => ({ id: e.id, kind: e.kind, title: e.title, tag: e.tag, at: e.at, impact: e.impact, session: e.session ?? null, forecast: e.forecast ?? null, previous: e.previous ?? null, fetched_at }));
        await tx`INSERT INTO calendar_events ${tx(rows)} ON CONFLICT (id) DO UPDATE SET at = EXCLUDED.at, impact = EXCLUDED.impact, forecast = EXCLUDED.forecast, previous = EXCLUDED.previous, fetched_at = EXCLUDED.fetched_at`;
      }
    });
  },
  async between(from: string, to: string): Promise<{ id: string; kind: string; title: string; tag: string; at: string; impact: string; session: string | null; forecast: string | null; previous: string | null }[]> {
    return sql`SELECT id, kind, title, tag, at, impact, session, forecast, previous FROM calendar_events WHERE at >= ${from} AND at <= ${to} ORDER BY at` as any;
  },
  async lastFetchedAt(): Promise<string | null> {
    const rows = await sql<{ fetched_at: string }[]>`SELECT max(fetched_at) AS fetched_at FROM calendar_events`;
    return rows[0]?.fetched_at ?? null;
  },
  async prune(before: string): Promise<void> {
    await sql`DELETE FROM calendar_events WHERE at < ${before}`;
  },
};

export const screenerAiStore = {
  async save(r: { at: string; runId: number | null; model: string; body: string | null; error: string | null }): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO screener_ai (at, run_id, model, body, error) VALUES (${r.at}, ${r.runId}, ${r.model}, ${r.body}, ${r.error}) RETURNING id`;
    return rows[0].id;
  },
  /** The reads that came back with a body, since `since`, oldest first. */
  async since(since: string): Promise<{ id: number; at: string; body: string }[]> {
    return sql<{ id: number; at: string; body: string }[]>`SELECT id, at, body FROM screener_ai WHERE at >= ${since} AND body IS NOT NULL ORDER BY at`;
  },
  async latest(): Promise<{ id: number; at: string; runId: number | null; model: string | null; body: string | null; error: string | null } | null> {
    const rows = await sql<{ id: number; at: string; run_id: number | null; model: string | null; body: string | null; error: string | null }[]>`SELECT id, at, run_id, model, body, error FROM screener_ai ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    return r ? { id: r.id, at: r.at, runId: r.run_id, model: r.model, body: r.body, error: r.error } : null;
  },
};

/**
 * The owner's chat: conversations and their messages. A message's content is
 * kept exactly as the model's API gave or took it (text, tool calls, tool
 * results, the model's own thinking blocks), because the next request has to
 * send the history back unchanged.
 */
/** Sigil Core's days: every snapshot, the change record of each, the value history and what is known of each asset. One fund, the owner's. */
export const sigilStore = {
  async snapshot(day: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_snapshots WHERE day = ${day}`;
    return rows[0]?.body ?? null;
  },
  async latest(): Promise<{ day: string; body: string } | null> {
    const rows = await sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots ORDER BY day DESC LIMIT 1`;
    return rows[0] ?? null;
  },
  /** The newest snapshot of a day before this one: what a day is compared with. */
  async before(day: string): Promise<{ day: string; body: string } | null> {
    const rows = await sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots WHERE day < ${day} ORDER BY day DESC LIMIT 1`;
    return rows[0] ?? null;
  },
  /** A day's snapshot, change record and history point, all or none; the history keeps its newest `keep` days. */
  async saveDay(d: { day: string; capturedAt: string; snapshot: string; change: string; value: number; count: number; keep: number }): Promise<void> {
    await sql.begin(async (tx: any) => {
      await tx`INSERT INTO sigil_snapshots (day, captured_at, body) VALUES (${d.day}, ${d.capturedAt}, ${d.snapshot}) ON CONFLICT (day) DO UPDATE SET captured_at = EXCLUDED.captured_at, body = EXCLUDED.body`;
      await tx`INSERT INTO sigil_changes (day, body) VALUES (${d.day}, ${d.change}) ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body`;
      await tx`INSERT INTO sigil_history (day, value, count) VALUES (${d.day}, ${d.value}, ${d.count}) ON CONFLICT (day) DO UPDATE SET value = EXCLUDED.value, count = EXCLUDED.count`;
      await tx`DELETE FROM sigil_history WHERE day NOT IN (SELECT day FROM sigil_history ORDER BY day DESC LIMIT ${d.keep})`;
    });
  },
  /** Every snapshot kept, oldest first: a position's price and amount day by day. */
  async snapshots(): Promise<{ day: string; body: string }[]> {
    return sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots ORDER BY day`;
  },
  async putSnapshot(day: string, capturedAt: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_snapshots (day, captured_at, body) VALUES (${day}, ${capturedAt}, ${body}) ON CONFLICT (day) DO UPDATE SET captured_at = EXCLUDED.captured_at, body = EXCLUDED.body`;
  },
  async putChange(day: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_changes (day, body) VALUES (${day}, ${body}) ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body`;
  },
  async change(day: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_changes WHERE day = ${day}`;
    return rows[0]?.body ?? null;
  },
  /** The day of the latest snapshot alone, without its body. */
  async latestDay(): Promise<string | null> {
    const rows = await sql<{ day: string }[]>`SELECT day FROM sigil_snapshots ORDER BY day DESC LIMIT 1`;
    return rows[0]?.day ?? null;
  },
  /** The changes, newest first; from `since` (a day, inclusive) on when given. */
  async changes(since?: string): Promise<string[]> {
    const rows = since
      ? await sql<{ body: string }[]>`SELECT body FROM sigil_changes WHERE day >= ${since} ORDER BY day DESC`
      : await sql<{ body: string }[]>`SELECT body FROM sigil_changes ORDER BY day DESC`;
    return rows.map((r) => r.body);
  },
  async putHistory(day: string, value: number, count: number): Promise<void> {
    await sql`INSERT INTO sigil_history (day, value, count) VALUES (${day}, ${value}, ${count}) ON CONFLICT (day) DO UPDATE SET value = EXCLUDED.value, count = EXCLUDED.count`;
  },
  async history(): Promise<{ date: string; valueUsd: number; positionCount: number }[]> {
    const rows = await sql<{ day: string; value: number; count: number }[]>`SELECT day, value, count FROM sigil_history ORDER BY day`;
    return rows.map((r) => ({ date: r.day, valueUsd: Number(r.value), positionCount: Number(r.count) }));
  },
  async assets(): Promise<Record<string, string>> {
    const rows = await sql<{ symbol: string; body: string }[]>`SELECT symbol, body FROM sigil_assets`;
    return Object.fromEntries(rows.map((r) => [r.symbol, r.body]));
  },
  async putAsset(symbol: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_assets (symbol, body) VALUES (${symbol}, ${body}) ON CONFLICT (symbol) DO UPDATE SET body = EXCLUDED.body`;
  },
  async meta(key: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_meta WHERE key = ${key}`;
    return rows[0]?.body ?? null;
  },
  async putMeta(key: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_meta (key, body) VALUES (${key}, ${body}) ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body`;
  },
  /** Everything gone: for the tests. */
  async clear(): Promise<void> {
    await sql`TRUNCATE sigil_snapshots, sigil_changes, sigil_history, sigil_assets, sigil_meta`;
  },
};

/** A value a day, for anything followed: a typed position's ("typed", its id), the Lulo deposit's ("lulo", the account). */
export const followedValues = {
  async put(kind: string, key: string, day: string, value: number): Promise<void> {
    await sql`INSERT INTO followed_values (kind, key, day, value) VALUES (${kind}, ${key}, ${day}, ${value}) ON CONFLICT (kind, key, day) DO UPDATE SET value = EXCLUDED.value`;
  },
  async list(kind: string, key: string, limit = 400): Promise<{ day: string; value: number }[]> {
    const rows = await sql<{ day: string; value: number }[]>`SELECT day, value FROM followed_values WHERE kind = ${kind} AND key = ${key} ORDER BY day DESC LIMIT ${limit}`;
    return rows.reverse().map((r) => ({ day: r.day, value: Number(r.value) }));
  },
  async remove(kind: string, key: string, day?: string): Promise<void> {
    if (day) await sql`DELETE FROM followed_values WHERE kind = ${kind} AND key = ${key} AND day = ${day}`;
    else await sql`DELETE FROM followed_values WHERE kind = ${kind} AND key = ${key}`;
  },
};

/** Positions the owner keeps by hand: a name, what went in, and a value typed whenever one is known. */
export const typedPositions = {
  async list(userId: number): Promise<{ id: number; name: string; entryUsd: number | null; group: string | null; createdAt: string }[]> {
    const rows = await sql<{ id: number; name: string; entry_usd: number | null; grp: string | null; created_at: string }[]>`SELECT id, name, entry_usd, grp, created_at FROM typed_positions WHERE user_id = ${userId} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, name: r.name, entryUsd: r.entry_usd == null ? null : Number(r.entry_usd), group: r.grp, createdAt: r.created_at }));
  },
  async create(userId: number, name: string, entryUsd: number | null, group: string | null = null): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO typed_positions (user_id, name, entry_usd, grp, created_at) VALUES (${userId}, ${name}, ${entryUsd}, ${group}, ${new Date().toISOString()}) RETURNING id`;
    return rows[0].id;
  },
  async update(userId: number, id: number, name: string, entryUsd: number | null): Promise<boolean> {
    const rows = await sql`UPDATE typed_positions SET name = ${name}, entry_usd = ${entryUsd} WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
    return rows.length > 0;
  },
  async remove(userId: number, id: number): Promise<boolean> {
    const rows = await sql`DELETE FROM typed_positions WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
    if (rows.length) await followedValues.remove("typed", String(id));
    return rows.length > 0;
  },
};

/** The day's plan levels: each account's own, a row a day and symbol. */
export const planLevelsStore = {
  async day(userId: number, day: string): Promise<{ symbol: string; levels: string; updatedAt: string }[]> {
    const rows = await sql<{ symbol: string; levels: string; updated_at: string }[]>`SELECT symbol, levels, updated_at FROM plan_levels WHERE user_id = ${userId} AND day = ${day} ORDER BY updated_at DESC`;
    return rows.map((r) => ({ symbol: r.symbol, levels: r.levels, updatedAt: r.updated_at }));
  },
  async put(userId: number, day: string, symbol: string, levels: string, updatedAt: string): Promise<void> {
    await sql`INSERT INTO plan_levels (user_id, day, symbol, levels, updated_at) VALUES (${userId}, ${day}, ${symbol}, ${levels}, ${updatedAt})
      ON CONFLICT (user_id, day, symbol) DO UPDATE SET levels = EXCLUDED.levels, updated_at = EXCLUDED.updated_at`;
  },
  async remove(userId: number, day: string, symbol: string): Promise<void> {
    await sql`DELETE FROM plan_levels WHERE user_id = ${userId} AND day = ${day} AND symbol = ${symbol}`;
  },
};

/** The account's chart state: each setting's latest value, newest first; `since` for the ones changed after it. */
export const chartStateStore = {
  async list(userId: number, since?: string): Promise<{ key: string; body: string; updatedAt: string }[]> {
    const rows = since
      ? await sql<{ key: string; body: string; updated_at: string }[]>`SELECT key, body, updated_at FROM chart_state WHERE user_id = ${userId} AND updated_at > ${since} ORDER BY updated_at`
      : await sql<{ key: string; body: string; updated_at: string }[]>`SELECT key, body, updated_at FROM chart_state WHERE user_id = ${userId} ORDER BY updated_at`;
    return rows.map((r) => ({ key: r.key, body: r.body, updatedAt: r.updated_at }));
  },
  async count(userId: number): Promise<number> {
    const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM chart_state WHERE user_id = ${userId}`;
    return r?.n ?? 0;
  },
  async put(userId: number, key: string, body: string, updatedAt: string): Promise<void> {
    await sql`INSERT INTO chart_state (user_id, key, body, updated_at) VALUES (${userId}, ${key}, ${body}, ${updatedAt})
      ON CONFLICT (user_id, key) DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at`;
  },
};

/** The Astekz portfolio's days, one good read each, and how the latest attempt went. */
/**
 * A number that moves with every write to the Call Sheet, the candles apart from the rest: what the page has is
 * still current while it holds the same number, so the server can answer from what it built last time. It starts
 * at the clock, so a restart never matches a number an old page holds.
 */
export const callSheetGen = { docs: Date.now(), candles: Date.now(), posts: Date.now() };
const bumpGen = (collection: string) => {
  if (collection === "candles") callSheetGen.candles++;
  // The posts waiting to be read are not on the page: storing one leaves what the page holds current.
  else if (collection === "posts") callSheetGen.posts++;
  else callSheetGen.docs++;
};
/**
 * Documents read over and over between writes, kept here: the settings under "meta" (asked for with every live
 * price) and the candle documents (read back before each one is extended). A write goes through to what is kept.
 * The settings are read again after a minute in case they were changed straight in the database.
 */
type KeptDoc = { body: string; version: number; updatedAt: string } | null;
const keptDocs = new Map<string, { at: number; doc: KeptDoc }>();
const KEPT = (collection: string) => collection === "meta" || collection === "candles";
let keptBytes = 0;
const dropDoc = (key: string) => {
  keptBytes -= keptDocs.get(key)?.doc?.body.length ?? 0;
  keptDocs.delete(key);
};
const keepDoc = (collection: string, id: string, doc: KeptDoc) => {
  const key = `${collection}/${id}`;
  dropDoc(key);
  // A ceiling on what is held (about 24 MB of text): past it everything is let go and read again as asked for.
  if (keptBytes + (doc?.body.length ?? 0) > 24_000_000 || keptDocs.size > 600) {
    keptDocs.clear();
    keptBytes = 0;
  }
  keptBytes += doc?.body.length ?? 0;
  keptDocs.set(key, { at: Date.now(), doc });
};
/** The Call Sheet's documents. The owner's alone, like Sigil's: one set, no account column. */
export const callSheetStore = {
  async get(collection: string, id: string): Promise<{ body: string; version: number; updatedAt: string } | null> {
    const kept = KEPT(collection) ? keptDocs.get(`${collection}/${id}`) : undefined;
    if (kept && (collection === "candles" || Date.now() - kept.at < 60_000)) return kept.doc;
    const rows = await sql<{ body: string; version: number; updated_at: string }[]>`SELECT body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} AND id = ${id}`;
    const doc = rows[0] ? { body: rows[0].body, version: rows[0].version, updatedAt: rows[0].updated_at } : null;
    if (KEPT(collection)) keepDoc(collection, id, doc);
    return doc;
  },
  /** The posts still to be read: new, or failed. Chosen in the database, so the read ones never leave it. */
  async postsWaiting(): Promise<{ id: string; body: string }[]> {
    return sql<{ id: string; body: string }[]>`SELECT id, body FROM call_sheet_docs WHERE collection = 'posts' AND (body LIKE '%"status":"new"%' OR body LIKE '%"status":"failed"%') ORDER BY id`;
  },
  /** How many posts stand at each status, counted in the database. */
  async postCounts(): Promise<Record<string, number>> {
    const rows = await sql<{ st: string | null; n: number }[]>`SELECT substring(body from '"status":"([a-z-]+)"') AS st, count(*)::int AS n FROM call_sheet_docs WHERE collection = 'posts' GROUP BY 1`;
    const out: Record<string, number> = {};
    rows.forEach((r) => (out[r.st ?? "new"] = (out[r.st ?? "new"] ?? 0) + r.n));
    return out;
  },
  async list(collection: string, since?: string): Promise<{ id: string; body: string; version: number; updatedAt: string }[]> {
    const rows = since
      ? await sql<{ id: string; body: string; version: number; updated_at: string }[]>`SELECT id, body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} AND updated_at > ${since} ORDER BY id`
      : await sql<{ id: string; body: string; version: number; updated_at: string }[]>`SELECT id, body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, body: r.body, version: r.version, updatedAt: r.updated_at }));
  },
  async ids(collection: string): Promise<{ id: string; version: number; updatedAt: string }[]> {
    const rows = await sql<{ id: string; version: number; updated_at: string }[]>`SELECT id, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, version: r.version, updatedAt: r.updated_at }));
  },
  async set(collection: string, id: string, body: string, updatedAt: string): Promise<number> {
    const rows = await sql<{ version: number }[]>`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES (${collection}, ${id}, ${body}, 1, ${updatedAt})
      ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body, version = call_sheet_docs.version + 1, updated_at = EXCLUDED.updated_at RETURNING version`;
    bumpGen(collection);
    if (KEPT(collection)) keepDoc(collection, id, { body, version: rows[0]?.version ?? 1, updatedAt });
    return rows[0]?.version ?? 1;
  },
  async remove(collection: string, id: string): Promise<boolean> {
    const rows = await sql`DELETE FROM call_sheet_docs WHERE collection = ${collection} AND id = ${id} RETURNING id`;
    bumpGen(collection);
    dropDoc(`${collection}/${id}`);
    return rows.length > 0;
  },
  async count(): Promise<Record<string, number>> {
    const rows = await sql<{ collection: string; n: number }[]>`SELECT collection, count(*)::int AS n FROM call_sheet_docs GROUP BY collection`;
    const out: Record<string, number> = {};
    rows.forEach((r) => (out[r.collection] = r.n));
    return out;
  },
  async clear(): Promise<void> {
    await sql`TRUNCATE call_sheet_docs`;
    keptDocs.clear();
    keptBytes = 0;
    bumpGen("posts");
    bumpGen("docs");
    bumpGen("candles");
  },
};

export const astekzStore = {
  async save(day: string, at: string, body: string): Promise<void> {
    await sql`INSERT INTO astekz_snapshots (day, at, body) VALUES (${day}, ${at}, ${body}) ON CONFLICT (day) DO UPDATE SET at = EXCLUDED.at, body = EXCLUDED.body`;
  },
  async all(limit = 400): Promise<{ day: string; at: string; body: string }[]> {
    const rows = await sql<{ day: string; at: string; body: string }[]>`SELECT day, at, body FROM astekz_snapshots ORDER BY day DESC LIMIT ${limit}`;
    return rows.reverse();
  },
  async tried(at: string, error: string | null): Promise<void> {
    await sql`INSERT INTO astekz_status (id, tried_at, error) VALUES (1, ${at}, ${error}) ON CONFLICT (id) DO UPDATE SET tried_at = EXCLUDED.tried_at, error = EXCLUDED.error`;
  },
  async status(): Promise<{ triedAt: string; error: string | null } | null> {
    const rows = await sql<{ tried_at: string; error: string | null }[]>`SELECT tried_at, error FROM astekz_status WHERE id = 1`;
    return rows[0] ? { triedAt: rows[0].tried_at, error: rows[0].error } : null;
  },
  async clear(): Promise<void> {
    await sql`TRUNCATE astekz_snapshots, astekz_status`;
  },
};

export const chatStore = {
  async threads(userId: number): Promise<{ id: number; title: string; model: string | null; updatedAt: string }[]> {
    const rows = await sql<{ id: number; title: string; model: string | null; updated_at: string }[]>`
      SELECT id, title, model, updated_at FROM chat_threads WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 100`;
    return rows.map((r) => ({ id: r.id, title: r.title, model: r.model, updatedAt: r.updated_at }));
  },
  async thread(userId: number, id: number): Promise<{ id: number; title: string; model: string | null } | null> {
    const rows = await sql<{ id: number; title: string; model: string | null }[]>`SELECT id, title, model FROM chat_threads WHERE user_id = ${userId} AND id = ${id}`;
    return rows[0] ?? null;
  },
  async createThread(userId: number, title: string, model: string): Promise<number> {
    const at = new Date().toISOString();
    const rows = await sql<{ id: number }[]>`INSERT INTO chat_threads (user_id, title, model, created_at, updated_at) VALUES (${userId}, ${title}, ${model}, ${at}, ${at}) RETURNING id`;
    return rows[0].id;
  },
  async messages(threadId: number): Promise<{ role: string; content: string; meta: string | null; at: string }[]> {
    return sql<{ role: string; content: string; meta: string | null; at: string }[]>`SELECT role, content, meta, at FROM chat_messages WHERE thread_id = ${threadId} ORDER BY id`;
  },
  /** A finished turn, written whole: the question, every step the model took, the answer. */
  async append(threadId: number, model: string, rows: { role: string; content: string; meta?: string | null }[]): Promise<void> {
    if (!rows.length) return;
    const at = new Date().toISOString();
    await sql.begin(async (tx: any) => {
      await tx`INSERT INTO chat_messages ${tx(rows.map((r) => ({ thread_id: threadId, role: r.role, content: r.content, meta: r.meta ?? null, at })))}`;
      await tx`UPDATE chat_threads SET updated_at = ${at}, model = ${model} WHERE id = ${threadId}`;
    });
  },
  async notes(userId: number): Promise<string> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM chat_notes WHERE user_id = ${userId}`;
    return rows[0]?.body ?? "";
  },
  async saveNotes(userId: number, body: string): Promise<void> {
    await sql`INSERT INTO chat_notes (user_id, body) VALUES (${userId}, ${body}) ON CONFLICT (user_id) DO UPDATE SET body = EXCLUDED.body`;
  },
  async deleteThread(userId: number, id: number): Promise<boolean> {
    const rows = await sql<{ id: number }[]>`DELETE FROM chat_threads WHERE user_id = ${userId} AND id = ${id} RETURNING id`;
    if (rows.length) await sql`DELETE FROM chat_messages WHERE thread_id = ${id}`;
    return rows.length > 0;
  },
};

/** The owner's portfolio rows (server/portfolio.ts), per account. */
export const portfolioStore = {
  async addresses(userId: number): Promise<{ id: number; kind: string; address: string; label: string | null }[]> {
    return sql<{ id: number; kind: string; address: string; label: string | null }[]>`
      SELECT id, kind, address, label FROM portfolio_addresses WHERE user_id = ${userId} ORDER BY id`;
  },
  async addAddress(userId: number, kind: string, address: string, label: string | null): Promise<{ id: number } | null> {
    const at = new Date().toISOString();
    const rows = await sql<{ id: number }[]>`INSERT INTO portfolio_addresses (user_id, kind, address, label, created_at)
      VALUES (${userId}, ${kind}, ${address}, ${label}, ${at}) ON CONFLICT DO NOTHING RETURNING id`;
    return rows[0] ?? null;
  },
  async updateLabel(userId: number, id: number, label: string | null): Promise<void> {
    await sql`UPDATE portfolio_addresses SET label = ${label} WHERE user_id = ${userId} AND id = ${id}`;
  },
  async removeAddress(userId: number, id: number): Promise<void> {
    await sql`DELETE FROM portfolio_addresses WHERE user_id = ${userId} AND id = ${id}`;
  },
  async costs(userId: number): Promise<Map<string, number>> {
    const rows = await sql<{ key: string; cost: number }[]>`SELECT key, cost FROM portfolio_costs WHERE user_id = ${userId}`;
    return new Map(rows.map((r) => [r.key, r.cost]));
  },
  async setCost(userId: number, key: string, cost: number | null): Promise<void> {
    if (cost == null) await sql`DELETE FROM portfolio_costs WHERE user_id = ${userId} AND key = ${key}`;
    else await sql`INSERT INTO portfolio_costs (user_id, key, cost) VALUES (${userId}, ${key}, ${cost}) ON CONFLICT (user_id, key) DO UPDATE SET cost = EXCLUDED.cost`;
  },
  /** P&L figures the owner typed in over the source's, by key. */
  async pnls(userId: number): Promise<Map<string, number>> {
    const rows = await sql<{ key: string; pnl: number }[]>`SELECT key, pnl FROM portfolio_pnl WHERE user_id = ${userId}`;
    return new Map(rows.map((r) => [r.key, r.pnl]));
  },
  async setPnl(userId: number, key: string, pnl: number | null): Promise<void> {
    if (pnl == null) await sql`DELETE FROM portfolio_pnl WHERE user_id = ${userId} AND key = ${key}`;
    else await sql`INSERT INTO portfolio_pnl (user_id, key, pnl) VALUES (${userId}, ${key}, ${pnl}) ON CONFLICT (user_id, key) DO UPDATE SET pnl = EXCLUDED.pnl`;
  },
  /** Positions and vaults the owner chose to hide, by key. */
  async hidden(userId: number): Promise<Set<string>> {
    const rows = await sql<{ key: string }[]>`SELECT key FROM portfolio_hidden WHERE user_id = ${userId}`;
    return new Set(rows.map((r) => r.key));
  },
  async setHidden(userId: number, key: string, hidden: boolean): Promise<void> {
    if (hidden) await sql`INSERT INTO portfolio_hidden (user_id, key) VALUES (${userId}, ${key}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM portfolio_hidden WHERE user_id = ${userId} AND key = ${key}`;
  },
  async snapshot(userId: number, at: string, value: number, pnl: number, body: string | null): Promise<void> {
    await sql`INSERT INTO portfolio_snapshots (user_id, at, value, pnl, body) VALUES (${userId}, ${at}, ${value}, ${pnl}, ${body}) ON CONFLICT DO NOTHING`;
  },
  async lastSnapshotAt(userId: number): Promise<string | null> {
    const rows = await sql<{ at: string }[]>`SELECT at FROM portfolio_snapshots WHERE user_id = ${userId} ORDER BY at DESC LIMIT 1`;
    return rows[0]?.at ?? null;
  },
  /** The value over time, each point with what it was a total of (`sig`; null on rows from before that was kept). */
  async history(userId: number, since: string): Promise<{ at: string; value: number; pnl: number; sig: string | null }[]> {
    const rows = await sql<{ at: string; value: number; pnl: number; body: string | null }[]>`SELECT at, value, pnl, body FROM portfolio_snapshots WHERE user_id = ${userId} AND at >= ${since} ORDER BY at`;
    return rows.map((r) => {
      let sig: string | null = null;
      try {
        const b = r.body ? JSON.parse(r.body) : null;
        sig = typeof b?.sig === "string" ? b.sig : null;
      } catch {
        sig = null;
      }
      return { at: r.at, value: r.value, pnl: r.pnl, sig };
    });
  },
};

export const candleStore = {
  async get(key: string): Promise<{ until: number; body: string } | null> {
    const rows = await sql<{ until: string; body: string | null; body_gz: Buffer | null }[]>`SELECT until, body, body_gz FROM candle_cache WHERE key = ${key}`;
    const row = rows[0];
    return row ? { until: Number(row.until), body: unpack(row.body_gz, row.body) ?? "" } : null;
  },
  async put(key: string, until: number, body: string): Promise<void> {
    const writtenAt = new Date().toISOString();
    await sql`INSERT INTO candle_cache (key, until, body, body_gz, written_at) VALUES (${key}, ${until}, ${""}, ${pack(body)}, ${writtenAt})
      ON CONFLICT (key) DO UPDATE SET until = EXCLUDED.until, body = EXCLUDED.body, body_gz = EXCLUDED.body_gz, written_at = EXCLUDED.written_at`;
  },
  /** Rows past their time, gone. */
  /** How many windows are kept. */
  async count(): Promise<number> {
    const rows = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM candle_cache`;
    return rows[0]?.n ?? 0;
  },
  async prune(now = Date.now()): Promise<number> {
    const rows = await sql`DELETE FROM candle_cache WHERE until < ${now} RETURNING key`;
    return rows.length;
  },
};

export const catalogue = {
  async list(): Promise<BinanceSymbolRow[]> {
    return db.select().from(binanceSymbols);
  },

  /** ISO stamp of the last successful refresh, or null when never fetched. */
  async lastFetchedAt(): Promise<string | null> {
    const [row] = await db
      .select({ at: binanceSymbols.fetchedAt })
      .from(binanceSymbols)
      .orderBy(desc(binanceSymbols.fetchedAt))
      .limit(1);
    return row?.at ?? null;
  },

  async replace(
    rows: {
      symbol: string;
      market: string;
      baseAsset: string;
      quoteAsset: string;
      status: string;
    }[],
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const fetchedAt = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.delete(binanceSymbols);
      // Chunked: a few thousand pairs in one statement exceeds the parameter
      // ceiling postgres-js will build a query for.
      for (let i = 0; i < rows.length; i += 500) {
        await tx.insert(binanceSymbols).values(
          rows.slice(i, i + 500).map((r) => ({ ...r, fetchedAt })),
        );
      }
    });
    return rows.length;
  },

  /**
   * The liveness census's verdict on listing-sourced perps.
   *
   * Only ever DEMOTES: a folder that has published nothing for two weeks is
   * marked delisted, and nothing here promotes a row back. The next daily
   * refresh replaces every row anyway, and the census runs again after it.
   */
  async markDelisted(symbols: string[]): Promise<number> {
    let changed = 0;
    for (let i = 0; i < symbols.length; i += 500) {
      const done = await db
        .update(binanceSymbols)
        .set({ status: "DELISTED" })
        .where(
          and(
            eq(binanceSymbols.market, "futures"),
            inArray(binanceSymbols.symbol, symbols.slice(i, i + 500)),
          ),
        )
        .returning({ symbol: binanceSymbols.symbol });
      changed += done.length;
    }
    return changed;
  },
};

/** Hyperliquid's perp universe, cached the same way. */
export const hyperliquid = {
  async list(): Promise<
    { name: string; maxLeverage: number | null; delisted: boolean; dex: string | null }[]
  > {
    const rows = await db.select().from(hyperliquidSymbols).orderBy(hyperliquidSymbols.pos, hyperliquidSymbols.dex, hyperliquidSymbols.name);
    // Back to null at the door: '' is a storage detail forced by the key, and
    // every reader above this asks "is there a dex" rather than "is it empty".
    return rows.map((r) => ({
      name: r.name,
      maxLeverage: r.maxLeverage,
      delisted: r.delisted,
      dex: r.dex || null,
    }));
  },

  async lastFetchedAt(): Promise<string | null> {
    const [row] = await db
      .select({ at: hyperliquidSymbols.fetchedAt })
      .from(hyperliquidSymbols)
      .orderBy(desc(hyperliquidSymbols.fetchedAt))
      .limit(1);
    return row?.at ?? null;
  },

  async replace(
    perps: { name: string; maxLeverage: number | null; delisted: boolean; dex?: string | null }[],
  ): Promise<number> {
    if (perps.length === 0) return 0;
    const fetchedAt = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.delete(hyperliquidSymbols);
      for (let i = 0; i < perps.length; i += 500) {
        await tx.insert(hyperliquidSymbols).values(
          perps.slice(i, i + 500).map((p, j) => ({
            pos: i + j,
            name: p.name,
            maxLeverage: p.maxLeverage,
            delisted: p.delisted,
            dex: p.dex ?? "",
            fetchedAt,
          })),
        );
      }
    });
    return perps.length;
  },
};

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
  constructor(private readonly userId: number) {}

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

  /** Our trade ids, for the child-table lookups that fan out from a list. */
  private async myTradeIds(): Promise<number[]> {
    const rows = await db.select({ id: trades.id }).from(trades).where(this.owns(trades));
    return rows.map((r) => r.id);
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
      .where(eq(tradeMistakes.tradeId, tradeId));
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
  private async tradesWhere(where: ReturnType<typeof and>): Promise<TradeWithTags[]> {
    const rows = await db.select().from(trades).where(where).orderBy(desc(trades.entryTime));
    if (rows.length === 0) return [];
    const ids = rows.map((t) => t.id);

    // The tags, the image counts and the fills at once: three round trips for the price of one.
    const [links, counts, allFills] = await Promise.all([
      db.select().from(tradeMistakes).where(inArray(tradeMistakes.tradeId, ids)),
      // Counts only — the payloads stay in trade_images until a detail view asks.
      db
        .select({ tradeId: tradeImages.tradeId, n: sqlx<number>`count(*)::int` })
        .from(tradeImages)
        .where(inArray(tradeImages.tradeId, ids))
        .groupBy(tradeImages.tradeId),
      db.select().from(tradeFills).where(inArray(tradeFills.tradeId, ids)).orderBy(tradeFills.time),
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
    const touchesPlan = ["initialStop", "initialTarget", "entryPrice", "direction", "entryTime", "exitTime", "account", "pricePair"].some((k) => k in t);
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
      .orderBy(tradeFills.time);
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
   * How much of the database YOUR screenshots occupy. length(data) counts the
   * base64 characters, which IS the stored size for a text column — the
   * honest number to hold against Neon's free-tier 512 MB. Scoped to this
   * account: someone else's screenshots are not your storage problem.
   */
  async imageUsage(): Promise<{ images: number; bytes: number }> {
    const ids = await this.myTradeIds();
    if (ids.length === 0) return { images: 0, bytes: 0 };
    const [row] = await db
      .select({
        images: sqlx<number>`count(*)::int`,
        bytes: sqlx<number>`coalesce(sum(length(${tradeImages.data})), 0)::bigint`,
      })
      .from(tradeImages)
      .where(inArray(tradeImages.tradeId, ids));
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
