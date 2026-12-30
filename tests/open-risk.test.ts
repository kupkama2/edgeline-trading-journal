import { describe, expect, it } from "vitest";
import { moneyOf, closedNow, listed, openCoverage, openPnl, openRisk, stillOn, type Venue } from "@/lib/open-risk";
import { oneTrade, type Place } from "@/lib/one-trade";

type R = Place & { market: string; venue?: Venue; unit?: number; fee?: number };
const row = (key: string, venue: Venue | undefined, x: Partial<R> = {}): R => ({ key, refs: [key], market: key, venue, source: venue ?? "own", side: "long", price: 100, size: 10, stop: 90, unit: 100, ...x });
const board = (...refs: string[]) => ({ rows: [{ id: "c1", cells: { propr: { state: "open", refs: refs.map((id) => ({ id })) } } }] }) as never;

describe("open totals on Home", () => {
  it("distinguishes a flat book from a missing account, even when other money has a position", () => {
    expect(openCoverage([], "prop", false)).toEqual({ pnl: true, pnlR: true, risk: true });
    expect(openCoverage([row("a", "hl", { pnl: 1 }), row("b", "test")], "prop", true))
      .toEqual({ pnl: false, pnlR: false, risk: false });
  });

  it("keeps a measured zero, but never substitutes it for a missing price, stop or risk unit", () => {
    expect(openCoverage([row("a", "hl", { pnl: 0, stop: 110 })], "real", true))
      .toEqual({ pnl: true, pnlR: true, risk: true });
    expect(openCoverage([row("b", "hl", { pnl: 1, unit: undefined, stop: null })], "real", false))
      .toEqual({ pnl: true, pnlR: false, risk: false });
    expect(openCoverage([{ ...row("c", "hl", { pnl: 1 }), old: true }], "real", false))
      .toEqual({ pnl: false, pnlR: false, risk: true });
  });
});

describe("the open risk in total", () => {
  it("keeps his own money and the prop firms' apart, also in one trade that is on both", () => {
    const rows = oneTrade([row("a", "hl"), row("b", "propr", { size: 2, unit: 20 }), row("c", undefined, { stop: 95 }), row("d", "ownit")], board("a", "b"));
    expect(rows).toHaveLength(3);
    // $100 of $100, and $50 of the $100 it was sent to risk: the stop is where it is now.
    expect(openRisk(rows, "real")).toEqual({ usd: 150, r: 1.5, out: [] });
    expect(openRisk(rows, "prop")).toEqual({ usd: 120, r: 2, out: [] });
  });
  it("counts one trade on two accounts as 1R, and each trade of a shared position", () => {
    expect(openRisk(oneTrade([row("a", "hl"), row("b", undefined, { size: 30, unit: 300 })], board("a", "b")), "real")).toMatchObject({ usd: 400, r: 1 });
    expect(openRisk([row("p", "propr", { refs: ["x", "y"] })], "prop")).toMatchObject({ usd: 100, r: 2 });
  });
  it("takes a stop in profit for no risk, and sets it against nothing", () => {
    expect(openRisk([row("a", "hl", { stop: 120 }), row("b", "hl")], "real")).toMatchObject({ usd: 100, r: 1 });
  });
  it("names what it leaves out: no stop, or one that cannot be read", () => {
    const rows = [row("a", "hl"), row("HYPE", "hl", { stop: null }), row("ETH", "hl", { stop: null, guarded: true }), row("t", "test")];
    expect(openRisk(rows, "real")).toEqual({ usd: 100, r: 1, out: [{ market: "HYPE", bare: true }, { market: "ETH", bare: false }] });
  });
});

describe("the open result, all closed now", () => {
  it("takes the fee of closing off, in dollars and in R", () => {
    const [a] = [row("a", "hl", { pnl: 50, r: 0.5, mark: 105, fee: 0.001 })].map(closedNow);
    expect(a.pnl).toBeCloseTo(48.95);
    expect(a.r).toBeCloseTo(0.4895);
    const b = closedNow(row("b", "hl", { pnl: 50, mark: 105, fee: 0.001, multiplier: 2 } as never));
    expect(b.pnl).toBeCloseTo(47.9);
    expect(closedNow({ ...a, fee: undefined })).toEqual({ ...a, fee: undefined });
  });
  it("adds up winners and losers of one kind of money, and says what has no price", () => {
    const rows = [row("a", "hl", { pnl: 50 }), row("b", undefined, { pnl: -150 }), row("c", "propr", { pnl: 30 }), row("d", "hl", { pnl: null }), row("e", "hl", { pnl: 7, unit: undefined })];
    expect(openPnl(rows, "real")).toEqual({ usd: -93, r: -1, out: ["d"], noR: ["e"] });
    expect(openPnl(rows, "prop")).toMatchObject({ usd: 30, r: 0.3 });
  });
});

describe("a trade of his own accounts", () => {
  const set = (x: object) => ({ name: "A", wallet: null, kind: "live", feeMode: "percent", makerFee: 0.01, takerFee: 0.05, ...x }) as never;
  it("is the firm's money on an evaluation, and pays the rate the settings give", () => {
    expect(moneyOf([set({})], "A")).toEqual({ venue: undefined, fee: 0.0005 });
    expect(moneyOf([set({ wallet: "0x1", takerFee: 0 })], "A")).toEqual({ venue: "hl", fee: 0.00045 });
    expect(moneyOf([set({ kind: "evaluation", feeMode: "perContract", takerFee: 2 })], "A")).toEqual({ venue: "firm", fee: 0 });
    expect(moneyOf(undefined, "A")).toEqual({ fee: 0 });
  });
  it("makes what is still on makes, funding included: what was banked is no open result", () => {
    const t = { direction: "long", entryPrice: 100, initialStop: 90, size: 10, sizeUnit: "base", pointValue: 2, funding: -4, fills: [{ id: 1, kind: "partial", price: 200, size: 5, at: "2026-12-28T10:00:00Z" }] } as never;
    expect(stillOn(t, 98)).toEqual({ pnl: -24, r: -0.12 });
  });
  it("is not counted at a price that is not of now", () => {
    expect(openPnl([row("a", "hl", { pnl: 50, old: true })], "real")).toMatchObject({ usd: 0, out: ["a"] });
  });
});

it("lists by whose money it is, or by the account", () => {
  const on = (v?: Venue) => (["All", "Personal", "Prop", "Hyperliquid", "Ownit"] as const).filter((f) => listed(f, v)).join(" ");
  expect([on(), on("hl"), on("propr"), on("ownit"), on("firm"), on("test")]).toEqual(["All Personal", "All Personal Hyperliquid", "All Prop", "All Prop Ownit", "All Prop", "All Personal"]);
  // His own money is a coach's trade on Hyperliquid or his own, never both.
  expect([listed("Personal", "hl", true), listed("Hyperliquid", "hl", true), listed("Personal", "hl", false), listed("Hyperliquid", "hl", false)]).toEqual([false, true, true, false]);
});
