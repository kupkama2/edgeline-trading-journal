import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { workerDatabase } from "./worker-database";

/**
 * One empty database for each test worker, beside the one DATABASE_URL names,
 * so test files run in parallel and two of them never share rows. Made fresh
 * before a run and dropped after it; the named database itself is not touched.
 */
export default async function setup(project: TestProject) {
  const url = process.env.DATABASE_URL;
  if (!url) return;
  const names = Array.from({ length: project.config.maxWorkers }, (_, i) => new URL(workerDatabase(url, i + 1)).pathname.slice(1));
  const each = async (run: (sql: postgres.Sql, name: string) => Promise<unknown>) => {
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      for (const name of names) await run(sql, name);
    } finally {
      await sql.end();
    }
  };
  await each(async (sql, name) => {
    await sql`drop database if exists ${sql(name)} with (force)`;
    await sql`create database ${sql(name)}`;
  });
  return () => each((sql, name) => sql`drop database if exists ${sql(name)} with (force)`);
}
