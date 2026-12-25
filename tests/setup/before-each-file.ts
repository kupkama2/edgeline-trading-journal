import { workerDatabase } from "./worker-database";

// Runs in the worker before each test file, so the server code it imports opens this worker's own database.
if (process.env.DATABASE_URL) process.env.DATABASE_URL = workerDatabase(process.env.DATABASE_URL, process.env.VITEST_POOL_ID!);

// No test asks a real exchange: one that sets up no stand-in is refused at once, on a port nothing listens on.
// Without this, whichever file came first on an empty database downloaded Binance's pair list.
for (const name of ["BINANCE_BASE", "BINANCE_FUTURES_BASE", "BINANCE_LISTING_BASE", "BINANCE_ARCHIVE_BASE"]) process.env[name] ??= "http://127.0.0.1:9";
