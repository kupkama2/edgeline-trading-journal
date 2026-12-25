import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * How much the screenshots take, counted in one statement.
 *
 * The count used to read every trade id of the account and send them back, one parameter each: slower with every
 * trade, and no answer at all once there were more than Postgres's 65,535 parameters. It also counted characters,
 * which reads every screenshot whole. It is one join over the stored sizes now. This holds
 * it to the old count on a journal of every kind of trade beside another account's, and to an answer on a journal
 * longer than that limit.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI");

type Storage = import("../server/storage").DatabaseStorage;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const base = { symbol: "NQ", direction: "long" as const, size: 1, sizeUnit: "base" as const, pointValue: 1, entryPrice: 100, initialStop: 90, initialTarget: 130 };
const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString();
/** A screenshot of `n` characters in all, so every one adds its own amount to the total. */
const shot = (n: number) => `data:image/png;base64,${"A".repeat(n - 22)}`;

describe.skipIf(!DB)("storage usage", () => {
  let A: Storage;
  let B: Storage;
  let Empty: Storage;
  let Long: Storage;
  let longId: number;
  const idOf = (s: Storage) => (s as any).userId as number;

  /** The count as it was made before: the account's trade ids read, then the screenshots under exactly those ids. */
  async function asBefore(s: Storage): Promise<{ images: number; bytes: number }> {
    const { sql } = await import("../server/db");
    const ids = (await sql`SELECT id FROM trades WHERE user_id = ${idOf(s)}`).map((r) => r.id as number);
    if (!ids.length) return { images: 0, bytes: 0 };
    const [row] = await sql`SELECT count(*)::int AS images, coalesce(sum(length(data)), 0)::bigint AS bytes FROM trade_images WHERE trade_id IN ${sql(ids)}`;
    return { images: row.images, bytes: Number(row.bytes) };
  }

  beforeAll(async () => {
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    const user = async (name: string) => storageFor((await accounts.create({ googleSub: `${name}-${stamp}`, email: `${name}-${stamp}@x.test` })).id);
    A = await user("usage-a");
    B = await user("usage-b");
    Empty = await user("usage-none");
    Long = await user("usage-long");
    longId = idOf(Long);

    // One of every kind, each with screenshots of its own sizes, and some trades with none.
    const kinds: any[] = [
      { status: "open" },
      { status: "pending" },
      { status: "closed", exitPrice: 110, exitTime: at(9) },
      { status: "cancelled", cancelReason: "not_filled" },
      { status: "open", paper: true },
      { status: "closed", exitPrice: 110, exitTime: at(9) },
      { status: "open" },
    ];
    const made = await A.createTrades(kinds.map((k, i) => ({ ...base, entryTime: at(i), ...k })));
    for (let i = 0; i < 5; i++) for (let k = 0; k <= i; k++) await A.addTradeImage(made[i].id, k % 2 ? "outcome" : "setup", shot(100 + 37 * i + 1000 * k));
    // A trade with screenshots, deleted: they go with it.
    const [gone] = await A.createTrades([{ ...base, entryTime: at(20), status: "closed", exitPrice: 110, exitTime: at(21) } as any]);
    await A.addTradeImage(gone.id, "setup", shot(5000));
    await A.deleteTrade(gone.id);
    // A screenshot taken off again.
    const off = await A.addTradeImage(made[6].id, "setup", shot(700));
    await A.deleteTradeImage(off!.id);

    const theirs = await B.createTrades([{ ...base, entryTime: at(0), status: "open" } as any, { ...base, entryTime: at(1), status: "closed", exitPrice: 90, exitTime: at(2) } as any]);
    await B.addTradeImage(theirs[0].id, "setup", shot(333));
    await B.addTradeImage(theirs[1].id, "setup", shot(4444));
  });

  afterAll(async () => {
    if (!DB || longId == null) return;
    const { sql } = await import("../server/db");
    await sql`DELETE FROM trade_images WHERE trade_id IN (SELECT id FROM trades WHERE user_id = ${longId})`;
    await sql`DELETE FROM trades WHERE user_id = ${longId}`;
  });

  it("is the old count, for each account alone", async () => {
    const a = await A.imageUsage();
    // 1 + 2 + 3 + 4 + 5 screenshots on the first five trades, the paper trade's among them as before.
    expect(a.images).toBe(15);
    let bytes = 0;
    for (let i = 0; i < 5; i++) for (let k = 0; k <= i; k++) bytes += 100 + 37 * i + 1000 * k;
    expect(a.bytes).toBe(bytes);
    expect(a).toEqual(await asBefore(A));

    const b = await B.imageUsage();
    expect(b).toEqual({ images: 2, bytes: 333 + 4444 });
    expect(b).toEqual(await asBefore(B));
  });

  it("counts bytes, which for a screenshot is its characters", async () => {
    const { sql } = await import("../server/db");
    // Every screenshot the app stores is a base64 data URL: plain ASCII, so as many bytes as characters.
    const [row] = await sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE length(data) = octet_length(data))::int AS same FROM trade_images i JOIN trades t ON t.id = i.trade_id WHERE t.user_id IN ${sql([idOf(A), idOf(B)])}`;
    expect(row.n).toBe(17);
    expect(row.same).toBe(17);
    // Text that is not ASCII, which no screenshot is, counts what it takes to store: "é" is two bytes.
    const [t] = await Empty.createTrades([{ ...base, entryTime: at(5), status: "open" } as any]);
    await Empty.addTradeImage(t.id, "other", "é".repeat(10));
    expect(await Empty.imageUsage()).toEqual({ images: 1, bytes: 20 });
    await Empty.deleteTrade(t.id);
  });

  it("is nothing for an account with no trades, and for trades with no screenshots", async () => {
    expect(await Empty.imageUsage()).toEqual({ images: 0, bytes: 0 });
    await Empty.createTrades([{ ...base, entryTime: at(0), status: "open" } as any]);
    expect(await Empty.imageUsage()).toEqual({ images: 0, bytes: 0 });
  });

  it("answers for a journal of more trades than a statement has parameters", async () => {
    const { sql } = await import("../server/db");
    const N = 66_000;
    await sql`INSERT INTO trades (user_id, symbol, direction, size, entry_price, entry_time, status)
      SELECT ${longId}, 'NQ', 'long', 1, 100, to_char(timestamp '2020-01-01' + g * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), 'closed' FROM generate_series(1, ${N}) g`;
    const ids = (await sql`SELECT id FROM trades WHERE user_id = ${longId} ORDER BY id`).map((r) => r.id as number);
    expect(ids.length).toBe(N);
    expect(N).toBeGreaterThan(65_535);
    // The first, the last and one in the middle have a screenshot; one has two.
    for (const [id, n] of [[ids[0], 400], [ids[N >> 1], 900], [ids[N - 1], 1500], [ids[N - 1], 2500]] as const) await Long.addTradeImage(id, "setup", shot(n));

    const started = Date.now();
    expect(await Long.imageUsage()).toEqual({ images: 4, bytes: 400 + 900 + 1500 + 2500 });
    expect(Date.now() - started).toBeLessThan(5000);
    // The old way cannot ask at all here.
    await expect(asBefore(Long)).rejects.toThrow();
    // And the others' counts are what they were.
    expect((await A.imageUsage()).images).toBe(15);
    expect((await B.imageUsage()).images).toBe(2);
  }, 60_000);
});
