import { describe, expect, it } from "vitest";
import { EDGE_SCORE_MIN_TRADES, edgeScore } from "../shared/edge-score";
import { dayKeyOfIso } from "../shared/daily";
import { DEFAULT_GUARDRAILS } from "../shared/guardrails";
import { trade } from "./helpers";
import type { TradeWithTags } from "../shared/schema";

const NOW = new Date("2026-08-30T12:00:00.000Z").getTime();
const DAY = 24 * 3600_000;
let id = 0;
/** A trade entered `daysAgo` days back at `hour`, held an hour, worth `r` R, reviewed. */
const t = (daysAgo: number, r: number, over: Partial<TradeWithTags> = {}, hour = 9): TradeWithTags => {
  const at = new Date(NOW - daysAgo * DAY);
  at.setHours(hour, 0, 0, 0);
  return trade({ id: ++id, entryTime: at.toISOString(), exitTime: new Date(at.getTime() + 3600_000).toISOString(), exitPrice: 100 + 10 * r, reviewedAt: at.toISOString(), ...over });
};
/** Twenty clean trades, one a day: alternating +2R and −1R. */
const clean = () => Array.from({ length: 20 }, (_, i) => t(i + 2, i % 2 ? -1 : 2));
const part = (s: ReturnType<typeof edgeScore>, pid: string) => s.parts.find((p) => p.id === pid)!;

describe("edge score", () => {
  it("gives no score under the minimum number of trades", () => {
    const s = edgeScore(clean().slice(0, EDGE_SCORE_MIN_TRADES - 1), { now: NOW });
    expect(s.score).toBeNull();
    expect(s.headline).toMatch(/1 more trade/);
  });

  it("scores a clean record high, whatever it made", () => {
    const s = edgeScore(clean(), { now: NOW });
    expect(s.score).toBeGreaterThanOrEqual(90);
    expect(part(s, "sizing").score).toBe(100);
    expect(part(s, "overtrading").score).toBe(100);
    const losing = edgeScore(Array.from({ length: 20 }, (_, i) => t(i + 2, -1)), { now: NOW });
    expect(part(losing, "sizing").score).toBe(100);
    expect(part(losing, "losses").score).toBe(100);
  });

  it("names uneven sizing as the leak", () => {
    const trades = clean().map((x, i) => (i % 3 === 0 ? { ...x, size: 4 } : x));
    const s = edgeScore(trades, { now: NOW });
    expect(part(s, "sizing").score).toBeLessThan(60);
    expect(s.weakest?.id).toBe("sizing");
    expect(s.headline).toMatch(/Biggest leak: Sizing/);
    expect(part(s, "sizing").tradeIds.length).toBe(7);
  });

  it("counts the trades past twice a normal day as overtrading", () => {
    // One day with nine trades among days of one: the limit is three, so six are extra.
    const binge = Array.from({ length: 9 }, (_, i) => t(1, 1, {}, 8 + i));
    const s = edgeScore([...clean(), ...binge], { now: NOW });
    const p = part(s, "overtrading");
    expect(p.tradeIds.length).toBe(6);
    expect(p.score).toBeLessThan(100);
    expect(p.detail).toMatch(/more than 3 trades/);
  });

  it("sees an entry straight after a loss", () => {
    const base = clean();
    const revenge = base.filter((x) => x.exitPrice! < 100).slice(0, 5).map((l) => trade({ id: ++id, entryTime: new Date(new Date(l.exitTime!).getTime() + 5 * 60_000).toISOString(), exitTime: new Date(new Date(l.exitTime!).getTime() + 30 * 60_000).toISOString(), exitPrice: 90, reviewedAt: "x" }));
    const s = edgeScore([...base, ...revenge], { now: NOW });
    expect(part(s, "after-loss").tradeIds.length).toBe(5);
    expect(part(s, "after-loss").score).toBeLessThan(50);
    expect(part(edgeScore(base, { now: NOW }), "after-loss").score).toBe(100);
  });

  it("marks down losses past 1R, tilt, mistakes and trades never reviewed", () => {
    const trades = clean().map((x, i) => ({
      ...x,
      exitPrice: i % 2 && i < 8 ? 75 : x.exitPrice, // −2.5R
      tilt: i >= 16,
      mistakeTagIds: i < 6 ? [7] : [],
      reviewedAt: i < 10 ? null : x.reviewedAt,
    }));
    const s = edgeScore(trades, { now: NOW, tags: [{ id: 7, name: "Chased" }] });
    expect(part(s, "losses").score).toBeLessThan(70);
    expect(part(s, "losses").detail).toMatch(/4 of 10 losses went past/);
    expect(part(s, "plan").detail).toMatch(/4 tilt trades/);
    expect(part(s, "mistakes").tip).toMatch(/"Chased" is the most common, on 6 trades/);
    expect(part(s, "review").detail).toMatch(/10 of 20 closed trades were never reviewed/);
  });

  it("scores management against the plan left alone", () => {
    // Every winner cut at +0.5R where the target (+3R) was hit first.
    const trades = clean().map((x) => (x.exitPrice! > 100 ? { ...x, exitPrice: 105, noManagementOutcome: "target_first" as const } : { ...x, noManagementOutcome: "stop_first" as const }));
    const p = part(edgeScore(trades, { now: NOW }), "exits");
    expect(p.score).toBe(0);
    expect(p.r).toBeCloseTo(-25);
  });

  it("compares with the window before, and leaves trades outside both alone", () => {
    const now = clean();
    const before = clean().map((x, i) => ({ ...x, entryTime: new Date(new Date(x.entryTime).getTime() - 30 * DAY).toISOString(), exitTime: new Date(new Date(x.exitTime!).getTime() - 30 * DAY).toISOString(), size: i % 2 ? 5 : 1 }));
    const s = edgeScore([...now, ...before], { now: NOW });
    expect(s.trades).toBe(20);
    expect(s.previous).not.toBeNull();
    expect(s.score!).toBeGreaterThan(s.previous!);
  });

  it("does not count a stop obeyed to the tick as a loss let run, when fees push it past 1R net", () => {
    // Stopped exactly at the stop: -1R before costs. Fees worth 0.45R on top.
    const obeyed = Array.from({ length: 20 }, (_, i) => t(i + 2, i % 2 ? -1 : 2, i % 2 ? { fees: 45 } : {}));
    const s = edgeScore(obeyed, { now: NOW });
    expect(part(s, "losses").detail).toMatch(/stayed near the 1R planned/);
    expect(part(s, "losses").score).toBe(100);
  });

  /** The rule as it reads, trade by trade and slowly: opened soon after a loss, or after the day's losses in a row. */
  const afterLoss = (ts: TradeWithTags[], { reentryMinutes, lossStreakLimit }: typeof DEFAULT_GUARDRAILS): number[] => {
    const at = (iso: string | null) => new Date(iso!).getTime();
    const shut = ts.filter((x) => x.status === "closed" && x.initialStop != null).sort((a, b) => at(a.entryTime) - at(b.entryTime)).sort((a, b) => at(a.exitTime) - at(b.exitTime));
    const lost = (x: TradeWithTags) => x.exitPrice! < 100;
    return ts
      .filter((x) => {
        const soon = shut.some((l) => lost(l) && l !== x && at(x.entryTime) >= at(l.exitTime) && at(x.entryTime) - at(l.exitTime) <= reentryMinutes * 60_000);
        const day = shut.filter((y) => at(y.exitTime) <= at(x.entryTime) && dayKeyOfIso(y.exitTime) === dayKeyOfIso(x.entryTime));
        return soon || (day.length >= lossStreakLimit && day.slice(-lossStreakLimit).every(lost));
      })
      .map((x) => x.id)
      .sort((a, b) => a - b);
  };

  it("finds the same trades after a loss as reading the rule trade by trade, wherever the day begins", () => {
    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const was = process.env.TZ;
    let found = 0;
    try {
      // Both clock changes, on three continents: 23 and 25 hour days, and days that begin on another UTC date.
      for (const [tz, change] of [["UTC", "2026-03-29"], ["Europe/Prague", "2026-03-29"], ["Europe/Prague", "2026-10-25"], ["America/New_York", "2026-03-08"], ["America/New_York", "2026-11-01"], ["Pacific/Auckland", "2026-04-05"], ["Pacific/Auckland", "2026-09-27"]]) {
        process.env.TZ = tz;
        for (const n of [12, 60, 250]) {
          const from = new Date(`${change}T00:00:00Z`).getTime() - 3 * DAY;
          const trades = Array.from({ length: n }, (_, i) => {
            // On whole five minutes, so some open and close at the same instant.
            const at = from + Math.floor(random() * 6 * 288) * 300_000;
            const open = random() < 0.05;
            return trade({ id: i + 1, entryTime: new Date(at).toISOString(), exitTime: open ? null : new Date(at + Math.floor(random() * 60) * 300_000).toISOString(), status: open ? "open" : "closed", exitPrice: open ? null : random() < 0.7 ? 90 : 120, initialStop: random() < 0.1 ? null : 90 });
          });
          const rails = { ...DEFAULT_GUARDRAILS, reentryMinutes: 5, lossStreakLimit: 2 + (n % 3) };
          const got = part(edgeScore(trades, { now: from + 7 * DAY, rails }), "after-loss").tradeIds;
          expect(got.slice().sort((a, b) => a - b), `${tz} ${change}, ${n} trades`).toEqual(afterLoss(trades, rails));
          found += got.length;
        }
      }
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
    expect(found).toBeGreaterThan(100);
  });

  it("reads a journal four times as long about four times, not sixteen", () => {
    const reads = (n: number) => {
      let count = 0;
      const trades = Array.from({ length: n }, (_, i) => {
        const x = t(1 + (i % 25), i % 2 ? -1 : 2, {}, i % 20);
        const exitTime = x.exitTime;
        return Object.defineProperty(x, "exitTime", { get: () => (count++, exitTime) });
      });
      edgeScore(trades, { now: NOW });
      return count;
    };
    expect(reads(800) / reads(200)).toBeLessThan(5);
  });
});
