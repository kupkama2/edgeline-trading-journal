/**
 * A process of its own for tests/db-cut.test.ts: what ends a process cannot be tried inside the test's.
 * `tsx db-cut-child.ts <database url> <guarded|bare> <cut|unheard|other>` prints "alive" when it is still there at the end.
 */
import postgres from "postgres";
import { SQL_OPTIONS } from "../../server/db";
import { surviveTypesFetchCut } from "../../server/db-cut";

const [url, guard, what] = process.argv.slice(2);
if (guard === "guarded") surviveTypesFetchCut();
if (what === "other") void Promise.reject(new Error("something else went wrong"));
else {
  const sql = postgres(url, { ...SQL_OPTIONS, max: 1, connect_timeout: 5 });
  // A caller that does not listen for a failure, as the server's own start: its rejection is not the driver's.
  if (what === "unheard") void sql`SELECT 1 AS one`.then(() => {});
  // The caller of the query hears of the cut in the ordinary way.
  const heard = await sql`SELECT 1 AS one`.then(() => "answered", () => "rejected");
  console.log(heard);
}
await new Promise((r) => setTimeout(r, 300));
console.log("alive");
process.exit(0);
