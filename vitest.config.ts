import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Separate from vite.config on purpose: that file's root is client/ (it builds
 * the SPA), while the tests live at the repo root and exercise shared/ — the
 * pure arithmetic both client and server import. Without this override vitest
 * inherits the client root and finds nothing.
 */
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Files run in parallel, each worker on a database of its own (tests/setup), so two of them
    // never interleave inside the same one and blame each other for the result.
    maxWorkers: os.availableParallelism(),
    globalSetup: ["tests/setup/databases.ts"],
    setupFiles: ["tests/setup/use-worker-database.ts"],
    // The fakes stand in for the venue: no need to pace requests to them like the real one.
    env: { HL_WEIGHT_PER_MIN: "1000000", HL_RETRY_WAITS: "10,10", HL_BACKOFF_MS: "50" },
  },
  // server/ imports through the same aliases the app uses, so the isolation
  // tests can only load it if vitest resolves them too.
  resolve: {
    alias: {
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@": path.resolve(import.meta.dirname, "client", "src"),
    },
  },
});
