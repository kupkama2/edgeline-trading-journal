import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { besideHanded, dayOf, handedCoaches, handedR, handedWrong, handedDoc, intoPlan, shownAt, tickerOf, seenOf, withPlan, type HandedTrade } from "../shared/handed-post";
import { gotInAt, proprHeld, touched, triggerOf } from "../shared/propr";
import { LARGE_BODY } from "../server/body";

// Made-up coaches, coins and prices.
const now = Date.parse("2026-03-02T13:40:00Z");
const t = (o: Partial<HandedTrade> = {}): HandedTrade => ({ source: "x-ann", instrument: "ABC", side: "long", status: "open", entry: 100, stop: 95, target: null, zone: null, condition: null, postedAt: "2026-03-02T13:39:00.000Z", timed: true, words: "entered", ...o });
const kept = (o: object = {}) => ({ id: "k", source: "x-ann", instrument: "ABC", side: "long", status: "open", entry: 100, stop: 95, postedAt: "2026-03-02T10:00:00Z", ...o }) as any;

describe("a post handed in", () => {
  it("takes the clock of the screenshot as his own", () => {
    expect(new Date(shownAt("14:39", null, now)!.at).toISOString()).toBe("2026-03-02T13:39:00.000Z");
    // Later than now today: it was yesterday's.
    expect(new Date(shownAt("23:10", null, now)!.at).toISOString()).toBe("2026-03-01T22:10:00.000Z");
    expect(new Date(shownAt("09:00", "yesterday", now)!.at).toISOString()).toBe("2026-03-01T08:00:00.000Z");
    // Summer time.
    expect(new Date(shownAt("14:39", "2026-07-01", Date.parse("2026-07-02T10:00:00Z"))!.at).toISOString()).toBe("2026-07-01T12:39:00.000Z");
    expect(shownAt(null, null, now)).toEqual({ at: now, timed: false });
    for (const clock of ["25:00", "14:75", "3d", "13:00 PM"]) expect(shownAt(clock, null, now)).toBeNull();
    expect(shownAt("2:39 PM", null, now)).toEqual(shownAt("14:39", null, now));
    // Sent on: its clock and "Today" are those of the day it was first sent.
    const sent = now - 3 * 86_400_000;
    for (const day of [null, "Today"]) expect(new Date(shownAt("14:39", day, now, sent)!.at).toISOString()).toBe("2026-02-27T13:39:00.000Z");
    // A day alone is its beginning; a day to come was misread; a forwarded post says itself when it was sent.
    expect(new Date(shownAt(null, "2026-02-10", now)!.at).toISOString()).toBe("2026-02-09T23:00:00.000Z");
    expect(shownAt("10:00", "2026-03-20", now)).toBeNull();
    for (const day of ["Monday", "3d", "05/06/2026"]) expect(shownAt("10:00", day, now)).toBeNull();
    expect(["Today", "Yesterday at", "28/02/2026", "02/28/2026", "1.3.2026", "Mar 1", "3 Dec", "Feb 30", "28 February 2026"].map((d) => dayOf(d, "2026-03-02"))).toEqual(["2026-03-02", "2026-03-01", "2026-02-28", "2026-02-28", "2026-03-01", "2026-03-01", "2025-12-03", null, "2026-02-28"]);
    expect(shownAt(null, "last week", now)).toBeNull();
    expect(shownAt(null, null, now, now - 5000)).toEqual({ at: now - 5000, timed: true });
    // A minute ahead of the server is now.
    expect(shownAt("14:41", null, now)).toEqual({ at: now, timed: true });
  });
  it("reads a coin's name without its pair", () => {
    expect(["BTCUSDT.P", "$btc", "BINANCE:ETH/USDT", "USDT", "SPX", "DEFUSD", "EURUSD", "S/USDT", "ETH-PERP", "PERP", "CRVUSD", "XAUUSD", "1000PEPEUSDT", "T"].map(tickerOf)).toEqual(["BTC", "BTC", "ETH", "USDT", "SPX", "DEF", "EURUSD", "S", "ETH", "PERP", "CRVUSD", "XAU", "1000PEPE", "T"]);
  });
  it("knows a trade it has: the same price, by the same coach, the same way", () => {
    expect(besideHanded(t({ entry: 100.2 }), [kept()])).toEqual({ same: "k", others: [], plan: null });
    // No price said, or none kept: shown, never taken for the same.
    for (const [a, b] of [[t({ entry: null }), kept()], [t(), kept({ entry: undefined })]] as const) expect(besideHanded(a, [b])).toMatchObject({ same: null, others: [{ id: "k" }] });
    // Ranges that only touch are two.
    expect(besideHanded(t({ status: "planned", entry: 105, zone: [100, 110] }), [kept({ status: "planned", entry: 95, entryZone: [90, 100] })]).same).toBeNull();
    expect(besideHanded(t({ entry: 110 }), [kept()]).same).toBeNull();
    expect(besideHanded(t(), [kept({ source: "x-bob" }), kept({ side: "short" }), kept({ instrument: "DEF" })]).same).toBeNull();
    // Another price: said, not taken for the same.
    expect(besideHanded(t({ entry: 110 }), [kept()]).others).toEqual([{ id: "k", status: "open", side: "long", entry: 100 }]);
    // So is one the other way, and one called off.
    expect(besideHanded(t(), [kept({ side: "short" }), kept({ id: "c", status: "cancelled" })]).others).toEqual([{ id: "k", status: "open", side: "short", entry: 100 }, { id: "c", status: "over", side: "long", entry: 100 }]);
    for (const name of ["ABCUSDT", "ABC/USDT"]) expect(besideHanded(t(), [kept({ instrument: name })]).same).toBe("k");
    expect(besideHanded(t({ instrument: "NAS100" }), [kept({ instrument: "US100" })]).same).toBe("k");
    // A range, kept as its middle, and either of its ends.
    expect(besideHanded(t(), [kept({ entry: 99, entryZone: [98, 100] })]).same).toBe("k");
    expect(besideHanded(t({ entry: 99, zone: [98, 100] }), [kept({ entry: 100 })]).same).toBe("k");
    // The plan of a trade that has since run, ended or been called off is shown, and stands in no new one's way.
    expect(besideHanded(t({ status: "planned" }), [kept({ status: "cancelled" })])).toMatchObject({ same: null, others: [{ status: "over" }] });
    const over = (id = "k") => ({ same: null, others: [{ id, status: "over" }] });
    expect(besideHanded(t(), [kept({ status: "loss", closedAt: "2026-03-02" })])).toMatchObject(over());
    for (const status of ["planned", "open"]) expect(besideHanded(t({ status: "planned" }), [kept({ status })]).same).toBe("k");
    const ended = kept({ status: "loss", closedAt: "2026-03-02T12:00:00Z" });
    expect(besideHanded(t({ status: "planned" }), [ended])).toMatchObject(over());
    // As the owner has it: still running, or filled by hand.
    expect(besideHanded(t(), [{ ...ended, own: { running: "2026-03-02T12:30:00Z" } } as any]).same).toBe("k");
    expect(besideHanded(t({ entry: 110 }), [kept({ status: "planned", own: { filledAt: "2026-03-02T12:30:00Z" } })])).toMatchObject({ plan: null, others: [{ status: "open" }] });
    // Begun long ago and ended lately.
    const old = kept({ status: "loss", postedAt: "2026-02-20T10:00:00Z", closedAt: "2026-03-01T10:00:00Z" });
    expect(besideHanded(t({ timed: false }), [old])).toMatchObject(over());
    // A clock alone is the last time it was that: the same picture a day later is still told.
    expect(besideHanded(t({ postedAt: "2026-03-03T13:39:00.000Z" }), [ended])).toMatchObject(over());
    // It stands in no new plan's way.
    expect(besideHanded(t({ timed: false }), [old, kept({ id: "p", status: "planned" })])).toMatchObject({ ...over(), plan: { id: "p" } });
    // He got in at another price than the plan's: its post is still that trade's.
    expect(besideHanded(t({ status: "planned" }), [kept({ status: "loss", entry: 104, planEntry: 100 })])).toMatchObject(over());
    expect(besideHanded(t({ status: "planned" }), [kept({ entry: 104, planEntry: 100 })]).same).toBe("k");
    // Over, at another price, and perhaps of this very post.
    const lost = kept({ status: "loss", entry: 104, postedAt: undefined, openedAt: "2026-03-02T13:39:20Z", closedAt: "2026-03-02T13:39:50Z" });
    for (const status of ["planned", "open"] as const) for (const timed of [true, false]) expect(besideHanded(t({ status, timed }), [lost])).toMatchObject({ same: null, others: [{ id: "k", status: "over", entry: 104 }] });
    // A plan that looks later, as one handed in without its time does, is still offered.
    expect(besideHanded(t(), [kept({ status: "planned", postedAt: "2026-03-02T13:39:30Z" })]).plan?.id).toBe("k");
    // Called off, and then he got in after all.
    expect(besideHanded(t(), [kept({ status: "cancelled" })]).same).toBeNull();
    // Stopped since it was read by the other way: not opened again unseen.
    expect(besideHanded(t(), [kept({ status: "loss", postedAt: "2026-03-02T13:39:00Z" })])).toMatchObject(over());
    expect(besideHanded(t(), [kept({ status: "loss", postedAt: "2026-02-01T13:39:00Z" })]).others).toEqual([]);
  });
  it("finds the plan he got into, the nearest one, and fills in what he left out", () => {
    const plans = [kept({ id: "far", status: "planned", entry: 80 }), kept({ id: "near", status: "planned", entry: 99, stop: 94, target: 120 })];
    const got = besideHanded(t({ stop: null }), plans);
    expect(got).toEqual({ same: null, others: [{ id: "far", status: "planned", side: "long", entry: 80 }], plan: { id: "near", entry: 99, stop: 94, target: 120 } });
    expect(withPlan(t({ stop: null }), got.plan)).toMatchObject({ entry: 100, stop: 94, target: 120 });
    const doc = { ...plans[1], inferred: ["stop", "entry"], entryZone: [98, 99], ...intoPlan(withPlan(t({ stop: null }), got.plan), { ...plans[1], inferred: ["stop", "entry"], entryZone: [98, 99] }) };
    expect(doc).toMatchObject({ status: "open", headline: "Long ABC from 100, stop 94, target 120", planEntry: 99, entry: 100, stop: 94, postedAt: "2026-03-02T10:00:00Z", openedAt: "2026-03-02T13:39:00.000Z", inferred: ["stop"], entryZone: null });
    // The senders see when he got in.
    expect(gotInAt(doc, now)).toBe(Date.parse("2026-03-02T13:39:00Z"));
  });
  it("keeps what was worked out for the plan, its further targets, and begins with the stop it has now", () => {
    const plan = kept({ status: "planned", stop: 96, stopInitial: 94, target: 110, targets: [110, 120], inferred: ["stop"], events: [{ at: "2026-03-02T11:00:00Z", kind: "stop", price: 96 }, { at: "2026-03-02T11:00:00Z", kind: "note", text: "x" }] });
    // The page sends the plan's own prices along: they are no new word of his.
    {
      const doc: any = { ...plan, ...intoPlan(t({ stop: 96, target: 110 }), plan) };
      expect(doc).toMatchObject({ stop: 96, stopInitial: 96, target: 110, targets: [110, 120], inferred: ["stop"] });
      expect(doc.events).toHaveLength(1);
      expect(touched(doc, now)).toBe(false);
    }
    expect(intoPlan(t({ zone: [98, 101] }), { ...plan, entryZone: [95, 105] })).toMatchObject({ entryZone: [98, 101], headline: "Long ABC from 98-101, stop 95" });
    expect(intoPlan(t({ stop: 97, target: 130 }), plan)).toMatchObject({ stop: 97, stopInitial: 97, targets: [130], inferred: [] });
    // Emptied by the owner: gone, not taken back from the plan.
    expect(intoPlan(t({ stop: null, target: null }), plan)).toMatchObject({ stop: null, stopInitial: null, target: null, targets: null });
  });
  it("keeps what a plan waits for as the senders check it, and holds one they can't", () => {
    const doc = (condition: string) => ({ id: "n", ...handedDoc(t({ status: "planned", condition })) }) as any;
    expect(triggerOf(doc("4h close above 100"))).toMatchObject({ price: 100, dir: "above", close: { tf: "4h" } });
    expect(triggerOf(doc("above 100"))).toEqual({ price: 100, dir: "above" });
    expect(proprHeld(doc("4h close above 100"))).toBe(false);
    for (const said of ["once BTC looks strong", "2 4h closes above 100", "4h close below 100", "above 9"]) expect(proprHeld(doc(said))).toBe(true);
    const held = doc("once BTC looks strong");
    expect(intoPlan(t(), held).hold).toBeNull();
    expect("hold" in intoPlan(t(), kept({ status: "planned", hold: true }))).toBe(false);
  });
  it("refuses a stop or target on the wrong side, and reads R", () => {
    expect(handedWrong(t())).toBeNull();
    expect(handedWrong(t({ stop: 105 }))).toMatch(/stop/);
    expect(handedWrong(t({ side: "short" }))).toMatch(/stop/);
    expect(handedWrong(t({ target: 90 }))).toMatch(/target/);
    expect(handedWrong(t({ entry: null }))).toMatch(/entry/);
    expect(handedR(t(), 101)).toBeCloseTo(0.2, 9);
    expect(handedR(t({ side: "short", stop: 105 }), 101)).toBeCloseTo(-0.2, 9);
  });
  it("offers the coaches, not the owner's own trades", () => {
    expect(handedCoaches({ a: { name: "A" }, me: { name: "Me", group: "Own trades" }, w: { name: "W", group: "Wallets" } }).map(([id]) => id)).toEqual(["a"]);
  });
  it("lets a picture in on the reading route alone", () => {
    expect(LARGE_BODY.test("/api/call-sheet/hand/read")).toBe(true);
    expect(LARGE_BODY.test("/api/call-sheet/hand/save")).toBe(false);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("a post handed in, read and kept", () => {
  let m: typeof import("../server/handed-post");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  const answer = { author: "Ann", coach: "x-ann", clock: null, day: null, update: false, trades: [{ entryHigh: null, condition: null, instrument: "ABCUSDT", side: "long", status: "open", entry: 50.25, stop: 48.5, target: null, words: "in" }] };
  const all = async () => (await store.list("trades")).map((r) => ({ id: r.id, ...JSON.parse(r.body) }));
  beforeEach(async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    m = await import("../server/handed-post");
    await store.set("meta", "sources", JSON.stringify({ sources: { "x-ann": { name: "Ann" }, me: { name: "Me", group: "Own trades" } } }), new Date().toISOString());
    vi.spyOn(m.reader, "ask").mockResolvedValue(answer);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  /** What the page sends: the trade as shown, and what was shown beside it. */
  const body = (d: any, into = false) => {
    const { same: _s, plan, mid: _m, others, ...rest } = d;
    return m.handedSchema.parse({ ...withPlan(rest, into ? plan : null), plan: into ? plan : null, seen: seenOf({ others, plan }) });
  };
  it("writes nothing by reading, one trade by saving, and none by saving again", async () => {
    const { drafts } = await m.readHanded({ text: "ABC entered" });
    expect(drafts).toMatchObject([{ source: "x-ann", instrument: "ABC", entry: 50.25, stop: 48.5, target: null, timed: false, same: null, plan: null }]);
    expect(await all()).toEqual([]);
    const twice = await Promise.all([m.saveHanded(body(drafts[0])), m.saveHanded(body(drafts[0]))]);
    expect(twice.map((x) => x.already)).toEqual([false, true]);
    expect(await all()).toMatchObject([{ id: twice[0].id, status: "open", entry: 50.25, stop: 48.5, stopInitial: 48.5, source: "x-ann" }]);
    expect((await m.readHanded({ text: "again" })).drafts[0].same).toBe(twice[0].id);
  });
  it("turns a waiting plan into the trade, and not once it has changed", async () => {
    await store.set("trades", "p1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "planned", entry: 49, stop: 47, target: 60, postedAt: "2026-03-02T10:00:00Z", own: { comment: "mine" } }), new Date().toISOString());
    const { drafts } = await m.readHanded({ text: "x" });
    expect(drafts[0].plan?.id).toBe("p1");
    expect(await m.saveHanded(body(drafts[0], true))).toEqual({ id: "p1", already: false });
    expect(await all()).toMatchObject([{ id: "p1", status: "open", entry: 50.25, target: 60, postedAt: "2026-03-02T10:00:00Z", own: { comment: "mine" } }]);
    await store.set("trades", "p1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "cancelled", entry: 32, stop: 31 }), new Date().toISOString());
    await expect(m.saveHanded(body(drafts[0], true))).rejects.toThrow(/changed/);
  });
  it("asks before one more trade beside a running one", async () => {
    await store.set("trades", "r1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "open", entry: 45, stop: 40 }), new Date().toISOString());
    const { drafts } = await m.readHanded({ text: "x" });
    expect(drafts[0].others).toEqual([{ id: "r1", status: "open", side: "long", entry: 45 }]);
    await expect(m.saveHanded({ ...body(drafts[0]), seen: [] })).rejects.toMatchObject({ status: 409, beside: { others: [{ id: "r1" }] } });
    expect((await m.saveHanded(body(drafts[0]))).already).toBe(false);
    expect(await all()).toHaveLength(2);
  });
  it("shows a plan it did not show before, or one that has changed, and stores what was shown", async () => {
    const put = (o: object) => store.set("trades", "p1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "planned", entry: 49, stop: 47, target: 60, postedAt: "2026-03-02T10:00:00Z", ...o }), new Date().toISOString());
    // Read without a coach, who is then chosen on the page.
    const { drafts } = await m.readHanded({ text: "x" });
    await put({});
    const err = await m.saveHanded(body(drafts[0])).catch((e) => e);
    expect(err).toMatchObject({ status: 409, beside: { plan: { id: "p1" } } });
    const shown = { ...drafts[0], ...err.beside };
    // Entered since, at another price: no longer the plan that was shown.
    await put({ status: "open", entry: 44 });
    await expect(m.saveHanded(body(shown))).rejects.toMatchObject({ status: 409, beside: { plan: null, others: [{ id: "p1", status: "open" }] } });
    // Moved to the post's own price.
    await put({ entry: 50.25 });
    await expect(m.saveHanded(body(shown))).rejects.toMatchObject({ status: 409, beside: { plan: { entry: 50.25 } } });
    await put({ stop: 47.5 });
    await expect(m.saveHanded(body(shown, true))).rejects.toMatchObject({ status: 409, beside: { plan: { stop: 47.5 } } });
    await put({ instrument: "KPEPE" });
    await m.saveHanded({ ...body(shown, true), instrument: "1000PEPE", stop: null, target: null });
    const [doc] = await all();
    expect(doc).toMatchObject({ id: "p1", status: "open", entry: 50.25 });
    expect(["stop", "stopInitial", "target", "targets"].filter((k) => k in doc)).toEqual([]);
  });
  it("cleans a market typed as a pair before it looks", async () => {
    const { drafts } = await m.readHanded({ text: "x" });
    await m.saveHanded(body(drafts[0]));
    expect((await m.saveHanded({ ...body(drafts[0]), instrument: "ABCUSDT" })).already).toBe(true);
  });
  it("does not guess a coach, take the owner for one, or keep nonsense", async () => {
    vi.mocked(m.reader.ask).mockResolvedValue({ ...answer, coach: "me" });
    const { drafts } = await m.readHanded({ text: "x" });
    expect(drafts[0].source).toBeNull();
    await expect(m.saveHanded({ ...body({ ...drafts[0], source: "nobody" }) })).rejects.toThrow(/Whose/);
    await expect(m.saveHanded({ ...body({ ...drafts[0], source: "me" }) })).rejects.toThrow(/Whose/);
    await expect(m.saveHanded({ ...body({ ...drafts[0], source: "x-ann", stop: 55 }) })).rejects.toThrow(/stop/);
    vi.mocked(m.reader.ask).mockResolvedValue({ nonsense: 1 });
    await expect(m.readHanded({ text: "x" })).rejects.toThrow(/could not be read/);
    expect(await all()).toEqual([]);
  });
});
