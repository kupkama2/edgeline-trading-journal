import { describe, expect, it } from "vitest";
import { journalHealth, staleAfterMs } from "../shared/health";
import { sizedTrades, sizingReport } from "../shared/sizing-edge";
import { trade } from "./helpers";

/**
 * A long journal gets the same answers, without the work growing faster than the journal.
 *
 * Two sums went through the whole list once for each trade they were about: how long a style holds, for every open
 * trade; and which symbol a trade is, for every trade in a size bucket. Each is now worked out once. These hold the
 * answers to what the plain way gives, on journals made at random.
 */
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 8, 8, 12);
let seed = 11;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];

function journal(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const entry = NOW - Math.floor(rnd() * 400 * DAY);
    const open = rnd() < 0.08;
    const hold = pick([0.02, 0.2, 1, 3, 9, 30]) * DAY * (0.5 + rnd());
    const stop = 90 + Math.floor(rnd() * 8);
    return trade({
      id: i + 1,
      symbol: pick(["BTC", "ETH", "SOL", "NQ", "ES"]),
      styleId: pick([null, 1, 2, 3]),
      account: "HL Main",
      status: open ? "open" : "closed",
      entryTime: new Date(entry).toISOString(),
      exitTime: open ? null : new Date(entry + hold).toISOString(),
      exitPrice: open ? null : 95 + Math.floor(rnd() * 30),
      initialStop: rnd() < 0.05 ? null : stop,
      size: 1 + Math.floor(rnd() * 9),
      exitReason: "target",
      mae: 1,
      mfe: 1,
    });
  });
}

describe("a long journal", () => {
  it("flags the same stale open trades as asking each one's style afresh", () => {
    for (const n of [0, 7, 60, 400]) {
      const trades = journal(n);
      const stale = journalHealth(trades, NOW).find((i) => i.kind === "stale-open")?.trades.map((t) => t.id) ?? [];
      const plain = trades
        .filter((t) => t.status === "open" && !t.scalp && NOW - new Date(t.entryTime).getTime() > staleAfterMs(trades, t.styleId))
        .sort((a, b) => b.entryTime.localeCompare(a.entryTime))
        .map((t) => t.id);
      expect(stale).toEqual(plain);
      if (n === 400) expect(stale.length).toBeGreaterThan(0);
    }
  });

  it("names the same symbol for each size bucket as finding every trade in the list", () => {
    for (const n of [12, 90, 500]) {
      const trades = journal(n);
      const rep = sizingReport(trades);
      if (!rep.confounds) continue;
      const rows = sizedTrades(trades);
      const plain = rep.buckets.map((b) => {
        const tally = new Map<string, number>();
        for (const id of b.tradeIds) {
          const sym = rows.find((x) => x.id === id)?.symbol;
          if (sym) tally.set(sym, (tally.get(sym) ?? 0) + 1);
        }
        let top = { symbol: "", n: 0 };
        tally.forEach((count, symbol) => {
          if (count > top.n) top = { symbol, n: count };
        });
        return { index: b.index, symbol: top.symbol, share: b.trades ? top.n / b.trades : 0 };
      });
      expect(rep.confounds.dominant).toEqual(plain);
    }
    expect(sizingReport(journal(500)).confounds).toBeTruthy();
  });
});
