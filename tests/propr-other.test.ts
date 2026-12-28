import { describe, expect, it } from "vitest";
import { voidOf } from "../shared/pilot";
import type { CoachTrade } from "../shared/call-sheet-view";
import type { PilotBar } from "../shared/pilot";
import type { PilotLevel } from "../shared/pilot-levels";
import { clearCall, proprJudge, type ProprMarket } from "../shared/propr";
import { contractRoll, gapOf, levelCall, otherMarket, shiftCall } from "../shared/propr-other";

// Made-up coach and prices. A Monday, New York open.
const NOW = Date.parse("2026-03-02T16:00:00Z");
const SEC = NOW / 1000;
const flat = (n: number, base: number, end = SEC): PilotBar[] => Array.from({ length: n }, (_, i) => ({ t: end - (n - i) * 300, o: base, h: base + 2, l: base - 2, c: base }));

describe("propr beside crypto", () => {
  it("knows which market a symbol is traded on", () => {
    expect(["XAU", "WTI", "EURUSD", "SPX", "ES", "MNQ", "NVDA", "BTC", "EURJPY"].map((k) => otherMarket(k)?.coin ?? null)).toEqual(["xyz:GOLD", "xyz:CL", "xyz:EUR", "xyz:SP500", "xyz:SP500", "xyz:XYZ100", "xyz:NVDA", null, null]);
  });
  it("reads the future's gap from the same minutes, and not when it is closed, jumping, or changing contract", () => {
    const perp = flat(40, 7000);
    expect(gapOf(flat(40, 7015.5, SEC - 900), perp, NOW)).toBe(15.5);
    expect(gapOf(flat(40, 7015, SEC - 4 * 3600), perp, NOW)).toBeNull();
    expect(gapOf(flat(40, 7015).map((b, i) => (i === 38 ? { ...b, c: 7030 } : b)), perp, NOW)).toBeNull();
    expect(["2026-03-11", "2026-03-12", "2026-03-23", "2026-03-24", "2026-04-15"].map((d) => contractRoll(Date.parse(`${d}T12:00:00Z`)))).toEqual([false, true, true, false, false]);
  });
  it("moves every price of a call by the gap", () => {
    const c = { id: "a", source: "x", instrument: "ES", status: "open", entry: 7015, stop: 7000, target: null, targets: [7100, 7200], events: [{ at: "2026-03-02T10:00:00Z", kind: "stop", price: 7010 }, { at: "2026-03-02T11:00:00Z", kind: "close" }] } as CoachTrade;
    expect(shiftCall(c, 15)).toMatchObject({ entry: 7000, stop: 6985, target: null, targets: [7085, 7185], events: [{ price: 6995 }, { kind: "close" }] });
    expect(shiftCall(c, 0)).toBe(c);
    // The price that ends a two-step plan is read in his own prices and moved, or there is none.
    const two = { ...c, side: "long", entry: 7015, firstPrice: 6990, firstDir: "below", trigger: "only if it dips before taking out 7,100" } as CoachTrade;
    expect(voidOf(shiftCall(two, 15))).toEqual({ price: 7085, dir: "above" });
    expect(voidOf(shiftCall({ ...two, trigger: "only if it dips before breaking 7,010" } as CoachTrade, 100))).toBeNull();
  });
  it("refuses another market's price, a stop inside the fees, and one past the margin", () => {
    const m: ProprMarket = { coin: "xyz:GOLD", szDecimals: 3, mid: 3000, leverage: 8, other: { fee: 0.00075 } };
    const judge = (entry: number, stop: number) => proprJudge({ id: "g", source: "x", instrument: "XAU", status: "planned", side: "long", entry, stop, postedAt: new Date(NOW).toISOString() }, m, 25_000, { openRisk: 0, margin: 0, day: 0, sides: new Map() }, NOW);
    expect(judge(2990, 2960).ticket!.risk).toBeLessThanOrEqual(12.5);
    expect(judge(2000, 1950).why).toBe("its price is not this market's");
    expect(judge(2990, 2987).why).toBe("the stop is nearer than the fees");
    expect(judge(2990, 2600).why).toBe("the stop is past where Propr closes it");
  });
  it("risks a crypto trade's share on a clear call, a small one on a low timeframe or when something is missing or worked out", () => {
    const m: ProprMarket = { coin: "xyz:NVDA", szDecimals: 3, mid: 130, leverage: 4, other: { fee: 0.00075 } };
    const c = (x: Partial<CoachTrade> = {}) => ({ id: "n", source: "x", instrument: "NVDA", status: "planned", side: "long", entry: 130, stop: 118, target: 170, tf: "1D swing", postedAt: new Date(NOW).toISOString(), ...x }) as CoachTrade;
    const risk = (x: Partial<CoachTrade> = {}, margin = 0, scale = 1) => Math.round(proprJudge(c(x), m, 25_000, { openRisk: 0, margin, day: 0, sides: new Map() }, NOW, scale).ticket!.risk * 10) / 10;
    expect(risk()).toBe(100);
    expect(risk({}, 0, 0.5)).toBe(50);
    expect(risk({ inferred: ["expiresAt"] })).toBe(100);
    for (const x of [{ target: undefined }, { tf: "15m" }] as Partial<CoachTrade>[]) expect(risk(x)).toBe(12.5);
    for (const which of ["entry", "stop", "target", "trigger", "tf"]) expect(risk({ inferred: [which] })).toBeCloseTo(6.2, 0);
    expect(["1h", "4h", "H4", "8h", "12h", "1d", "2d", "1w", "swing", "Daily"].map((tf) => clearCall(c({ tf })))).toEqual(Array(10).fill(true));
    expect(["1m", "3m", "5m", "15m", "30m", "M15", "15m/1h", "15 min", "LTF", "scalp", "intraday"].map((tf) => clearCall(c({ tf })))).toEqual(Array(11).fill(false));
    // Not said: told by the stop.
    expect([128, 128.6, 128.8].map((stop) => clearCall(c({ tf: undefined, stop })))).toEqual([true, true, false]);
    expect(clearCall(c({ id: "me:1" }))).toBe(false);
    // A near stop needs more margin than there is at that size: small, not refused. Refused when that does not fit either.
    expect(risk({ tf: "1h", stop: 129.4 }, 10_000)).toBe(12.5);
    expect(risk({}, 12_300)).toBe(12.5);
    expect(proprJudge(c(), m, 25_000, { openRisk: 0, margin: 12_490, day: 0, sides: new Map() }, NOW).why).toBe("needs too much margin");
  });
  it("offers a box only near price, holds it while it runs, and trails its stop", () => {
    const l: PilotLevel = { source: "x", instrument: "ES", price: 6995, priceHigh: 7000, date: "2026-03-02", at: SEC, box: true };
    const before = flat(30, 6992);
    const at = (mid: number, bars = before, running = false, now = NOW) => levelCall("lv:limit:x", "limit", l, 15, bars, SEC, mid, now, running);
    // Its price is 6980 to 6985 on the perp.
    expect(at(6992, [...before, { t: SEC, o: 6992, h: 6993, l: 6990, c: 6991 }])).toMatchObject({ side: "long", status: "planned", entry: 6985 });
    const far = [...before, { t: SEC, o: 7030, h: 7031, l: 7029, c: 7030 }];
    expect(at(7030, far)).toBeNull();
    expect(at(7030, far, true)!.status).toBe("planned");
    expect(at(7080, far, true)!.status).toBe("closed");
    const ran = [...before, { t: SEC, o: 6992, h: 6993, l: 6984, c: 6990 }, { t: SEC + 300, o: 6990, h: 7010, l: 6989, c: 7009 }];
    const c = at(7009, ran, true, NOW + 600_000)!;
    expect(c.status).toBe("open");
    expect(c.stop).toBe(6985);
    expect(c.stopInitial).toBeLessThan(6980);
  });
});
