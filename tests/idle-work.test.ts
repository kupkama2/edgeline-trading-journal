import { beforeAll, describe, expect, it } from "vitest";

/**
 * What the server remembers between its own clock's ticks, and that a write
 * is never hidden by it.
 *
 * The watch asks the same questions of the database every twenty seconds
 * with nobody at the page, and every API request re-reads the signed-in
 * person's row. Those answers are remembered for a short while now. The
 * rule that makes that safe is checked here: the moment a row is written
 * through the store, the next read is of the database again.
 */
const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!DB)("remembered reads never hide a write", () => {
  let userId = 0;
  let S: any;
  let st: typeof import("../server/storage");

  beforeAll(async () => {
    st = await import("../server/storage");
    await st.initSchema();
    const me = await st.accounts.create({ googleSub: `idle-${stamp}`, email: `idle-${stamp}@x.test` });
    userId = me.id;
    S = st.storageFor(userId);
  }, 60_000);

  const mine = (rows: { userId: number | null; name: string }[]) => rows.filter((r) => r.userId === userId).map((r) => r.name);

  it("a newly tracked account is seen by the next pass, and an untracked one is gone from it", async () => {
    expect(mine(await st.trackedAccountsEverywhere())).toEqual([]);
    await S.upsertAccountSettings({ name: "Idle HL", feeMode: "percent", makerFee: 0, takerFee: 0, wallet: "0x" + "ab".repeat(20), track: true });
    expect(mine(await st.trackedAccountsEverywhere())).toEqual(["Idle HL"]);
    // Asked again with nothing written: the same answer, and a copy, so a caller cannot edit what is remembered.
    const again = await st.trackedAccountsEverywhere();
    again.forEach((r) => (r.name = "edited"));
    expect(mine(await st.trackedAccountsEverywhere())).toEqual(["Idle HL"]);
    await S.upsertAccountSettings({ name: "Idle HL", feeMode: "percent", makerFee: 0, takerFee: 0, track: false });
    expect(mine(await st.trackedAccountsEverywhere())).toEqual([]);
  });

  it("the watch's read of one person's accounts follows every write: a new one, a mark moved, a merge", async () => {
    await S.upsertAccountSettings({ name: "Idle A", feeMode: "percent", makerFee: 0, takerFee: 0 });
    expect((await st.watchedAccountSettings(userId)).map((a) => a.name)).toEqual(["Idle A", "Idle HL"]);
    await S.upsertAccountSettings({ name: "Idle B", feeMode: "percent", makerFee: 0, takerFee: 0 });
    expect((await st.watchedAccountSettings(userId)).map((a) => a.name)).toEqual(["Idle A", "Idle B", "Idle HL"]);
    const a = (await st.watchedAccountSettings(userId)).find((x) => x.name === "Idle A")!;
    expect(a.trackedThrough).toBeNull();
    await st.setTrackedThrough(a.id, "2026-11-01T00:00:00.000Z");
    expect((await st.watchedAccountSettings(userId)).find((x) => x.name === "Idle A")!.trackedThrough).toBe("2026-11-01T00:00:00.000Z");
    await S.mergeAccounts("Idle B", "Idle A");
    expect((await st.watchedAccountSettings(userId)).map((x) => x.name)).toEqual(["Idle A", "Idle HL"]);
    // The same rows the page's own list gives.
    expect((await S.listAccountSettings()).map((x: any) => x.name)).toEqual(["Idle A", "Idle HL"]);
  });

  it("the signed-in person's row follows a change to it at once", async () => {
    const before = await st.accounts.byId(userId);
    expect(before?.email).toBe(`idle-${stamp}@x.test`);
    await st.accounts.setPrefs(userId, { reviewMode: "enforce" });
    const after = await st.accounts.byId(userId);
    expect(JSON.parse(after!.prefs!).reviewMode).toBe("enforce");
    await st.accounts.touchLogin(userId);
    expect((await st.accounts.byId(userId))?.lastLoginAt).toBeTruthy();
    // A row that is not there is never remembered as there, or as missing.
    expect(await st.accounts.byId(2_000_000_000)).toBeUndefined();
  });
});

describe("the chart warm waits to be asked", () => {
  it("does nothing while switched off, and a tab's stream is what counts as somebody being there", async () => {
    const { chartsWanted, stopChartWarm } = await import("../server/chart-warm");
    const { listeningUsers, subscribe } = await import("../server/events");
    stopChartWarm();
    // Off: asking for the trades starts no read (it would throw without a database here if it did).
    expect(() => chartsWanted(123)).not.toThrow();
    expect(listeningUsers()).toEqual([]);
    const handlers: Record<string, () => void> = {};
    const res = { status() {}, setHeader() {}, flushHeaders() {}, write() {}, on(ev: string, fn: () => void) { handlers[ev] = fn; } } as any;
    subscribe(77, res);
    expect(listeningUsers()).toEqual([77]);
    handlers.close();
    expect(listeningUsers()).toEqual([]);
  });
});
