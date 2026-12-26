/** The connection to Postgres: one client for the whole server, and drizzle over it. */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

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

/*
 * Neon's pooled endpoint is PgBouncer in transaction mode, which can't hold
 * prepared statements across checkouts — hence `prepare: false`.
 *
 * `fetch_types` is left on, though no query here uses an array: see server/db-cut.ts. Off, the first query on a
 * connection made again after a cut in the middle of an answer comes back with empty places in front of its rows.
 */
export const SQL_OPTIONS = { prepare: false } as const;
export const sql = postgres(stripLibpqOnlyParams(DATABASE_URL), SQL_OPTIONS);

export const db = drizzle(sql);
