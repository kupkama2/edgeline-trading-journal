import { workerDatabase } from "./worker-database";

// Runs in the worker before each test file, so the server code it imports opens this worker's own database.
if (process.env.DATABASE_URL) process.env.DATABASE_URL = workerDatabase(process.env.DATABASE_URL, process.env.VITEST_POOL_ID!);
