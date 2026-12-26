import express from "express";
import { expect, it, vi } from "vitest";
import { PILOT_VERSION } from "@shared/pilot";

/** How many markets were being read at once, at most. */
const reads = vi.hoisted(() => ({ on: 0, most: 0 }));
vi.mock("../server/call-sheet-prices", async (original) => ({
  ...(await original<typeof import("../server/call-sheet-prices")>()),
  keptCandles: async (symbol: string) => {
    reads.most = Math.max(reads.most, ++reads.on);
    await new Promise((r) => setTimeout(r, 20));
    reads.on--;
    if (symbol === "BAD") throw new Error("the venue did not answer");
    return { doc: symbol === "NONE" ? null : { c: symbol === "EMPTY" ? [] : [1, symbol.length] }, error: null };
  },
}));

it.skipIf(!process.env.DATABASE_URL)("the pilot's page reads where its markets trade side by side, and one that cannot be read leaves the others", async () => {
  const { callSheetStore, initSchema } = await import("../server/storage");
  const { registerPilotRoutes } = await import("../server/pilot");
  await initSchema();
  const at = (instrument: string, state = "open") => ({ instrument, state });
  const positions = ["BTC", "BAD", "NONE", "EMPTY", "GOLD", "BTC"].map((k) => at(k)).concat(at("DONE", "done"));
  await callSheetStore.set("meta", "pilot", JSON.stringify({ v: PILOT_VERSION, start: 1, from: 1, positions }), new Date().toISOString());
  const app = express();
  registerPilotRoutes(app);
  const server = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/pilot`);
    expect((await r.json()).marks).toEqual({ BTC: 3, GOLD: 4 });
    expect(reads.most).toBe(5);
  } finally {
    server.close();
    await callSheetStore.remove("meta", "pilot");
  }
});
