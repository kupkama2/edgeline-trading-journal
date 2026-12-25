import { describe, expect, it } from "vitest";
import { btcDrawdowns, indexOf, maxDrawdown, priceAt, returnAcross, vaultEvents, vaultPeriods, vaultStats, withBtc, type Period, type Sample } from "../shared/vault-stats";

const DAY = 86400_000;
const T0 = Date.UTC(2025, 0, 1);
const at = (days: number) => T0 + days * DAY;

describe("a vault's returns, from its two published series", () => {
  it("is the P&L made in a period over the value at its start, so a deposit is not a return", () => {
    // Value 100 → 110 on 10 of P&L; then a 90 deposit lands with 5 more of P&L: value 205, return 5/110.
    const av: Sample[] = [{ t: at(0), value: 100 }, { t: at(7), value: 110 }, { t: at(14), value: 205 }];
    const pnl: Sample[] = [{ t: at(0), value: 0 }, { t: at(7), value: 10 }, { t: at(14), value: 15 }];
    const p = vaultPeriods(av, pnl);
    expect(p.map((x) => x.r)).toEqual([0.1, 5 / 110]);
    expect(indexOf(p).map((x) => x.value)[2]).toBeCloseTo(1.1 * (1 + 5 / 110), 12);
  });

  it("leaves out a period that starts from nothing, or that cannot be a return", () => {
    const av: Sample[] = [{ t: at(0), value: 0 }, { t: at(7), value: 100 }, { t: at(14), value: 50 }];
    const pnl: Sample[] = [{ t: at(0), value: 0 }, { t: at(7), value: 0 }, { t: at(14), value: -150 }];
    expect(vaultPeriods(av, pnl)).toEqual([]);
  });
});

describe("the figures", () => {
  // Weekly: +2%, +2%, -4%, +2%, +2%, -1%, +3%, +2%, with BTC moving the other way half as much.
  const rs = [0.02, 0.02, -0.04, 0.02, 0.02, -0.01, 0.03, 0.02];
  const periods: Period[] = rs.map((r, i) => ({ from: at(i * 7), t: at((i + 1) * 7), r, btc: -r / 2 }));
  const s = vaultStats(periods)!;

  it("compounds the total, and annualises by the time covered", () => {
    const total = rs.reduce((v, r) => v * (1 + r), 1) - 1;
    expect(s.totalReturn).toBeCloseTo(total, 12);
    expect(s.annualReturn).toBeCloseTo(Math.pow(1 + total, 365.25 / 56) - 1, 9);
    expect(s).toMatchObject({ periods: 8, typicalDays: 7, positive: 6 / 8 });
  });

  it("finds the deepest fall from a high and when it came back", () => {
    expect(s.drawdown!.depth).toBeCloseTo(-0.04, 12);
    // Back above the high only once -4% has been made up: 0.96 × 1.02 × 1.02 × 0.99 × 1.03 is the first time past it.
    expect(s.drawdown).toMatchObject({ peakAt: at(14), troughAt: at(21), recoveredAt: at(49) });
    expect(s.calmar).toBeCloseTo(s.annualReturn / 0.04, 9);
    expect(maxDrawdown(indexOf([{ from: at(0), t: at(7), r: 0.01 }, { from: at(7), t: at(14), r: 0.01 }]))).toBeNull();
  });

  it("has a Sharpe and a Sortino, the Sortino higher since only the losing periods count against it", () => {
    expect(s.sharpe!).toBeGreaterThan(0);
    expect(s.sortino!).toBeGreaterThan(s.sharpe!);
    // Scaling every period's length leaves the ratios' ordering and the drawdown alone.
    const stretched = vaultStats(periods.map((p, i) => ({ ...p, from: at(i * 14), t: at((i + 1) * 14) })))!;
    expect(stretched.drawdown!.depth).toBeCloseTo(s.drawdown!.depth, 12);
    expect(stretched.annualVol!).toBeCloseTo(s.annualVol! / Math.SQRT2, 9);
  });

  it("measures how it moves with BTC: here exactly against it", () => {
    expect(s.corr).toBeCloseTo(-1, 9);
    expect(s.beta).toBeCloseTo(-2, 9);
    expect(s.whenBtcUp!).toBeLessThan(0);
    expect(s.whenBtcDown!).toBeGreaterThan(0);
  });

  it("says nothing on too little history, and nothing about BTC with too few paired periods", () => {
    expect(vaultStats(periods.slice(0, 3))).toBeNull();
    expect(vaultStats(periods.slice(0, 5))).toMatchObject({ corr: null, beta: null });
  });
});

describe("the market's worst stretches", () => {
  const closes: Sample[] = [100, 110, 120, 90, 80, 95, 125, 130, 100, 99].map((value, i) => ({ t: at(i * 7), value }));

  it("reads a price from daily closes: the last at or before, within three days", () => {
    expect(priceAt(closes, at(8))).toBe(110);
    expect(priceAt(closes, at(11))).toBeNull();
    expect(priceAt(closes, at(-1))).toBeNull();
  });

  it("finds BTC's falls of a fifth or more, each from its high to its low", () => {
    // 120 → 80 is a third; 130 → 99 is 23.8%. Deepest first.
    expect(btcDrawdowns(closes).map((d) => [d.from, d.to, Math.round(d.depth * 1000) / 10])).toEqual([
      [at(14), at(28), -33.3],
      [at(49), at(63), -23.8],
    ]);
  });

  it("compounds the vault across every period a stretch touches", () => {
    const periods: Period[] = [0.01, 0.02, 0.03].map((r, i) => ({ from: at(i * 7), t: at((i + 1) * 7), r, btc: null }));
    const got = returnAcross(periods, at(8), at(15))!;
    expect(got.r).toBeCloseTo(1.02 * 1.03 - 1, 12);
    expect([got.from, got.to]).toEqual([at(7), at(21)]);
    expect(returnAcross(periods, at(30), at(40))).toBeNull();
  });

  it("puts the vault beside BTC in a named event, BTC's worst periods and its falls", () => {
    // Weekly points across the 10 Oct 2025 cascade: the vault up 5% in the week BTC fell 15%.
    const base = Date.UTC(2025, 8, 26);
    const w = (i: number) => base + i * 7 * DAY;
    const btc: Sample[] = [100, 102, 104, 88, 86, 90].map((value, i) => ({ t: w(i), value }));
    const raw = [0.01, 0.01, 0.05, 0.0, 0.01].map((r, i) => ({ from: w(i), t: w(i + 1), r }));
    const events = vaultEvents(withBtc(raw, btc), btc);
    const named = events.find((e) => e.kind === "named")!;
    expect(named.label).toMatch(/10 Oct 2025/);
    expect(named.vault).toBeCloseTo(0.05, 12);
    expect(named.btc).toBeCloseTo(88 / 104 - 1, 12);
    expect(events.filter((e) => e.kind === "btc-period")[0]).toMatchObject({ vault: 0.05 });
    // 104 → 86 is 17%: not a fall of a fifth, so none is listed.
    expect(events.some((e) => e.kind === "btc-drawdown")).toBe(false);
  });
});

describe("the finer recent record and the trailing windows", () => {
  const D = 86400_000;
  const T = Date.UTC(2026, 0, 1);
  it("lays the finer periods over the weekly ones wherever they reach", async () => {
    const { spliceFiner } = await import("../shared/vault-stats");
    const weekly = [0, 7, 14, 21].map((d) => ({ from: T + d * D, t: T + (d + 7) * D, r: 0.01 }));
    const daily = [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27].map((d) => ({ from: T + d * D, t: T + (d + 1) * D, r: -0.01 }));
    const out = spliceFiner(weekly, daily);
    expect(out.slice(0, 2)).toEqual(weekly.slice(0, 2));
    // The week the daily record starts in keeps its first day, with that day's share of the return.
    expect(out[2]).toMatchObject({ from: T + 14 * D, t: T + 15 * D });
    expect(out[2].r).toBeCloseTo(1.01 ** (1 / 7) - 1, 12);
    expect(out.slice(3)).toEqual(daily);
    expect(spliceFiner(weekly, [])).toBe(weekly);
  });
  it("compounds the last days of the record", async () => {
    const { lastDays, compound } = await import("../shared/vault-stats");
    const per = Array.from({ length: 60 }, (_, i) => ({ from: T + i * D, t: T + (i + 1) * D, r: i < 30 ? 0.1 : -0.01 }));
    const last = lastDays(per, 30);
    expect(last).toHaveLength(30);
    expect(compound(last)).toBeCloseTo(0.99 ** 30 - 1, 10);
    expect(compound([])).toBeNull();
  });
  it("shares a week that straddles two months between them by the time spent in each", async () => {
    const { monthlyReturns } = await import("../shared/vault-stats");
    const from = Date.UTC(2026, 0, 28);
    const months = monthlyReturns([{ from, t: from + 8 * D, r: Math.exp(0.08) - 1 }]);
    expect(months.map((m) => m.month)).toEqual(["2026-01", "2026-02"]);
    expect(Math.log(1 + months[0].r)).toBeCloseTo(0.04, 10);
    expect(Math.log(1 + months[1].r)).toBeCloseTo(0.04, 10);
    expect(months[0].covered).toBeLessThan(0.2);
  });
});
