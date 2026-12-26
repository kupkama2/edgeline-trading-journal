import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { positionLedger } from "../shared/fills";

/**
 * A long journal is read whole, and is the same journal.
 *
 * What hangs under the trades (their demons, their fills, how many screenshots) is read in three statements. For a
 * short journal each names the trades one parameter an id. Past a few hundred the ids go as one parameter: ten
 * thousand ids were ten thousand parameters a statement, and Postgres takes 65,535 at most. This holds the long way
 * to the short one: every row of a long list equals the same trade read alone, fills of the same moment come in the
 * order they were added whichever way they are read, and nobody else's rows are in it.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI");

type Storage = import("../server/storage").DatabaseStorage;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const base = { symbol: "NQ", direction: "long" as const, size: 1, sizeUnit: "base" as const, pointValue: 1, entryPrice: 100, initialStop: 90, initialTarget: 130, exitPrice: 110, status: "closed" as const };
const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString();
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** Every statement sent outside a transaction while `read` runs: its text and how many parameters it carried. */
async function statementsOf<T>(read: () => Promise<T>): Promise<{ got: T; sent: { text: string; params: number }[] }> {
  const { sql } = await import("../server/db");
  const sent: { text: string; params: number }[] = [];
  const real = sql.unsafe.bind(sql);
  const spy = vi.spyOn(sql, "unsafe").mockImplementation(((text: string, params?: unknown[], ...rest: unknown[]) => {
    sent.push({ text, params: params?.length ?? 0 });
    return (real as any)(text, params, ...rest);
  }) as any);
  try {
    return { got: await read(), sent };
  } finally {
    spy.mockRestore();
  }
}

/** The statements that read what hangs under trades, not the trades themselves. */
const under = (sent: { text: string; params: number }[]) => sent.filter((q) => /from "trade_(mistakes|images|fills)"/.test(q.text));

/** A trade with an add and a partial at the very moment of entry: which came first decides what the partial banked. */
async function sameMoment(S: Storage, tradeId: number, first: "add" | "partial", time: string, spare: number): Promise<void> {
  const fills = { add: { kind: "add", price: 120, size: 1, time }, partial: { kind: "partial", price: 110, size: 1, time } };
  const a = await S.addFill(tradeId, fills[first]);
  await S.addFill(tradeId, fills[first === "add" ? "partial" : "add"]);
  // The first one moved to a spare trade and back, so it lies last in the table and in its index: only the order asked for keeps it first.
  const { sql } = await import("../server/db");
  await sql`UPDATE trade_fills SET trade_id = ${spare} WHERE id = ${a!.id}`;
  await sql`UPDATE trade_fills SET trade_id = ${tradeId} WHERE id = ${a!.id}`;
}

describe.skipIf(!DB)("a journal past the size where ids are listed", () => {
  let A: Storage;
  let B: Storage;
  const N = 620;
  /** In the long journal: the trades whose add came before the partial of the same moment, and the other way round. */
  let addFirst: number;
  let partialFirst: number;

  afterEach(() => vi.restoreAllMocks());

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
    addFirst = made[1].id;
    partialFirst = made[2].id;
    await sameMoment(A, addFirst, "add", at(1), made[3].id);
    await sameMoment(A, partialFirst, "partial", at(2), made[3].id);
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
    expect(list.filter((t) => t.fills.length === 2).length).toBe(Math.ceil(N / 7) + 2);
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
  it("asks for what hangs under a long journal with the ids as one parameter, and under a short one with one each", async () => {
    const long = await statementsOf(() => A.listTrades());
    expect(long.got).toHaveLength(N);
    expect(under(long.sent)).toHaveLength(3);
    for (const q of under(long.sent)) {
      expect(q.params).toBe(1);
      // By the ids of the rows just read, not by asking for the trades again: a trade that changed meanwhile keeps its fills.
      expect(q.text).not.toContain('"trades"');
    }
    const short = await statementsOf(() => B.listTrades());
    expect(under(short.sent).map((q) => q.params)).toEqual([3, 3, 3]);
  });

  it("gives fills of the same moment in the order they were added, the same in a long journal, a short one and alone", async () => {
    // The same two trades in a short journal, written the same way.
    const { accounts, storageFor } = await import("../server/storage");
    const C = storageFor((await accounts.create({ googleSub: `long-c-${stamp}`, email: `long-c-${stamp}@x.test` })).id);
    const [c1, c2, spare] = await C.createTrades([1, 2, 3].map((i) => ({ ...base, entryTime: at(i), exitTime: at(i + 1) }) as any));
    await sameMoment(C, c1.id, "add", at(1), spare.id);
    await sameMoment(C, c2.id, "partial", at(2), spare.id);

    const long = new Map((await A.listTrades()).map((t) => [t.id, t]));
    const short = new Map((await C.listTrades()).map((t) => [t.id, t]));
    const shape = (t: { fills: { kind: string; price: number; size: number; time: string }[] }) => t.fills.map((f) => [f.kind, f.price, f.size, f.time]);
    for (const [longId, shortId, kinds, banked, avg] of [
      // Added first: the average is 110 by the time the partial sells at 110. Sold first: 10 banked off the 100 entry.
      [addFirst, c1.id, ["add", "partial"], 0, 110],
      [partialFirst, c2.id, ["partial", "add"], 10, 120],
    ] as const) {
      const reads = [long.get(longId)!, (await A.getTrade(longId))!, short.get(shortId)!, (await C.getTrade(shortId))!];
      for (const t of reads) {
        expect(t.fills.map((f) => f.kind)).toEqual(kinds);
        expect(t.fills.map((f) => f.id)).toEqual(t.fills.map((f) => f.id).sort((a, b) => a - b));
        expect(shape(t)).toEqual(shape(reads[0]));
        expect(positionLedger(t).realizedPnL).toBe(banked);
        expect(positionLedger(t).avgEntry).toBe(avg);
      }
    }
  });
});

describe.skipIf(!DB)("a journal with more trades than a statement takes parameters", () => {
  const N = 66_000;

  it("is read whole, and no statement carries a parameter for every trade", async () => {
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    const { sql } = await import("../server/db");
    await initSchema();
    const H = storageFor((await accounts.create({ googleSub: `huge-${stamp}`, email: `huge-${stamp}@x.test` })).id);
    const [seed] = await H.createTrades([{ ...base, entryTime: at(0), exitTime: at(1) } as any]);
    // The one trade copied in the database: writing 66,000 through the form's path is the slow part, not the read.
    const cols = (await sql<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trades' AND column_name <> 'id'`).map((c) => c.column_name);
    await sql`INSERT INTO trades (${sql(cols)}) SELECT ${sql(cols)} FROM trades, generate_series(2, ${N}::int) WHERE id = ${seed.id}`;
    const [first, last] = await sql<{ id: number }[]>`(SELECT id FROM trades WHERE user_id = ${seed.userId} ORDER BY id LIMIT 1) UNION ALL (SELECT id FROM trades WHERE user_id = ${seed.userId} ORDER BY id DESC LIMIT 1)`;
    await H.addFill(first.id, { kind: "partial", price: 105, size: 0.25, time: at(0) });
    await H.addFill(last.id, { kind: "partial", price: 108, size: 0.5, time: at(0) });

    const { got, sent } = await statementsOf(() => H.listTrades());
    expect(got).toHaveLength(N);
    expect(Math.max(...sent.map((q) => q.params))).toBeLessThan(10);
    const byId = new Map(got.map((t) => [t.id, t]));
    expect(byId.get(first.id)!.fills.map((f) => f.price)).toEqual([105]);
    expect(byId.get(last.id)!.fills.map((f) => f.price)).toEqual([108]);
    expect(got.filter((t) => t.fills.length > 0)).toHaveLength(2);
  }, 120_000);
});
