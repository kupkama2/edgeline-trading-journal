import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";

/**
 * The schema script runs when it has changed and not otherwise.
 *
 * It is a few hundred statements, each safe to run again, and it used to
 * run in full on every start. Its version is a hash of its own text, kept
 * in the database: a start that finds the same version skips the script,
 * and one that finds none, another, or is told to, runs all of it.
 */
const DB = process.env.DATABASE_URL;
/** The test's own line to the database: the server keeps its client to itself. */
let own: ReturnType<typeof postgres> | null = null;
const pg = () => (own ??= postgres(DB!, { prepare: false, max: 1 }));

describe.skipIf(!DB)("the schema script", () => {
  afterAll(async () => void (await own?.end()));
  // The whole schema script runs here more than once: on a busy machine that is longer than the default five seconds.
  it("is skipped on a database already at its version, and run on one that is not", async () => {
    const storage = await import("../server/storage");
    const sql = pg();
    // Whatever state an earlier file left: bring it to this version.
    await storage.initSchema();
    const [{ version }] = await sql<{ version: string }[]>`SELECT version FROM schema_version WHERE id = 1`;
    expect(version).toBe(storage.SCHEMA_VERSION);

    await storage.initSchema();
    expect(storage.schemaRan).toBe(false);

    // Another version on record, as after a deploy that changed the script: all of it runs, and the stamp follows.
    await sql`UPDATE schema_version SET version = 'an-older-script' WHERE id = 1`;
    await storage.initSchema();
    expect(storage.schemaRan).toBe(true);
    expect((await sql<{ version: string }[]>`SELECT version FROM schema_version WHERE id = 1`)[0].version).toBe(storage.SCHEMA_VERSION);

    // No version at all, as on a database from before this: the same.
    await sql`DELETE FROM schema_version`;
    await storage.initSchema();
    expect(storage.schemaRan).toBe(true);
    await storage.initSchema();
    expect(storage.schemaRan).toBe(false);
  }, 60_000);

  it("runs regardless when asked to", async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    process.env.SCHEMA_FORCE = "1";
    try {
      await storage.initSchema();
      expect(storage.schemaRan).toBe(true);
    } finally {
      delete process.env.SCHEMA_FORCE;
    }
  }, 60_000);

  it("puts back what the script makes when it does run", async () => {
    const storage = await import("../server/storage");
    const sql = pg();
    await storage.initSchema();
    await sql`DROP INDEX IF EXISTS trade_mistakes_trade_id`;
    // At the same version the script is not run, so the index stays gone: which is what SCHEMA_FORCE is for.
    await storage.initSchema();
    const has = async () => (await sql`SELECT 1 FROM pg_indexes WHERE indexname = 'trade_mistakes_trade_id'`).length;
    expect(await has()).toBe(0);
    process.env.SCHEMA_FORCE = "1";
    try {
      await storage.initSchema();
    } finally {
      delete process.env.SCHEMA_FORCE;
    }
    expect(await has()).toBe(1);
  }, 60_000);
});
