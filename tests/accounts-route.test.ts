import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Board } from "@shared/accounts";

describe.skipIf(!process.env.DATABASE_URL)("the accounts' board, as the page asks for it", () => {
  let route: typeof import("../server/accounts");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  let ref = "";
  let clean = async () => {};
  const NAME = `Wallet ${Date.now()}`;
  let userId: number | undefined;
  const ask = async (fn: (req: never, res: never) => Promise<unknown>, body?: unknown) => {
    const out = { status: 200, body: null as unknown };
    const res = { set: () => res, status: (s: number) => ((out.status = s), res), json: (b: unknown) => ((out.body = b), res) };
    await fn({ body, userId } as never, res as never);
    return out;
  };
  const board = async () => (await ask(route.accountsRoute)).body as Board;
  const put = (body: unknown) => ask(route.sameTradeRoute, body);

  beforeAll(async () => {
    const s = await import("../server/storage");
    await s.initSchema();
    store = s.callSheetStore;
    await store.clear();
    const owner = (await s.accounts.owner()) ?? (await s.accounts.create({ googleSub: NAME, email: "board@x.test", isOwner: true }));
    const mine = s.storageFor(owner.id);
    await mine.upsertAccountSettings({ name: NAME, feeMode: "taker", makerFee: 0, takerFee: 0, wallet: `0x${"ab".repeat(20)}` } as never);
    const now = Date.now();
    const at = new Date(now - 60_000).toISOString();
    const log = (x: object) => mine.createTrade({ symbol: "ABC", direction: "long", size: 4, sizeUnit: "base", entryPrice: 100.2, initialStop: 95, initialTarget: 115, entryTime: at, status: "open", account: NAME, ...x } as never);
    const [a, ...rest] = [await log({}), await log({ account: "Demo" }), await log({ symbol: "XYZ" }), await log({ symbol: "XYZ", status: "pending", entryPrice: 90, initialStop: 80, initialTarget: 120 })];
    ref = `journal:${a.id}`;
    await store.set("trades", "c1", JSON.stringify({ id: "c1", source: "coach-a", instrument: "ABC", status: "open", side: "long", entry: 100, stop: 95, target: 115, postedAt: at }), at);
    // Written by hand or by a task gone wrong: neither may take the page down.
    await store.set("trades", "odd1", JSON.stringify({ id: "odd1", source: "coach-a", status: "open", side: "long", entry: 100, stop: 95, postedAt: at }), at);
    await store.set("trades", "odd2", "null", at);
    await store.set("meta", "proprLive", JSON.stringify({
      on: true, account: "a", size: 25_000, from: 0, decisions: [], positions: [{ id: "p", coin: "ABC", side: "long", mark: 102, pnl: 40, qty: 20 }],
      trades: [{ id: "me:1", source: "you", instrument: "ABC", state: "open", positionId: "p", filledAt: now - 90_000, at: now - 90_000, posted: now - 90_000, fill: 100, qty: 20, stop: 95, plan: { entry: 100, stop: 95 }, ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 103 }, took: [], sends: [], n: 0, leverage: 2 }],
    }), at);
    route = await import("../server/accounts");
    clean = async () => {
      const { trades, accountSettings } = await import("../shared/schema");
      const { eq, inArray } = await import("drizzle-orm");
      await s.db.delete(trades).where(inArray(trades.id, [a.id, ...rest.map((t) => t.id)]));
      await s.db.delete(accountSettings).where(eq(accountSettings.name, NAME));
      await store.clear();
    };
  });
  afterAll(() => clean());

  it("puts what the owner sent by hand to two accounts with the coach's call", async () => {
    const b = await board();
    expect(b.rows.map((r) => [r.id, r.source])).toEqual([["c1", "coach-a"]]);
    expect(b.accounts.map((a) => [a.id, a.live])).toEqual([["propr", 1], ["hl", 1]]);
    // His other trade there is told apart; one on an account without a wallet is none of it.
    expect(b.loose.map((h) => h.symbol)).toEqual(["XYZ", "XYZ"]);
  });
  it("keeps what it found though the coach changes his call", async () => {
    const row = (await store.get("trades", "c1", true))!;
    await store.set("trades", "c1", JSON.stringify({ ...JSON.parse(row.body), target: 140 }), new Date().toISOString());
    expect((await board()).rows.map((r) => [r.id, r.cells.hl?.state])).toEqual([["c1", "open"]]);
  });
  it("goes by the call an order was sent for, and by its prices where that call is no more", async () => {
    const { sql } = await import("../server/db");
    const { accounts } = await import("../server/storage");
    const id = Number(ref.slice(8));
    userId = (await accounts.owner())!.id;
    const link = (call: string) => sql`INSERT INTO call_venue_links (user_id, at, origin, receipt) VALUES (${userId!}, ${new Date().toISOString()},
      ${JSON.stringify({ kind: "trade", id: call, coach: "coach-a", instrument: "ABC", side: "long" })}, ${JSON.stringify({ kind: "hl", account: NAME, coin: "ABC", orders: [{ oid: 1, tradeId: id }], total: 1 })})`;
    const hl = async () => (await board()).rows.filter((r) => r.cells.hl?.refs?.some((x) => x.id === ref)).map((r) => r.id);
    try {
      await sql`UPDATE trades SET external_id = ${`hl:${NAME}:1`}, terminal = ${JSON.stringify({ account: NAME, venue: "hyperliquid", symbol: "ABC", entryOrderId: 1 })} WHERE id = ${id}`;
      const at = new Date().toISOString();
      await store.set("trades", "c2", JSON.stringify({ id: "c2", source: "coach-a", instrument: "ABC", status: "open", side: "long", entry: 100, stop: 80, target: 200, postedAt: at }), at);
      expect(await hl()).toEqual(["c1"]);
      await link("c2");
      expect(await hl()).toEqual(["c2"]);
      // Over, it is on no row, and whose call it was is still told.
      expect((await board()).with?.[ref]).toEqual({ id: "c2", source: "coach-a" });
      await sql`UPDATE trades SET status = 'closed' WHERE id = ${id}`;
      expect((await board()).with?.[ref]).toEqual({ id: "c2", source: "coach-a" });
      await sql`UPDATE trades SET status = 'open' WHERE id = ${id}`;
      await store.remove("trades", "c2");
      expect(await hl()).toEqual(["c1"]);
    } finally {
      await sql`DELETE FROM call_venue_links WHERE user_id = ${userId!}`;
      await sql`UPDATE trades SET external_id = NULL, terminal = NULL WHERE id = ${id}`;
      await store.remove("trades", "c2");
      userId = undefined;
    }
  });
  it("shows Ownit once it was started, his own trade there with the same call", async () => {
    const at = Date.now();
    const own = { at, list: [{ ref: "ownit:ABC:long@1", coin: "ABC", long: true, open: true, size: 3, whole: 3, entry: 100.1, stop: 95, target: 115, first: { stop: 95, target: 115 }, since: at, before: true }] };
    await store.set("meta", "ownitLive", JSON.stringify({ on: true, from: at, account: "me", size: 1, runner: "b", trades: [], n: 0, readAt: at, own }), "now");
    try {
      const b = await board();
      expect(b.rows.map((r) => [r.id, r.cells.ownit?.state])).toEqual([["c1", "open"]]);
      expect((await put({ ref: "ownit:ABC:long@1", to: null })).status).toBe(200);
      expect((await board()).rows[0].cells.ownit!.state).toBe("none");
      await put({ ref: "ownit:ABC:long@1" });
    } finally {
      await store.set("meta", "ownitLive", JSON.stringify({ on: false, from: 0, account: null, trades: [], n: 0 }), "now");
    }
  });
  it("gives the coaches' names, and takes his word on what he opened on their account", async () => {
    await store.set("meta", "sources", JSON.stringify({ sources: { "coach-a": { name: "Ann" }, other: { name: "Bob" } } }), "now");
    expect((await board()).names).toEqual({ "coach-a": "Ann" });
    expect((await put({ ref: "coaches:ABC:long:1", to: null })).status).toBe(200);
  });
  it("takes his word for it, and lets it go again", async () => {
    expect((await put({ ref, to: null })).status).toBe(200);
    expect((await board()).accounts.map((a) => a.id)).toEqual(["propr"]);
    expect((await put({ ref, to: "c1" })).status).toBe(200);
    expect((await board()).rows[0].cells.hl!.refs).toEqual([{ id: ref, hand: "said", mine: true }]);
    await put({ ref });
    expect((await board()).rows[0].cells.hl!.refs).toEqual([{ id: ref, hand: "guess", mine: true }]);
    for (const bad of [{}, { ref: "c1", to: null }, { ref, to: ref }, { ref, to: 5 }]) expect((await put(bad)).status).toBe(400);
  });
});
