import { beforeEach, describe, expect, it } from "vitest";
import { FOLLOW, riskNow, emptyFollow, followNext, followQuiet, followResult, ownitTicket, type OwnitLive, type OwnitOrder, type OwnitPosition, type OwnitSnap, type OwnitStep } from "@shared/ownit-follow";
import { emptyLive, type LiveTrade, type ProprLive } from "@shared/propr-live";

const T0 = Date.UTC(2026, 0, 5, 12);
let now = T0;
let doc: OwnitLive;
let live: ProprLive;
let snap: OwnitSnap;
let stale = false;

const propr = (over: Partial<LiveTrade> = {}, ticket: Partial<LiveTrade["ticket"]> = {}): LiveTrade => ({
  id: "2026-01-05-demo-1", source: "demo", instrument: "ABC", leverage: 2, sz: 2, at: T0 - 60_000, posted: T0 - 90_000, plan: { entry: 100, stop: 90 },
  state: "resting", stop: 90, took: [], sends: [], n: 0,
  ticket: { coin: "ABC", side: "long", entry: 100, stop: 90, target: 130, size: 10, risk: 100, ...ticket }, ...over,
});
const filled = (over: Partial<LiveTrade> = {}, q = 10, out = 0): LiveTrade => propr({ state: "open", filledAt: now, did: { a: { q, px: 100, oid: "1" }, ...(out ? { b: { q: out, px: 110, out: true as const, oid: "2" } } : {}) }, ...over });
const order = (over: Partial<OwnitOrder> = {}): OwnitOrder => ({ coin: "ABC", long: true, kind: "limit", size: 10, filled: 0, price: "100", stop: "90", target: "130", ...over });
const position = (over: Partial<OwnitPosition> = {}): OwnitPosition => ({ coin: "ABC", long: true, size: 10, entry: "100", mark: "105", stop: "90", target: "130", ...over });

const look = (after = 20_000): OwnitStep | null => {
  now += after;
  if (!stale) live.lookedAt = now;
  return followNext(doc, live, snap, now);
};
/** Looks until a step comes; null after five. */
const next = (): OwnitStep | null => {
  for (let i = 0; i < 5; i++) {
    const s = look();
    if (s) return s;
  }
  return null;
};
const did = (s: OwnitStep | null, r = {}) => followResult(doc, s!.id, { ok: true, submitted: true, text: "ok", ...r }, (now += 5_000));
/** A trade placed and resting on Ownit. */
const placed = () => {
  live.trades = [propr()];
  did(next());
  snap.orders = [order()];
  look();
};
/** And filled on both sides. */
const on = () => {
  placed();
  live.trades = [filled({ filledAt: now })];
  snap.orders = [];
  snap.positions = [position()];
  look();
};

beforeEach(() => {
  stale = false;
  now = T0;
  doc = { ...emptyFollow(), on: true, from: T0, account: "me", size: 100_000, runner: "browser-1" };
  live = { ...emptyLive(25_000), on: true, lookedAt: T0 };
  snap = { account: "me", size: 100_000, equity: 100_000, room: 3_000, positions: [], orders: [] };
});

describe("protection during a partial fill", () => {
  it.each([6, 10])("includes the resting remainder in risk when size reads %s", (size) => {
    placed();
    snap.orders = [order({ filled: 0.4, size })];
    snap.positions = [position({ size: 4 })];
    snap.room = 1160;
    live.trades.push(propr({ id: "another", at: T0 }, { coin: "XYZ" }));
    expect(next()).toBeNull();
    expect(doc.trades).toHaveLength(1);
    const abc = () => doc.trades.find((t) => t.coin === "ABC")!;
    expect(riskNow(abc())).toBe(100);
    snap.orders = [];
    look();
    expect(riskNow(abc())).toBe(100);
    look();
    look();
    expect(riskNow(doc.trades.find(t => t.coin === "ABC")!)).toBe(40);
  });
  it("does not mistake the limit's bracket or an undersized exit for protection", () => {
    placed();
    snap.orders = [order({ filled: 0.4 }), order({ kind: "stop", size: 2, price: "90" })];
    snap.positions = [position({ size: 4, stop: null })];
    expect(look()).toBeNull();
    expect(doc.trades[0].bare).toBe(1);
    // Said, and nothing new beside it; but the limit may still bring the stop, so nothing is sold.
    for (let i = 0; i < 8; i++) expect(next()).toBeNull();
    expect(doc.news?.join(" ")).toContain("coverage unconfirmed");
    live.trades.push(propr({ id: "another", at: T0 }, { coin: "XYZ" }));
    expect(next()).toBeNull();
    expect(doc.skipped).toMatchObject([{ id: "another", why: "stop coverage unconfirmed" }]);
  });
  it("keeps the original risk for an unconfirmed bracket after moving the held stop", () => {
    placed();
    snap.orders = [order({ filled: 0.4, stop: null })];
    snap.positions = [position({ size: 4, stop: "100" })];
    look();
    const t = doc.trades[0];
    t.stop = 100;
    expect(riskNow(t)).toBe(60);
    snap.room = FOLLOW.out * snap.size + 50;
    expect(next()?.do).toBe("cancel");
  });
  it("counts a covering separate stop at its observed price", () => {
    placed();
    snap.orders = [order({ filled: 0.4 }), order({ kind: "stop", size: 4, price: "80" })];
    snap.positions = [position({ size: 4, stop: null })];
    look();
    expect(doc.trades[0].bare).toBe(0);
    expect(riskNow(doc.trades[0])).toBe(140);
  });
});

describe("a stop the page writes in another way", () => {
  const stops = (...sizes: number[]) => sizes.map((size, i) => order({ kind: "stop", size, price: i ? "85" : "90" }));
  beforeEach(on);
  it("adds up several stops, to the farthest of them", () => {
    snap.positions = [position({ stop: null })];
    snap.orders = stops(4, 6);
    look();
    expect(doc.trades[0]).toMatchObject({ bare: 0, observedStop: 85 });
    expect(riskNow(doc.trades[0])).toBe(150);
  });
  it.each([[[9.95]], [[4]], [[0]]])("never sells a position with a stop of %s listed", (sizes) => {
    snap.positions = [position({ stop: null })];
    snap.orders = stops(...sizes);
    for (let i = 0; i < 8; i++) expect(next()?.do).not.toBe("close");
  });
  it("lets new trades in again once the position is the owner's to mind", () => {
    snap.positions = [position({ stop: null })];
    snap.orders = stops(4);
    look();
    snap.positions = [position({ size: 25, stop: null })];
    for (let i = 0; i < 4; i++) look();
    live.trades.push(propr({ id: "another", at: T0 }, { coin: "XYZ" }));
    look();
    expect(doc.trades.map((t) => t.id)).toContain("another");
  });
});

describe("a part fill when stopped", () => {
  it("takes the rest back first, and still follows the coach out when that gets no answer", () => {
    placed();
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4 })];
    live.trades = [filled({ filledAt: now })];
    doc.on = false;
    const s = next()!;
    expect(s.do).toBe("cancel");
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    did(s, { ok: false, text: "not confirmed" });
    const done: string[] = [];
    for (let i = 0; i < 40 && !done.includes("close"); i++) {
      const x = look();
      if (x) { done.push(x.do); did(x, { ok: false, text: "not confirmed" }); }
    }
    expect(done).toContain("close");
  });
});

describe("a rest that can't be taken back", () => {
  /** The steps given while every cancel gets no clear answer. */
  const steps = (looks = 40) => {
    const seen: string[] = [];
    for (let i = 0; i < looks; i++) {
      const x = look();
      if (x) { seen.push(x.do); did(x, x.do === "cancel" ? { ok: false, text: "not confirmed" } : {}); }
    }
    return seen;
  };
  const partly = () => {
    placed();
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4 })];
    live.trades = [filled({ filledAt: now })];
    look();
  };
  it("does not hold up what the coach takes off", () => {
    partly();
    doc.on = false;
    live.trades = [filled({ filledAt: now }, 10, 5)];
    expect(steps()).toEqual(expect.arrayContaining(["cancel", "reduce"]));
  });
  it.each([[[10]], [[5, 6, 7, 8, 9, 10]]])("keeps half when the rest fills after half came off, up to %s bought", (bought) => {
    partly();
    doc.on = false;
    live.trades = [filled({ filledAt: now }, 10, 5)];
    let size = 4;
    const run = () => {
      for (let i = 0; i < 40; i++) {
        const x = look();
        if (!x) continue;
        if (x.do === "reduce") {
          size = Math.round(size * (100 - x.pct!)) / 100;
          snap.positions = [position({ size })];
        }
        did(x, x.do === "cancel" ? { ok: false, text: "not confirmed" } : {});
      }
    };
    run();
    expect(size).toBe(2);
    let had = 4;
    for (const b of bought) {
      size += b - had;
      had = b;
      snap.orders = b < 10 ? [order({ filled: b / 10 })] : [];
      snap.positions = [position({ size })];
      run();
    }
    expect(size).toBeCloseTo(5, 1);
  });
  it("does not hold up a stop moved long after it filled", () => {
    partly();
    const at = now;
    now += FOLLOW.late + 60_000;
    live.trades = [filled({ filledAt: at, stop: 95 })];
    expect(steps()).toEqual(expect.arrayContaining(["cancel", "exits"]));
  });
  it("does not keep new trades out once its position is gone", () => {
    partly();
    snap.positions = [position({ size: 4, stop: null })];
    look();
    expect(doc.trades[0].bare).toBe(1);
    snap.positions = [];
    live.trades.push(propr({ id: "another", at: T0 }, { coin: "XYZ" }));
    steps(12);
    expect(doc.trades.map((t) => t.id)).toContain("another");
  });
});

describe("a part off, by what it ever got", () => {
  /** What is left after the coach took half off, each reduce done as asked. */
  const half = (size: number) => {
    live.trades = [filled({ filledAt: now }, 10, 5)];
    for (let i = 0; i < 30; i++) {
      const x = look();
      if (!x) continue;
      if (x.do === "reduce") snap.positions = [position({ size: (size = Math.round(size * (100 - x.pct!)) / 100) })];
      did(x);
    }
    return size;
  };
  it("takes it once from a trade that was thought never to have come", () => {
    placed();
    snap.orders = [];
    for (let i = 0; i < 5; i++) look();
    expect(doc.trades[0].state).toBe("done");
    live.trades = [filled({ filledAt: now })];
    snap.positions = [position()];
    look();
    expect(doc.trades[0]).toMatchObject({ state: "open", held: 10 });
    expect(half(10)).toBe(5);
  });
  it("keeps to what filled when one reading was too small and the rest never came", () => {
    placed();
    live.trades = [filled({ filledAt: now })];
    for (const size of [4, 1, 4]) {
      snap.orders = [order({ filled: 0.4 })];
      snap.positions = [position({ size })];
      look();
    }
    snap.orders = [];
    for (let i = 0; i < 4; i++) look();
    expect(half(4)).toBe(2);
  });
  it("does not count a size that went away and came back as bought twice", () => {
    placed();
    live.trades = [filled({ filledAt: now })];
    for (const size of [8, 4, 8]) {
      snap.orders = [order({ filled: 0.8 })];
      snap.positions = [position({ size })];
      look();
    }
    snap.orders = [];
    snap.positions = [position()];
    look();
    expect(half(10)).toBe(5);
  });
});

describe("the owner adding to a trade", () => {
  it("leaves a stop never seen unconfirmed, at what it was sent to risk", () => {
    on();
    snap.positions = [position({ stop: null })];
    snap.orders = [order({ kind: "stop", size: 4, price: "90" })];
    look();
    doc.trades[0].stop = 100;
    expect(riskNow(doc.trades[0])).toBe(100);
    snap.positions = [position({ size: 25, stop: null })];
    look();
    expect(doc.trades[0].bare).toBeGreaterThan(0);
  });
  it("keeps counting what was still to fill: it may have filled into his", () => {
    placed();
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4 })];
    live.trades = [filled({ filledAt: now })];
    look();
    snap.positions = [position({ size: 19 })];
    look();
    snap.orders = [];
    snap.positions = [position({ size: 25 })];
    for (let i = 0; i < 5; i++) look();
    expect(riskNow(doc.trades[0])).toBe(100);
  });
});

describe("taking a trade", () => {
  it("places Propr's waiting order with its own numbers, only once two readings agree, and never twice", () => {
    live.trades = [propr()];
    expect(look()).toBeNull();
    const s = look()!;
    expect(s).toMatchObject({ do: "place", symbol: "ABC", isLong: true, entry: "100", sl: "90", tp: "130", size: "10" });
    // Still out: nothing else is given.
    expect(look()).toBeNull();
    did(s, { ok: false, text: "NOT confirmed. Check Ownit." });
    expect(next()).toBeNull();
    expect(doc.trades[0]).toMatchObject({ state: "done", why: "NOT confirmed. Check Ownit." });
    expect(next()).toBeNull();
  });
  it("sizes the two coaches with a size of their own here to it, and nobody else", () => {
    expect(ownitTicket(propr({ source: "haven-mayne" }))).toMatchObject({ t: { size: 50, risk: 500 } });
    expect(ownitTicket(propr({ source: "rp-tims" }))).toMatchObject({ t: { size: 50 } });
    expect(ownitTicket(propr())).toMatchObject({ t: { size: 10 } });
  });
  it("tries again only where nothing was pressed, three times", () => {
    live.trades = [propr()];
    for (let i = 0; i < 3; i++) {
      const s = next();
      expect(s?.do).toBe("place");
      did(s, { ok: false, pressed: false, text: "Ownit not ready" });
    }
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
  });
  it("knows a trade that filled at once by its position", () => {
    live.trades = [propr()];
    const s = next();
    snap.positions = [position()];
    did(s, { ok: false, text: "NOT confirmed. No matching order appeared" });
    look();
    expect(doc.trades[0].state).toBe("open");
  });
  it.each(["98", "100", "100.09"])("does not take a smaller position of the owner's, at %s while ours has not shown, for ours", (entry) => {
    live.trades = [propr()];
    did(next(), { ok: false, text: "NOT confirmed. No matching order appeared" });
    snap.positions = [position({ size: 4, entry, stop: null, target: null })];
    look();
    expect(doc.trades[0].state).not.toBe("open");
    live.trades = [];
    expect(next()).toBeNull();
    expect(doc.trades[0]?.state ?? "done").toBe("done");
  });
  it("knows one filled whole at once at a better price", () => {
    live.trades = [propr()];
    did(next());
    snap.positions = [position({ entry: "99" })];
    look();
    expect(doc.trades[0]).toMatchObject({ state: "open", left: 10 });
  });
  // Each reading: how much its order says has filled (null: no order listed), and the position beside it.
  it.each<[string, [number | null, number][]]>([
    ["in step", [[0.3, 3], [0.5, 5], [null, 10]]],
    ["with the position behind", [[0.5, 3], [0.5, 5], [null, 10]]],
    ["with the order behind", [[0, 3], [0.3, 3], [null, 10]]],
    ["with the position not there yet", [[0.3, 0], [0.3, 3], [null, 10]]],
    ["told in whole percents", [[0.12, 1.24], [0.12, 1.24], [null, 10]]],
  ])("follows a fill in parts at a better price, %s", (_, readings) => {
    live.trades = [propr()];
    did(next());
    for (const [part, size] of readings) {
      snap.orders = part == null ? [] : [order({ filled: part })];
      snap.positions = size ? [position({ size, entry: "99" })] : [];
      expect(look()?.do).not.toBe("cancel");
    }
    expect(doc.trades[0]).toMatchObject({ state: "open", left: 10 });
    live.trades = [propr({ state: "done", how: "the coach is out", closedAt: now })];
    expect(next()).toMatchObject({ do: "close", pct: 100 });
  });
  it("does not take a smaller position opened just as ours was cancelled by hand, and says it is left", () => {
    placed();
    snap.orders = [];
    snap.positions = [position({ size: 4, stop: null, target: null })];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
    expect(doc.news?.join()).toContain("the position there is left to you");
    live.trades = [propr({ state: "done", how: "the coach is out", closedAt: now })];
    expect(next()).toBeNull();
  });
  it("follows its own order as it fills in parts at its price", () => {
    placed();
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4 })];
    look();
    expect(doc.trades[0]).toMatchObject({ state: "open", left: 4 });
    // The rest was cancelled: what is on is still its own.
    snap.orders = [];
    look();
    expect(doc.trades[0]).toMatchObject({ state: "open", left: 4 });
  });
  it("does not take a position at a better price for an order that was waiting unfilled", () => {
    placed();
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4, entry: "98" })];
    look();
    expect(doc.trades[0].state).toBe("resting");
  });
  it("counts a step nobody answered as not known, and does not repeat it", () => {
    live.trades = [propr()];
    expect(next()?.do).toBe("place");
    now += FOLLOW.unanswered;
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
  });
  it.each<[string, () => void]>([
    ["one without a target", () => (live.trades = [propr({}, { target: null })])],
    ["one Propr was in before the start", () => (live.trades = [filled({ filledAt: T0 - 1 })])],
    ["one Propr has not had answered", () => (live.trades = [propr({ sends: [{ orders: [], sent: 1, refused: "no" }] })])],
    ["one that is closing", () => (live.trades = [propr({ how: "the coach is out" })])],
    ["on a market with an order of the owner's", () => (snap.orders = [order({ coin: "xyz:ABC", price: "50" })])],
    ["on a market with a position of the owner's, the other way too", () => (snap.positions = [position({ long: false })])],
    ["with too little left to the loss limit", () => (snap.room = 1_050)],
    ["when Propr's side has not run for a while", () => ((stale = true), (live.lookedAt = T0 - FOLLOW.stale))],
    ["on another account", () => (snap.account = "other")],
    ["when switched off", () => (doc.on = false)],
  ])("does not take %s", (_, set) => {
    live.trades = [propr()];
    set();
    expect(next()).toBeNull();
    expect(doc.trades).toHaveLength(0);
  });
  it("holds one trade a market", () => {
    placed();
    live.trades = [propr(), propr({ id: "other", at: T0 }, { entry: 95, stop: 85 })];
    expect(next()).toBeNull();
    expect(doc.trades).toHaveLength(1);
    expect(doc.skipped).toMatchObject([{ id: "other", why: "another coach trade is on that market" }]);
  });
  it("stops altogether when the add-on only fills the form in", () => {
    live.trades = [propr()];
    did(next(), { submitted: false });
    expect(doc).toMatchObject({ on: false, halted: expect.stringContaining("Submit automatically") });
  });
});

describe("while its order waits", () => {
  beforeEach(placed);
  it.each<[string, () => void]>([
    ["Propr's order is gone", () => (live.trades = [])],
    ["the coach is out", () => (live.trades = [propr({ state: "done", how: "the coach is out" })])],
    ["Propr got in long ago", () => (live.trades = [filled({ filledAt: now - FOLLOW.late })])],
    ["it was sent again with another entry", () => (live.trades = [propr({ at: now }, { entry: 98 })])],
    ["it is switched off", () => (doc.on = false)],
  ])("takes it back when %s", (_, set) => {
    set();
    const s = next();
    expect(s).toMatchObject({ do: "cancel", entry: "100", size: "10" });
    did(s);
    // Not forgotten before it is off Ownit's list.
    look();
    expect(doc.trades[0].state).toBe("resting");
    snap.orders = [];
    for (let i = 0; i < FOLLOW.gone; i++) look();
    expect(doc.trades.filter((t) => t.state === "resting")).toHaveLength(0);
  });
  it("does nothing on one reading that lacks it", () => {
    live.trades = [];
    expect(look(9_000)).toBeNull();
    live.trades = [propr()];
    expect(next()).toBeNull();
  });
  it("keeps it when Propr sent the same order again", () => {
    live.trades = [propr({ at: now })];
    expect(next()).toBeNull();
    expect(doc.trades[0].at).toBe(live.trades[0].at);
  });
  it("moves its stop", () => {
    live.trades = [propr({ stop: 92 })];
    expect(next()).toMatchObject({ do: "exits", sl: "92" });
  });
  it("does not send it again when the owner took it back on Ownit", () => {
    snap.orders = [];
    expect(next()).toBeNull();
    expect(next()).toBeNull();
    expect(doc.trades[0]).toMatchObject({ state: "done", why: "gone from Ownit" });
  });
});

describe("while it is on", () => {
  beforeEach(on);
  it("leaves a trade that stands as Propr's does alone", () => {
    expect(doc.trades[0].state).toBe("open");
    expect(next()).toBeNull();
  });
  it("moves the stop and the target to where Propr has them", () => {
    live.trades = [filled({ stop: 100, mine: { target: 140 } })];
    expect(next()).toMatchObject({ do: "exits", sl: "100", tp: "140" });
  });
  it("takes the same share off, once", () => {
    live.trades = [filled({}, 10, 5)];
    const s = next();
    expect(s).toMatchObject({ do: "reduce", pct: 50 });
    did(s);
    snap.positions = [position({ size: 5 })];
    expect(next()).toBeNull();
    // A quarter of the whole more is half of what is left.
    live.trades = [filled({}, 10, 7.5)];
    expect(next()).toMatchObject({ do: "reduce", pct: 50 });
  });
  it.each(["the coach is out", "4h close below 90", "closed by you", "stop or target"])("closes it when Propr's ended: %s", (how) => {
    live.trades = [filled({ state: "done", closedAt: now, how })];
    const s = next();
    expect(s).toMatchObject({ do: "close", pct: 100 });
    did(s);
    snap.positions = [];
    expect(next()).toBeNull();
    expect(doc.trades[0]).toMatchObject({ state: "done", why: how, endedBy: "propr", left: 0 });
    // And it is not entered again.
    live.trades = [propr({ at: now })];
    expect(next()).toBeNull();
  });
  it.each(["its stop was refused", "the challenge ended", "loss limit"])("leaves it to its own stop when that was Propr's alone: %s", (how) => {
    live.trades = [filled({ state: "done", closedAt: now, how })];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("open");
  });
  it("says it ended on Ownit when no step of ours closed it, and keeps the fill Ownit lists", () => {
    expect(doc.trades[0]).toMatchObject({ fill: 100, left: 10, risk: 100 });
    snap.positions = [];
    expect(next()).toBeNull();
    expect(doc.trades[0]).toMatchObject({ state: "done", endedBy: "ownit" });
  });
  it("does not take a missing record for the coach being out", () => {
    live.trades = [];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("open");
  });
  it("keeps following it when switched off", () => {
    doc.on = false;
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    expect(next()?.do).toBe("close");
  });
  it("touches nothing once the owner has added to it", () => {
    snap.positions = [position({ size: 25 })];
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    expect(next()).toBeNull();
    expect(doc.trades[0].why).toContain("your own");
  });
  it("closes one that has no stop, not on the first reading of it", () => {
    snap.positions = [position({ stop: null })];
    expect(look(9_000)).toBeNull();
    expect(look(9_000)).toBeNull();
    expect(next()).toMatchObject({ do: "close" });
  });
  it("takes a stop that only the orders list shows", () => {
    snap.positions = [position({ stop: null, target: null })];
    snap.orders = [order({ kind: "stop", price: "90", stop: null, target: null }), order({ kind: "target", price: "130", stop: null, target: null })];
    expect(next()).toBeNull();
  });
  it("comes off and switches off near the loss limit", () => {
    snap.room = 0;
    expect(look()).toBeNull();
    snap.room = 3_000;
    expect(next()).toBeNull();
    snap.room = 390;
    expect(next()).toMatchObject({ do: "close" });
    expect(doc).toMatchObject({ on: false, halted: "Ownit's loss limit is near" });
  });
  it("takes back what is left of its order before it closes, and after", () => {
    snap.orders = [order({ filled: 0.4 })];
    snap.positions = [position({ size: 4 })];
    doc.trades[0] = { ...doc.trades[0], left: 4, held: 4, entered: 0 };
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    const s = next();
    expect(s).toMatchObject({ do: "cancel", size: "10" });
    did(s, { ok: false, text: "still there" });
    snap.positions = [];
    const again = next();
    expect(again?.do).toBe("cancel");
    did(again);
    snap.orders = [];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
  });
  it("rests between tries once Ownit refused three times", () => {
    live.trades = [filled({ stop: 100 })];
    for (let i = 0; i < 3; i++) did(next(), { ok: false, text: "no edit button" });
    expect(next()).toBeNull();
    now += FOLLOW.rest;
    expect(next()?.do).toBe("exits");
  });
});

describe("beside the owner's own trades on the same market", () => {
  it.each<[string, () => void]>([
    ["buys more there while ours waits", () => (snap.positions = [position({ size: 3, entry: "104", stop: null, target: null })])],
    ["buys at the very same price while ours waits whole", () => (snap.positions = [position({ size: 3 })])],
    ["has an order of his own there", () => ((snap.orders = [order(), order({ price: "80", stop: "70", size: 50 })]), (live.trades = [propr({ stop: 92 })]))],
  ])("takes only ours back when he %s", (_, set) => {
    placed();
    set();
    const s = next();
    expect(s).toMatchObject({ do: "cancel", entry: "100", size: "10" });
    did(s);
    snap.orders = snap.orders.filter((o) => o.price !== "100");
    expect(next()).toBeNull();
    expect(next()).toBeNull();
    expect(doc.trades).toHaveLength(0);
  });
  it("does not take a later position of his for ours", () => {
    on();
    snap.positions = [position({ size: 4, entry: "120", stop: "115", target: null })];
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    expect(next()).toBeNull();
    expect(doc.trades[0]).toMatchObject({ state: "done", endedBy: "ownit" });
  });
  it("keeps two markets with one short name apart by not trading there", () => {
    live.trades = [propr({ id: "other" }, { coin: "xyz:GOLD" })];
    snap.orders = [];
    snap.positions = [position({ coin: "flx:GOLD" })];
    doc.trades = [];
    expect(next()).toBeNull();
  });
});

describe("the page and the loss limit", () => {
  it("counts what waits too, and takes back what no longer fits", () => {
    snap.room = 1_250;
    live.trades = [1, 2, 3].map((n) => propr({ id: `t${n}`, at: T0 - 60_000 + n }, { coin: `M${n}` }));
    did(next());
    snap.orders = [order({ coin: "M1" })];
    did(next());
    snap.orders = [order({ coin: "M1" }), order({ coin: "M2" })];
    look();
    expect(next()).toBeNull();
    expect(doc.skipped).toMatchObject([{ id: "t3", why: "too near the loss limit" }]);
    snap.room = 550;
    expect(next()).toMatchObject({ do: "cancel", symbol: "M2" });
  });
  it("takes a trade up again that was missing from pages not fully drawn", () => {
    on();
    const was = snap.positions;
    snap.positions = [];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
    snap.positions = was;
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    expect(next()).toMatchObject({ do: "close" });
  });
  it("knows its order and stop by as many decimals as are shown", () => {
    const at = { entry: 0.12345, stop: 0.11111, target: 0.15555 };
    live.trades = [propr({ stop: at.stop, sz: 0 }, { ...at, size: 1000, risk: 12.34 })];
    did(next());
    snap.orders = [order({ size: 1000, price: "0.123", stop: "0.111", target: "0.156" })];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("resting");
  });
  it("does not go on with a step that changes nothing, and lets others through", () => {
    on();
    live.trades = [filled({ stop: 95 }), propr({ id: "other" }, { coin: "XYZ" })];
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      const s = look();
      if (!s) continue;
      seen.push(s.do);
      did(s);
    }
    expect(seen.filter((x) => x === "exits")).toHaveLength(FOLLOW.tries);
    expect(seen).toContain("place");
  });
  it("switches off when a part or a close was only filled in", () => {
    on();
    live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
    did(next(), { submitted: false });
    expect(doc).toMatchObject({ on: false, halted: expect.stringContaining("Submit automatically") });
  });
  it("tells the owner once when it is on here alone, and when readings stop", () => {
    on();
    live.trades = [filled({ filledAt: undefined, state: "done", closedAt: now, how: "not filled in time" })];
    next();
    next();
    expect(doc.news).toHaveLength(1);
    expect(followQuiet(doc, now + 60_000)).toBe(false);
    expect(followQuiet(doc, now + 10 * 60_000)).toBe(true);
    expect(followQuiet(doc, now + 20 * 60_000)).toBe(false);
  });
});

describe("telling a trade of the owner's from ours after a while", () => {
  beforeEach(on);
  const closedBy = (how: string) => (live.trades = [filled({ state: "done", closedAt: now, how })]);
  it("does not take his next one at the same level for the one that ended", () => {
    snap.positions = [];
    next();
    now += 3 * 3600_000;
    closedBy("stop or target");
    snap.positions = [position({ size: 4, entry: "100.05", stop: "97" })];
    expect(next()).toBeNull();
    expect(doc.trades[0].state).toBe("done");
  });
  it("nor one right after a close of ours, however alike", () => {
    closedBy("the coach is out");
    did(next());
    snap.positions = [];
    next();
    snap.positions = [position()];
    expect(next()).toBeNull();
  });
  it("leaves the whole to him once he adds back what came off", () => {
    live.trades = [filled({}, 10, 5)];
    did(next());
    snap.positions = [position({ size: 5 })];
    expect(next()).toBeNull();
    snap.positions = [position({ size: 10, entry: "97.4" })];
    expect(next()).toBeNull();
    snap.positions = [position({ size: 8, entry: "100" })];
    closedBy("the coach is out");
    expect(next()).toBeNull();
    expect(doc.trades[0].why).toContain("your own");
  });
  it("lets its own order go on filling", () => {
    snap.positions = [position({ size: 4 })];
    snap.orders = [order({ filled: 0.4 })];
    doc.trades[0] = { ...doc.trades[0], left: 4, held: 4, entered: 0 };
    look();
    snap.positions = [position({ size: 10 })];
    snap.orders = [];
    look();
    look();
    look();
    expect(doc.trades[0]).toMatchObject({ state: "open", left: 10, why: undefined });
  });
  it("keeps trying to close when the owner was using Ownit", () => {
    closedBy("the coach is out");
    for (let i = 0; i < 6; i++) did(next(), { ok: false, pressed: false, text: "You are using Ownit: waiting." });
    expect(doc.news).toHaveLength(1);
  });
});
it("cancels its own order beside one of the owner's at the same price", () => {
  placed();
  snap.orders = [order({ size: 3 }), order()];
  expect(next()).toMatchObject({ do: "cancel", size: "10" });
});
it("cancels nothing when two could be its own", () => {
  placed();
  snap.orders = [order(), order()];
  live.trades = [];
  expect(next()).toBeNull();
  expect(doc.news).toHaveLength(1);
});
it("knows its position by an entry shown with fewer decimals", () => {
  live.trades = [propr({ stop: 0.11111, sz: 0 }, { entry: 0.12345, stop: 0.11111, target: 0.15555, size: 1000, risk: 12.34 })];
  did(next());
  snap.orders = [order({ size: 1000, price: "0.123", stop: "0.111", target: "0.156" })];
  look();
  snap.orders = [];
  snap.positions = [position({ size: 1000, entry: "0.123", stop: "0.111", target: "0.156" })];
  expect(next()).toBeNull();
  expect(doc.trades[0].state).toBe("open");
});
it("leaves an order of the owner's alone once its own has filled, the very same one too", () => {
  on();
  snap.orders = [order()];
  expect(next()).toBeNull();
  snap.orders = [order({ size: 3, filled: 0.5 })];
  snap.positions = [position({ size: 11.5 })];
  expect(next()).toBeNull();
});
it("follows a fill in parts whose position shows a reading late", () => {
  placed();
  live.trades = [filled({ filledAt: now })];
  for (const [f, size] of [[0.48, 4.84], [0.79, 4.84], [null, 7.97], [null, 10]] as const) {
    snap.orders = f == null ? [] : [order({ filled: f })];
    snap.positions = [position({ size })];
    expect(look(9_000)).toBeNull();
  }
  expect(doc.news ?? []).toHaveLength(0);
  live.trades = [filled({ state: "done", closedAt: now, how: "the coach is out" })];
  expect(next()).toMatchObject({ do: "close" });
});
