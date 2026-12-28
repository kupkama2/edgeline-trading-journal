/**
 * A process of its own for tests/db-cut.test.ts: the work under Propr's lock, run over a wire the test cuts.
 * DATABASE_URL is the wire; `lock` is cut while it asks for the lock, `work` while the work under it goes on.
 * Prints what came of it, and "alive" when the process is still there at the end.
 */
import { surviveTypesFetchCut } from "../../server/db-cut";
import { alone } from "../../server/propr-live";
import { sql } from "../../server/db";

surviveTypesFetchCut();
await sql`SELECT 1`;
const work = alone(async () => {
  // The test cuts the wire that carries this.
  if (process.argv[2] === "work") await sql`SELECT 'cut every wire'`.catch(() => undefined);
  await new Promise((r) => setTimeout(r, 200));
  return "done";
});
console.log(await work.then((x) => `ended: ${x}`, () => "rejected"));
await new Promise((r) => setTimeout(r, 500));
console.log("alive");
process.exit(0);
