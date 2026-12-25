import { beforeAll, describe, expect, it } from "vitest";

/**
 * A long journal is read whole, and is the same journal.
 *
 * What hangs under the trades (their demons, their fills, how many screenshots) is read in three statements. For a
 * short journal each names the trades by id. Past a few hundred it asks for "the trades of this account" instead:
 * ten thousand ids were ten thousand parameters a statement, and Postgres takes 65,535 at most. This holds the long
 * way to the short one: every row of a long list equals the same trade read alone, and nobody else's rows are in it.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI");

type Storage = import("../server/storage").DatabaseStorage;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const base = { symbol: "NQ", direction: "long" as const, size: 1, sizeUnit: "base" as const, pointValue: 1, entryPrice: 100, initialStop: 90, initialTarget: 130, exitPrice: 110, status: "closed" as const };
const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString();
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe.skipIf(!DB)("a journal past the size where ids are listed", () => {
  let A: Storage;
  let B: Storage;
  const N = 620;

  beforeAll(async () => {
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    A = storageFor((await accounts.create({ googleSub: `long-a-${stamp}`, email: `long-a-${stamp}@x.test` })).id);
    B = storageFor((await accounts.create({ googleSub: `long-b-${stamp}`, email: `long-b-${stamp}@x.test` })).id);
    const made = await A.createTrades(Array.from({ length: N }, (_, i) => ({ ...base, entryTime: at(i), exitTime: at(i + 1) }) as any));
    const tag = await A.createMistakeTag({ name: `long demon ${stamp}` });
    const other = await A.createMistakeTag({ name: `long demon two ${stamp}` });
    // Something under some of them, nothing under most: every seventh has fills, every eleventh demons, a few a screenshot.
    for (let i = 0; i < made.length; i++) {
      const id = made[i].id;
      if (i % 7 === 0) {
        await A.addFill(id, { kind: "partial", price: 105, size: 0.25, time: at(i) });
        await A.addFill(id, { kind: "partial", price: 108, size: 0.25, time: at(i + 0.5) });
      }
      if (i % 11 === 0) await A.updateTrade(id, {}, i % 22 === 0 ? [tag.id, other.id] : [tag.id]);
      if (i % 97 === 0) await A.addTradeImage(id, "setup", PIXEL);
    }
    // Another person's journal, with the same kinds of things under it.
    const theirs = await B.createTrades(Array.from({ length: 3 }, (_, i) => ({ ...base, entryTime: at(i), exitTime: at(i + 1) }) as any));
    const theirTag = await B.createMistakeTag({ name: `their demon ${stamp}` });
    await B.addFill(theirs[0].id, { kind: "partial", price: 105, size: 0.5, time: at(0) });
    await B.updateTrade(theirs[1].id, {}, [theirTag.id]);
    await B.addTradeImage(theirs[2].id, "setup", PIXEL);
  }, 120_000);

  it("gives every trade, newest first, each equal to the trade read alone", async () => {
    const list = await A.listTrades();
    expect(list).toHaveLength(N);
    expect(list.map((t) => t.entryTime)).toEqual(list.map((t) => t.entryTime).sort().reverse());
    for (const t of list) expect(t).toEqual(await A.getTrade(t.id));
    // And there was something to get wrong.
    expect(list.filter((t) => t.fills.length === 2).length).toBe(Math.ceil(N / 7));
    expect(list.filter((t) => t.mistakeTagIds.length > 0).length).toBe(Math.ceil(N / 11));
    expect(list.filter((t) => t.mistakeTagIds.length === 2).length).toBe(Math.ceil(N / 22));
    expect(list.filter((t) => t.imageCount === 1).length).toBe(Math.ceil(N / 97));
  }, 60_000);

  it("leaves the other person's journal out, and theirs is still read as it was", async () => {
    const mine = new Set((await A.listTrades()).map((t) => t.id));
    const theirs = await B.listTrades();
    expect(theirs).toHaveLength(3);
    for (const t of theirs) {
      expect(mine.has(t.id)).toBe(false);
      expect(t).toEqual(await B.getTrade(t.id));
    }
    expect(theirs.map((t) => [t.fills.length, t.mistakeTagIds.length, t.imageCount]).sort()).toEqual([[0, 0, 1], [0, 1, 0], [1, 0, 0]]);
  });
});
