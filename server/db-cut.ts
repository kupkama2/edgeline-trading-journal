/**
 * One fault of the database driver's that would end the whole server, taken out at the only place it can be reached.
 *
 * On every new connection (at start, each time one is renewed, every 30 to 60 minutes, and when one is made again
 * after the database was away) postgres.js first asks Postgres for its list of array types, and awaits the answer
 * in a function of its own that nothing waits for. A connection cut during that one question rejects there, where
 * no caller can catch it: an unhandled rejection, and Node ends the process on one. The query that was waiting for
 * the connection is rejected as well, in the ordinary way, and its caller hears of it; the driver makes the
 * connection again and asks for the list again. So nothing is left half done by letting that one rejection go.
 *
 * Every other unhandled rejection ends the process as before.
 *
 * The question itself is left on (`fetch_types`), though no query here uses an array: being the first on a
 * connection made again, it also takes up a row counter the driver does not set back after a cut in the middle
 * of an answer (tests/db-cut.test.ts).
 */
export function isTypesFetchCut(reason: unknown): boolean {
  const r = reason as { query?: unknown; name?: unknown; syscall?: unknown } | null;
  // The question is asked once connected. After a cut the driver also marks a refused reconnect with its text: that one is a caller's.
  if (r?.syscall === "connect") return false;
  // An answer from Postgres itself (no permission, say) is not a cut connection: that one still ends the server.
  return typeof r?.query === "string" && r.query.includes("pg_catalog.pg_type") && r.query.includes("typarray") && r.name !== "PostgresError";
}

export function surviveTypesFetchCut(): void {
  // The driver rejects with one and the same error whoever waits on that connection, so a caller's own query carries
  // this text too. Its own promise takes each error once; a second one with the same error is a caller's, unheard.
  const taken = new WeakSet<object>();
  process.on("unhandledRejection", (reason) => {
    if (!isTypesFetchCut(reason) || taken.has(reason as object)) throw reason;
    taken.add(reason as object);
    console.warn(`[db] a new connection was cut before it was ready: ${String((reason as Error)?.message ?? reason).slice(0, 200)}`);
  });
}
