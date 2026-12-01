import { describe, expect, it } from "vitest";

/**
 * "Trade Not In Plan" was the tilt verdict recorded as a demon. On boot the
 * tick moves onto the trade's tilt flag and the tag goes — under both names
 * it ever had — and the taxonomy sync must not bring it back.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) {
  throw new Error("DATABASE_URL is required in CI — the migration test must run");
}
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

const baseTrade = {
  symbol: "NQ",
  direction: "long" as const,
  size: 1,
  sizeUnit: "base" as const,
  pointValue: 1,
  entryPrice: 100,
  initialStop: 90,
  initialTarget: 130,
  entryTime: "2026-08-03T09:30:00.000Z",
  exitPrice: 95,
  exitTime: "2026-08-03T10:30:00.000Z",
  status: "closed" as const,
};

describe.skipIf(!DB)("the tilt verdict leaves the demon list", () => {
  // Each case runs the whole schema twice against a live Postgres; the time that takes is not what is under test.
  it("copies every tick onto the trade, removes the tag, and stays gone after seeding", { timeout: 60_000 }, async () => {
    const { initSchema, accounts, db, storageFor } = await import("../server/storage");
    const { mistakeTags, tradeMistakes, trades } = await import("../shared/schema");
    await initSchema();

    const user = await accounts.create({ googleSub: `tilt-${stamp}`, email: `tilt-${stamp}@x.test` });
    const tag = async (name: string) =>
      (
        await db
          .insert(mistakeTags)
          .values({ name, sortOrder: 50, color: "red", userId: user.id } as any)
          .returning()
      )[0];
    const canonical = await tag("Trade Not In Plan");
    const legacy = await tag("Trade Not In Trading Plan");
    const row = async () =>
      (await db.insert(trades).values({ ...baseTrade, userId: user.id } as any).returning())[0];
    const ticked = await row();
    const tickedLegacy = await row();
    const clean = await row();
    await db.insert(tradeMistakes).values([
      { tradeId: ticked.id, mistakeTagId: canonical.id },
      { tradeId: tickedLegacy.id, mistakeTagId: legacy.id },
    ] as any);

    await initSchema({ force: true });
    await storageFor(user.id).seedDemons();

    const byId = new Map((await storageFor(user.id).listTrades()).map((t) => [t.id, t]));
    expect(byId.get(ticked.id)?.tilt).toBe(true);
    expect(byId.get(tickedLegacy.id)?.tilt).toBe(true);
    expect(byId.get(clean.id)?.tilt).toBe(false);
    // The tick itself is gone with the tag: nothing counts it twice.
    expect(byId.get(ticked.id)?.mistakeTagIds).toEqual([]);

    const names = (await storageFor(user.id).listMistakeTags()).map((t) => t.name);
    expect(names).not.toContain("Trade Not In Plan");
    expect(names).not.toContain("Trade Not In Trading Plan");
  });
});

describe.skipIf(!DB)("a scalp that already carries prices", () => {
  /*
   * Promotion used to run on boot as well as in the route. It no longer does,
   * and that is the point of this test now: a trade can be marked a scalp BY
   * HAND after it has prices, and a boot-time sweep cannot tell that row apart
   * from the ones the sweep was written to repair. Left in, it would undo the
   * mark on every restart — a button that works until the server bounces.
   *
   * The rule still runs where it can see whose doing the flag was: the PATCH
   * route, via promoteScalp (shared/schema.ts).
   */
  it("is left exactly as stored, because the boot sweep has been retired", { timeout: 60_000 }, async () => {
    const { initSchema, accounts, db, storageFor } = await import("../server/storage");
    const { trades } = await import("../shared/schema");
    await initSchema();
    const user = await accounts.create({ googleSub: `promo-${stamp}`, email: `promo-${stamp}@x.test` });

    const row = async (over: Record<string, unknown>) =>
      (
        await db
          .insert(trades)
          .values({ ...baseTrade, userId: user.id, scalp: true, netPnl: -2, riskAmount: 80, netMfe: 1421.89, ...over } as any)
          .returning()
      )[0];
    // One with the full set of prices, one still only a result.
    const priced = await row({ entryPrice: 1458.88, initialStop: 1447.98, initialTarget: 1525.63, exitPrice: 1460 });
    const bare = await row({ entryPrice: 0, initialStop: null, initialTarget: null, exitPrice: null, exitTime: null });

    await initSchema({ force: true });

    const byId = new Map((await storageFor(user.id).listTrades()).map((t) => [t.id, t]));
    // Untouched, both of them — a restart is not an opinion about a trade.
    expect(byId.get(priced.id)).toMatchObject({ scalp: true, netPnl: -2, riskAmount: 80 });
    expect(byId.get(bare.id)).toMatchObject({ scalp: true, netPnl: -2, riskAmount: 80 });
  });
});
