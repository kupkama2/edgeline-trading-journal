import { beforeAll, describe, expect, it, vi } from "vitest";
import { tookIt } from "../shared/setup-watch";

/**
 * A few trades asked for as a few trades.
 *
 * Five places read the whole journal and kept a handful of it: the Telegram bot (what is on and waiting), the
 * debrief (the day's trades, by id), the setup watch (did he take it), the chat's `trades` tool asked for what is
 * open, and the entry-type backfill (the trades with no way in recorded). Each now asks the database for those rows.
 * This holds every one of them to the whole read followed by the filter it replaced: the same trades, whole, in the
 * same order, on a journal with every kind of trade in it and somebody else's journal beside it.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI");

type Storage = import("../server/storage").DatabaseStorage;
type T = Awaited<ReturnType<Storage["listTrades"]>>[number];
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
// Every trade its own minute, so "newest entry first" is one order and not a tie the database may break either way.
const at = (i: number) => new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString();
const base = { direction: "long" as const, size: 1, sizeUnit: "base" as const, pointValue: 1, entryPrice: 100, initialStop: 90, initialTarget: 130, account: "Main" };

/** One of every kind, twice over (long and short, two markets), `from` minutes in. */
function kinds(from: number): any[] {
  const out: any[] = [];
  let i = from;
  for (const symbol of ["BTC", "ETH"])
    for (const direction of ["long", "short"] as const) {
      const one = (more: Record<string, unknown>) => out.push({ ...base, symbol, direction, entryTime: at(i++), ...more });
      one({ status: "open", entryType: "limit" });
      one({ status: "open" });
      one({ status: "pending" });
      one({ status: "pending", entryType: "limit" });
      one({ status: "closed", exitPrice: 110, exitTime: at(i + 30), entryType: "market", notes: "A note." });
      one({ status: "closed", exitPrice: 95, exitTime: at(i + 30) });
      one({ status: "cancelled", cancelReason: "not_filled" });
      one({ status: "cancelled", cancelReason: "never_placed", entryType: "limit" });
      one({ status: "open", paper: true });
      one({ status: "pending", paper: true });
      one({ status: "closed", exitPrice: 110, exitTime: at(i + 30), paper: true });
    }
  return out;
}

describe.skipIf(!DB)("a narrow read is the whole read, filtered", () => {
  let A: Storage;
  let B: Storage;
  let Empty: Storage;
  /** A's journal, read whole: what every narrow read is held to. */
  let whole: T[];
  let theirs: T[];
  let deleted: number[];

  beforeAll(async () => {
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    const user = async (name: string) => storageFor((await accounts.create({ googleSub: `${name}-${stamp}`, email: `${name}-${stamp}@x.test` })).id);
    A = await user("small-a");
    B = await user("small-b");
    Empty = await user("small-none");

    const made = await A.createTrades(kinds(0));
    const tag = await A.createMistakeTag({ name: `small demon ${stamp}` });
    // Something under some of them: the narrow read has to bring the fills, the demons and the screenshot count too.
    for (let i = 0; i < made.length; i++) {
      if (i % 3 === 0) await A.addFill(made[i].id, { kind: "partial", price: 105, size: 0.25, time: at(i + 1) });
      if (i % 4 === 0) await A.updateTrade(made[i].id, {}, [tag.id]);
      if (i % 5 === 0) await A.addTradeImage(made[i].id, "setup", PIXEL);
    }
    // And one of every kind made and deleted again.
    const gone = await A.createTrades(kinds(500));
    for (const t of gone) await A.deleteTrade(t.id);
    deleted = gone.map((t) => t.id);

    // Somebody else's journal: the same kinds at the same times, with things under them.
    const other = await B.createTrades(kinds(0));
    await B.addFill(other[0].id, { kind: "partial", price: 105, size: 0.5, time: at(1) });
    await B.addTradeImage(other[1].id, "setup", PIXEL);

    whole = await A.listTrades();
    theirs = await B.listTrades();
  });

  it("the journal under test has every kind in it", async () => {
    const all = await A.listTrades(true);
    for (const status of ["open", "pending", "closed", "cancelled"]) expect(whole.some((t) => t.status === status)).toBe(true);
    expect(all.some((t) => t.paper)).toBe(true);
    expect(whole.some((t) => t.paper)).toBe(false);
    expect(whole.some((t) => t.fills.length) && whole.some((t) => t.mistakeTagIds.length) && whole.some((t) => t.imageCount)).toBe(true);
    expect(all.some((t) => deleted.includes(t.id))).toBe(false);
    expect(theirs.length).toBe(whole.length);
    expect(theirs.some((t) => whole.some((w) => w.id === t.id))).toBe(false);
  });

  it("the Telegram bot: what is on and what is waiting", async () => {
    // As server/telegram-bot.ts read it before: the journal, no paper, split by status.
    const before = whole.filter((t) => !t.paper);
    const now = await A.listOnOrWaiting();
    expect(now.filter((t) => t.status === "open")).toEqual(before.filter((t) => t.status === "open"));
    expect(now.filter((t) => t.status === "pending")).toEqual(before.filter((t) => t.status === "pending"));
    expect(now).toEqual(before.filter((t) => t.status === "open" || t.status === "pending"));
    expect(now.length).toBe(16);
    expect(await Empty.listOnOrWaiting()).toEqual([]);
  });

  it("the debrief: the day's trades by id, and nobody else's", async () => {
    const before = (ids: number[]) => {
      const want = new Set(ids);
      return whole.filter((t) => want.has(t.id)).sort((a, b) => a.entryTime.localeCompare(b.entryTime));
    };
    const now = async (ids: number[]) => (await A.listTradesByIds(ids)).sort((a, b) => a.entryTime.localeCompare(b.entryTime));
    const paper = (await A.listTrades(true)).filter((t) => t.paper).map((t) => t.id);
    const asks = [
      whole.map((t) => t.id),
      whole.filter((_, i) => i % 3 === 0).map((t) => t.id),
      [whole[5].id, whole[5].id, whole[2].id],
      // Ids that are not his journal's: another account's, a paper trade's, a deleted trade's, none at all.
      [whole[0].id, ...theirs.map((t) => t.id), ...paper, ...deleted, 2_000_000_000, -1],
      theirs.map((t) => t.id),
      [],
    ];
    for (const ids of asks) expect(await now(ids)).toEqual(before(ids));
    expect(await now(asks[3])).toEqual([whole[0]]);
    // Unsorted too: the rows come in the journal's order.
    expect(await A.listTradesByIds(asks[1])).toEqual(whole.filter((t) => asks[1].includes(t.id)));
  });

  it("the setup watch: whether he took it", async () => {
    const mine = { long: await A.entriesOf("long"), short: await A.entriesOf("short") };
    // The rows are the journal's trades of that direction, with the six fields the question reads.
    const six = (t: T) => ({ symbol: t.symbol, direction: t.direction, entryPrice: t.entryPrice, entryTime: t.entryTime, status: t.status, cancelReason: t.cancelReason });
    const byTime = (a: { entryTime: string }, b: { entryTime: string }) => a.entryTime.localeCompare(b.entryTime);
    for (const d of ["long", "short"] as const) expect([...mine[d]].sort(byTime)).toEqual(whole.filter((t) => t.direction === d).map(six).sort(byTime));
    expect(await Empty.entriesOf("long")).toEqual([]);

    // And the answer is the same for watches of every sort: each market, each way, windows around each kind of trade.
    let yes = 0;
    let no = 0;
    const t0 = Date.parse(at(0));
    for (const coin of ["BTC", "ETH", "xyz:BTC", "SOL"])
      for (const long of [true, false])
        for (const entry of [100, 108, 111, 500])
          for (let m = -5; m < 60; m++)
            for (const span of [0, 60_000, 3_600_000]) {
              const w = { coin, long, entry, stop: entry - 10, from: t0 + m * 60_000, touchedAt: t0 + m * 60_000 + span - 2 * 3_600_000 };
              const before = tookIt(whole as any, w);
              expect(tookIt(mine[long ? "long" : "short"], w)).toBe(before);
              if (before) yes++;
              else no++;
            }
    expect(yes).toBeGreaterThan(50);
    expect(no).toBeGreaterThan(50);
  });

  it("the chat's trades tool, asked for what is open", async () => {
    const { CHAT_TOOLS } = await import("../server/chat");
    const { DatabaseStorage } = await import("../server/storage");
    const tool = CHAT_TOOLS.find((t) => t.name === "trades")!;
    const userId = (A as any).userId as number;
    for (const input of [{ status: "open" }, { status: "open", symbol: "btc" }, { status: "open", limit: 2 }, { status: "open", since: at(3).slice(0, 10) }, { status: "open", until: "2020-01-01" }] as any[]) {
      const now = await tool.run(userId, input);
      // As it was: the whole journal read, then the tool's own filter for "open".
      const spy = vi.spyOn(DatabaseStorage.prototype, "listOpenTrades").mockImplementation(function (this: Storage) {
        return this.listTrades();
      });
      const before = await tool.run(userId, input);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      expect(now).toEqual(before);
    }
    const open = (await tool.run(userId, { status: "open" } as any)) as { matching: number; trades: { id: number }[] };
    expect(open.matching).toBe(8);
    expect(open.trades.map((t) => t.id).sort()).toEqual(whole.filter((t) => t.status === "open").map((t) => t.id).sort());
  });

  it("the entry-type backfill: the trades with no way in recorded", async () => {
    // As server/entry-backfill.ts chose them before, and still does from the narrower read.
    const todo = (list: T[]) => list.filter((t) => t.entryType == null && !t.paper && t.status !== "cancelled" && t.status !== "pending");
    const now = await A.listTradesWithoutEntryType();
    expect(todo(now)).toEqual(todo(whole));
    expect(todo(now).length).toBe(8);
    expect(now).toEqual(whole.filter((t) => t.entryType == null));
    expect(await Empty.listTradesWithoutEntryType()).toEqual([]);
  });

  it("no narrow read gives a row of the other account, a paper trade or a deleted one", async () => {
    const ok = new Set(whole.map((t) => t.id));
    const lists = [await A.listOnOrWaiting(), await A.listTradesByIds([...whole, ...theirs].map((t) => t.id).concat(deleted)), await A.listTradesWithoutEntryType()];
    for (const list of lists) for (const t of list) expect(ok.has(t.id)).toBe(true);
    expect((await A.entriesOf("long")).length + (await A.entriesOf("short")).length).toBe(whole.length);
  });
});
