/** The schema script, and the hash of its text that says whether a database has had this version of it (server/storage.ts runs it). */
import { createHash } from "node:crypto";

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
ALTER TABLE trades ADD COLUMN IF NOT EXISTS order_story TEXT;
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
-- Keys that belong to the server, not to one account: sealed (server/secrets.ts), and in no list a task can read.
CREATE TABLE IF NOT EXISTS server_secrets (
  name TEXT PRIMARY KEY,
  sealed TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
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
-- Whose price it watches: every alert was a Hyperliquid market's before the Terminal's other charts had them.
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS feed TEXT NOT NULL DEFAULT 'hyperliquid';
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS seen_to TEXT;
ALTER TABLE price_alerts ADD COLUMN IF NOT EXISTS seen_ex DOUBLE PRECISION;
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
-- The setup watchlist (shared/setup-watch.ts): a limit not placed, watched, and what it would have paid.
CREATE TABLE IF NOT EXISTS setup_watches (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  coin TEXT NOT NULL,
  params TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'live',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  ended_at TEXT
);
ALTER TABLE setup_watches ADD COLUMN IF NOT EXISTS ended_at TEXT;
CREATE INDEX IF NOT EXISTS setup_watches_user ON setup_watches (user_id, status);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS paused_at TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS set_id TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS pair_id TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS terminal TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS paper BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS gate TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_context TEXT;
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
-- Private receipts kept outside the global Call Sheet documents and sync paths.
CREATE TABLE IF NOT EXISTS call_venue_links (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  origin TEXT NOT NULL,
  receipt TEXT NOT NULL,
  manual_trade INTEGER REFERENCES trades(id) ON DELETE CASCADE,
  UNIQUE (user_id, manual_trade)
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
-- Private intake history, outside the mutable Call Sheet and its export/sync paths.
CREATE TABLE IF NOT EXISTS intake_evidence (
  post_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  body TEXT NOT NULL,
  PRIMARY KEY (post_id, event_key)
);
-- A reserved request survives a crash or redeploy. An uncertain outcome
-- must never be resubmitted by either the manual or background reader.
CREATE TABLE IF NOT EXISTS intake_comparisons (
  post_id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 100),
  origin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  result TEXT,
  UNIQUE (day,slot)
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
-- A trial journal: the wallet it was read from, and when it is deleted unless its visitor signs up.
ALTER TABLE users ADD COLUMN IF NOT EXISTS guest_wallet TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS guest_until TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS guest_synced_at TEXT;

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
