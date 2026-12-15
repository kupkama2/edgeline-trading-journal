import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import session from "express-session";
import type { Server } from "node:http";
import type { HlFill } from "../shared/hyperliquid";

/*
 * A trial journal end to end against a real Postgres and a stub venue: a
 * made-up wallet's fills and orders written into a guest journal, kept on
 * sign-up, and deleted when its days are up. Nothing here is anybody's real
 * wallet or trade.
 */
const DB = process.env.DATABASE_URL;
process.env.TRIAL_IMPORTS_PER_IP = "2";

const stamp = Date.now().toString(16).padStart(12, "0").slice(-12);
const W1 = `0x${"1".repeat(28)}${stamp}`;
const W2 = `0x${"2".repeat(28)}${stamp}`;
const T0 = 1_800_000_000_000;
const H = 3_600_000;

/** Three round trips on a made-up market: long, short, long. Each closed by a stop, a take-profit, by hand. */
function walletFills(): HlFill[] {
  const f = (i: number, side: "B" | "A", px: number, sz: number, start: number, oid: number): HlFill => ({ coin: "TST", px, sz, side, time: T0 + i * H, startPosition: start, dir: "", closedPnl: 0, fee: 0.01, tid: 100 + i, oid, maker: null });
  return [f(0, "B", 100, 1, 0, 1), f(1, "A", 95, 1, 1, 2), f(2, "A", 100, 1, 0, 3), f(3, "B", 90, 1, -1, 4), f(4, "B", 100, 1, 0, 5), f(5, "A", 103, 1, 1, 6)];
}
const walletOrders = () => [
  { order: { coin: "TST", side: "A", oid: 2, timestamp: T0 + 0.1 * H, isTrigger: true, triggerPx: "95", orderType: "Stop Market", reduceOnly: true, origSz: "1" }, status: "triggered", statusTimestamp: T0 + H },
  { order: { coin: "TST", side: "B", oid: 4, timestamp: T0 + 2.1 * H, isTrigger: true, triggerPx: "90", orderType: "Take Profit Market", reduceOnly: true, origSz: "1" }, status: "triggered", statusTimestamp: T0 + 3 * H },
  { order: { coin: "TST", side: "B", oid: 41, timestamp: T0 + 2.1 * H, isTrigger: true, triggerPx: "104", orderType: "Stop Market", reduceOnly: true, origSz: "1" }, status: "siblingFilledCanceled", statusTimestamp: T0 + 3 * H },
  { order: { coin: "TST", side: "A", oid: 6, timestamp: T0 + 5 * H, isTrigger: false, triggerPx: "0.0", orderType: "Market", reduceOnly: true, origSz: "1" }, status: "filled", statusTimestamp: T0 + 5 * H },
];

vi.mock("../server/hyperliquid", async (orig) => {
  const real: any = await orig();
  const { parseHistoricalOrders } = await import("../shared/hyperliquid");
  return {
    ...real,
    fetchUserFills: async () => walletFills(),
    fetchHistoricalOrders: async () => parseHistoricalOrders(walletOrders()),
  };
});

describe.skipIf(!DB)("a trial journal", () => {
  let mod: {
    store: typeof import("../server/trial-store");
    sync: typeof import("../server/hl-sync");
    storage: typeof import("../server/storage");
    venue: typeof import("../server/venue-sync");
  };

  beforeAll(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    mod = { storage, store: await import("../server/trial-store"), sync: await import("../server/hl-sync"), venue: await import("../server/venue-sync") };
  });

  it("is made for a wallet, holding it on an account named for the venue", async () => {
    const until = new Date(Date.now() + 7 * 24 * H);
    const g = await mod.store.guestFor(W1, until);
    expect(g.guestWallet).toBe(W1);
    expect(g.guestUntil).toBe(until.toISOString());
    const accts = await mod.storage.storageFor(g.id).listAccountSettings();
    expect(accts.map((a) => [a.name, a.wallet])).toEqual([["Hyperliquid", W1]]);
    // The same wallet again is the same journal, its date pushed out.
    const again = await mod.store.guestFor(W1.toUpperCase().replace("0X", "0x"), new Date(until.getTime() + H));
    expect(again.id).toBe(g.id);
  });

  it("is filled from the venue: the latest trades only, with how each was managed", async () => {
    const g = (await mod.store.guestByWallet(W1))!;
    const s = mod.storage.storageFor(g.id);
    const row = mod.venue.emptySync("Hyperliquid");
    await mod.sync.syncWallet(s, row, W1, { maxTrades: 2, ask: { lane: "background", meter: "trial" } });
    expect(row.created).toBe(2);
    const trades = (await s.listTrades()).sort((a, b) => a.entryTime.localeCompare(b.entryTime));
    expect(trades.map((t) => [t.direction, t.exitReason])).toEqual([["short", "target"], ["long", "other"]]);
    expect(trades[0].initialStop).toBe(104);
    expect(JSON.parse(trades[0].orderStory!).closedBy.how).toBe("target");
    expect(JSON.parse(trades[1].orderStory!).closedBy.how).toBe("market");
    // A second read writes nothing new.
    const row2 = mod.venue.emptySync("Hyperliquid");
    await mod.sync.syncWallet(s, row2, W1, { maxTrades: 2 });
    expect(row2.created).toBe(0);
  });

  it("is kept on sign-up: its trades move into the account, and the trial is gone", async () => {
    const g = (await mod.store.guestByWallet(W1))!;
    const me = await mod.storage.accounts.create({ googleSub: `trial-test-${stamp}`, email: `trial-${stamp}@x.test` });
    // They already have an account by that name, on another wallet: the trial's goes beside it.
    await mod.storage.storageFor(me.id).upsertAccountSettings({ name: "Hyperliquid", feeMode: "percent", makerFee: 0, takerFee: 0, wallet: W2 });
    const kept = await mod.store.adoptGuest(g.id, me.id);
    expect(kept?.trades).toBe(2);
    expect(kept?.account).toMatch(/^Hyperliquid 0x1111/);
    const mine = await mod.storage.storageFor(me.id).listTrades();
    expect(mine).toHaveLength(2);
    expect(new Set(mine.map((t) => t.account))).toEqual(new Set([kept!.account]));
    expect((await mod.storage.storageFor(me.id).listAccountSettings()).map((a) => a.name).sort()).toEqual(["Hyperliquid", kept!.account].sort());
    expect(await mod.store.guestByWallet(W1)).toBeUndefined();
    expect(await mod.storage.storageFor(g.id).listTrades()).toHaveLength(0);
  });

  it("on sign-up, joins a position they logged by hand instead of copying it", async () => {
    const W4 = `0x${"7".repeat(28)}${stamp}`;
    const g = await mod.store.guestFor(W4, new Date(Date.now() + 24 * H));
    await mod.sync.syncWallet(mod.storage.storageFor(g.id), mod.venue.emptySync("Hyperliquid"), W4, { maxTrades: 3 });
    const me = await mod.storage.accounts.create({ googleSub: `trial-hand-${stamp}`, email: `hand-${stamp}@x.test` });
    const mine = mod.storage.storageFor(me.id);
    // The first long, typed by hand a minute off, with a note and no stop.
    const hand = await mine.createTrade({ symbol: "TST", direction: "long", size: 1, sizeUnit: "base", pointValue: 1, entryPrice: 100, entryTime: new Date(T0 + 60_000).toISOString(), status: "open", notes: "my words" } as any);
    const kept = await mod.store.adoptGuest(g.id, me.id);
    expect(kept?.trades).toBe(3);
    const after = await mine.listTrades();
    expect(after).toHaveLength(3);
    const joined = after.find((t) => t.id === hand.id)!;
    expect(joined.externalId).toBeTruthy();
    expect(joined.notes).toBe("my words");
    expect(joined.status).toBe("closed");
    expect(joined.initialStop).toBe(95);
  });

  it("is deleted when its days are up, with everything it held", async () => {
    const g = await mod.store.guestFor(W2, new Date(Date.now() - 1000));
    const s = mod.storage.storageFor(g.id);
    await mod.sync.syncWallet(s, mod.venue.emptySync("Hyperliquid"), W2, { maxTrades: 3 });
    expect(await s.listTrades()).toHaveLength(3);
    expect(await mod.store.expiredGuests()).toContain(g.id);
    const { sweepTrials } = await import("../server/trial");
    expect(await sweepTrials()).toBeGreaterThanOrEqual(1);
    expect(await mod.store.guestByWallet(W2)).toBeUndefined();
    expect(await s.listTrades()).toHaveLength(0);
    expect(await s.listAccountSettings()).toHaveLength(0);
    expect(await s.listMistakeTags()).toHaveLength(0);
  });

  it("is deleted only after an import that is writing it has finished: no trades are left behind", async () => {
    const W3 = `0x${"6".repeat(28)}${stamp}`;
    const g = await mod.store.guestFor(W3, new Date(Date.now() + 24 * H));
    const s = mod.storage.storageFor(g.id);
    const importing = mod.venue.oneAtATime(`hl:${g.id}`, async () => {
      await new Promise((r) => setTimeout(r, 50));
      await mod.sync.syncWallet(s, mod.venue.emptySync("Hyperliquid"), W3, { maxTrades: 3 });
    });
    const deleting = mod.store.deleteGuest(g.id);
    await Promise.all([importing, deleting]);
    const { sql } = await import("../server/db");
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM trades WHERE user_id = ${g.id}`;
    expect(n).toBe(0);
    expect(await mod.store.guestStillThere(g.id)).toBe(false);
  });

  it("knows who had an account before, by Google id or email: a trial sign-up admits newcomers only", async () => {
    const had = await mod.storage.accounts.create({ googleSub: `trial-had-${stamp}`, email: `Had-${stamp}@x.test` });
    expect(await mod.store.hadAccount(`trial-had-${stamp}`, "someone@else.test")).toBe(true);
    expect(await mod.store.hadAccount("another-sub", `had-${stamp}@x.test`)).toBe(true);
    expect(await mod.store.hadAccount(`new-${stamp}`, `new-${stamp}@x.test`)).toBe(false);
    expect(had.id).toBeGreaterThan(0);
  });

  it("never deletes a real account, whatever it is asked", async () => {
    const real = await mod.storage.accounts.create({ googleSub: `trial-real-${stamp}`, email: `real-${stamp}@x.test` });
    await mod.storage.storageFor(real.id).createTrade({ symbol: "TST", direction: "long", size: 1, sizeUnit: "base", pointValue: 1, entryPrice: 10, initialStop: 9, initialTarget: 12, entryTime: new Date(T0).toISOString(), status: "open" } as any);
    await mod.store.deleteGuest(real.id);
    expect(await mod.storage.accounts.byId(real.id)).toBeDefined();
    expect(await mod.storage.storageFor(real.id).listTrades()).toHaveLength(1);
    expect(await mod.store.adoptGuest(real.id, real.id)).toBeNull();
  });
});

describe.skipIf(!DB)("the trial's door", () => {
  let server: Server;
  let base = "";

  beforeAll(async () => {
    const { registerTrialDoor } = await import("../server/trial");
    const app = express();
    app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
    registerTrialDoor(app);
    await new Promise<void>((r) => (server = app.listen(0, r)));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(() => server?.close());

  const post = (address: unknown) => fetch(`${base}/api/trial`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });

  it("refuses anything that is not an address", async () => {
    expect((await post("0x1234")).status).toBe(400);
    expect((await post(null)).status).toBe(400);
  });

  it("opens a journal and signs the visitor in, a few wallets a day per IP", async () => {
    const w = (n: number) => `0x${String(n).repeat(28)}${stamp}`;
    const first = await post(w(3));
    expect(first.status).toBe(200);
    expect(first.headers.get("set-cookie")).toMatch(/connect\.sid/);
    expect((await post(w(4))).status).toBe(200);
    const third = await post(w(5));
    expect(third.status).toBe(429);
    expect((await third.json()).message).toMatch(/2 wallets today/);
    // Turned away, it leaves nothing behind: no journal is made for a wallet over the cap.
    const { guestByWallet } = await import("../server/trial-store");
    expect(await guestByWallet(w(5))).toBeUndefined();
  });
});
