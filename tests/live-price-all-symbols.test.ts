import express from "express";
import { expect, it, vi } from "vitest";

/** What the price now was asked for. */
const asked = vi.hoisted(() => ({ symbols: [] as string[] }));
vi.mock("../server/call-sheet-prices", async (original) => ({
  ...(await original<typeof import("../server/call-sheet-prices")>()),
  livePrices: async (symbols: string[]) => ((asked.symbols = symbols), { at: 1, last: Object.fromEntries(symbols.map((k) => [k, 2])) }),
}));

it.skipIf(!process.env.DATABASE_URL)("every symbol the page holds gets its price now, however many there are", async () => {
  const { registerCallSheetRoutes } = await import("../server/call-sheet-api");
  const app = express();
  app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
  registerCallSheetRoutes(app);
  const server = app.listen(0);
  try {
    // As the page asks: all of them, sorted, so the ones a limit would cut off are always the same (SOL, XAU, ZEC).
    const all = [...Array.from({ length: 400 }, (_, i) => `A${i}`), "SOL", "XAU", "ZEC"].sort();
    const r = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/last?symbols=${encodeURIComponent(all.join(","))}`);
    expect(asked.symbols).toEqual(all);
    expect(Object.keys((await r.json()).last)).toHaveLength(403);
  } finally {
    server.close();
  }
});
