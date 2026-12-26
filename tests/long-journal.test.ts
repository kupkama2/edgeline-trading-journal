import { QueryClientProvider } from "@tanstack/react-query";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProgression } from "../client/src/components/xp";
import { ChapterProvider } from "../client/src/lib/chapters";
import { queryClient } from "../client/src/lib/queryClient";
import { shownTrades } from "../client/src/lib/data";
import { CURRENT, type Chapter, type ChapterView } from "../shared/chapters";
import { journalHealth, staleAfterMs } from "../shared/health";
import { sizedTrades, sizingReport } from "../shared/sizing-edge";
import { computeProgression, progressionOf } from "../shared/xp";
import type { DailyNote, TradeWithTags, WeeklyReview } from "../shared/schema";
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
    const styleId = pick([null, 1, 2, 3]);
    // Each style holds for its own length of time, so one style's norm is wrong for any other.
    const hold = { none: 20, 1: 0.1, 2: 5, 3: 45 }[styleId ?? "none"]! * DAY * (0.5 + rnd());
    const stop = 90 + Math.floor(rnd() * 8);
    return trade({
      id: i + 1,
      symbol: pick(["BTC", "ETH", "SOL", "NQ", "ES"]),
      styleId,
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

/**
 * The level chip and its toaster share one progression. It is kept only for the very lists and the day it was worked
 * out on: anything else gets its own answer, never the kept one.
 */
describe("the kept progression", () => {
  afterEach(() => {
    queryClient.clear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const today = new Date(2026, 7, 6, 10);
  const note = (day: string): DailyNote =>
    ({ id: 1, day, body: "Solid morning, sat out the chop after 11. Tomorrow: only A-setups.", updatedAt: "" }) as DailyNote;
  const review = { id: 1, weekStart: "2026-08-03", plans: null, insights: null, submittedAt: "" } as WeeklyReview;
  const written = (id: number) => trade({ id, rationale: "plan", exitReason: "target", exitPrice: 130 });
  const bare = (id: number) => trade({ id, rationale: null, initialStop: null, status: "open" });

  it("is worked out once for the same lists on the same day", () => {
    const trades = [written(1)];
    const notes = [note("2026-08-05")];
    const reviews = [review];
    const first = progressionOf(trades, notes, reviews, today);
    expect(first).toEqual(computeProgression(trades, notes, reviews, today));
    expect(progressionOf(trades, notes, reviews, today)).toBe(first);
    expect(progressionOf(trades, notes, reviews, new Date(2026, 7, 6, 23, 59))).toBe(first);
  });

  it("is worked out again when any of the three lists changes", () => {
    const trades = [written(1)];
    const notes = [note("2026-08-05")];
    const reviews = [review];
    const first = progressionOf(trades, notes, reviews, today);

    const moreTrades = [...trades, written(2)];
    const a = progressionOf(moreTrades, notes, reviews, today);
    expect(a).toEqual(computeProgression(moreTrades, notes, reviews, today));
    expect(a.level.totalXp).toBeGreaterThan(first.level.totalXp);

    const noNotes: DailyNote[] = [];
    const b = progressionOf(moreTrades, noNotes, reviews, today);
    expect(b).toEqual(computeProgression(moreTrades, noNotes, reviews, today));
    expect(b.level.totalXp).toBeLessThan(a.level.totalXp);

    const noReviews: WeeklyReview[] = [];
    const c = progressionOf(moreTrades, noNotes, noReviews, today);
    expect(c).toEqual(computeProgression(moreTrades, noNotes, noReviews, today));
    expect(c.level.totalXp).toBeLessThan(b.level.totalXp);
  });

  it("is worked out again for another list of the same length", () => {
    const notes = [note("2026-08-05")];
    const reviews = [review];
    const one = [written(1)];
    const other = [bare(1)];
    const first = progressionOf(one, notes, reviews, today);
    const second = progressionOf(other, notes, reviews, today);
    expect(second).toEqual(computeProgression(other, notes, reviews, today));
    expect(second.level.totalXp).toBeLessThan(first.level.totalXp);
    // And back: the first list is no longer the kept one, and still gets its own answer.
    expect(progressionOf(one, notes, reviews, today)).toEqual(first);
  });

  /** The day is the trader's own, wherever the test runs: a day by the clock in London is the same thing only there. */
  it.each(["UTC", "America/New_York", "Asia/Tokyo"])("is worked out again on a new day, and only then, in %s", (zone) => {
    vi.stubEnv("TZ", zone);
    const trades = [written(1)];
    const notes = [note("2026-08-06")];
    const reviews = [review];
    const first = progressionOf(trades, notes, reviews, new Date(2026, 7, 6, 0, 10));
    expect(first.streak.todayDone).toBe(true);
    const late = new Date(2026, 7, 6, 23, 50);
    expect(progressionOf(trades, notes, reviews, late)).toBe(first);
    // Twenty minutes on, past midnight, the same lists say something else: today is not written up yet.
    const next = new Date(2026, 7, 7, 0, 10);
    expect(next.getTime() - late.getTime()).toBe(20 * 60_000);
    const second = progressionOf(trades, notes, reviews, next);
    expect(second).toEqual(computeProgression(trades, notes, reviews, next));
    expect(second.streak.todayDone).toBe(false);
  });

  /** Read the way the header's chip, the toaster and the Stats card read it: each through the hook, side by side. */
  const readers = (all: TradeWithTags[], chapters: Chapter[], n = 3) => {
    const seen: ReturnType<typeof useProgression>[] = [];
    const Reader = () => (seen.push(useProgression()), null);
    queryClient.setQueryData(["/api/trades"], all);
    queryClient.setQueryData(["/api/chapters"], chapters);
    queryClient.setQueryData(["/api/daily-notes"], [note("2026-08-05")]);
    queryClient.setQueryData(["/api/weekly-reviews"], [review]);
    const each = Array.from({ length: n }, (_, key) => createElement(Reader, { key }));
    renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(ChapterProvider, null, each)));
    return seen;
  };

  it("is one for every component on the page, with and without a fresh start", () => {
    vi.stubGlobal("React", React);
    const all = [written(1), { ...written(2), entryTime: "2026-08-05T09:30:00.000Z" }];
    const fresh = [{ id: 1, startedAt: "2026-08-04T00:00:00.000Z", name: null }] as Chapter[];
    const both = readers(all, []);
    const since = readers(all, fresh);
    for (const seen of [both, since]) {
      expect(seen).toHaveLength(3);
      for (const p of seen) expect(p.events).toBe(seen[0].events);
    }
    const ids = (p: { events: { id: string }[] }) => [...new Set(p.events.map((e) => e.id.split(":")[0]))];
    expect(ids(both[0])).toEqual(["1", "2", "day", "week"]);
    expect(ids(since[0])).toEqual(["2", "day", "week"]);
    // A changed journal reaches all of them.
    const changed = readers([...all, { ...written(3), entryTime: "2026-08-06T09:30:00.000Z" }], fresh);
    for (const p of changed) expect(ids(p)).toEqual(["2", "3", "day", "week"]);
  });

  it("follows the chapter asked for, and is a copy of the journal's own list", () => {
    const all = [written(1), { ...written(2), entryTime: "2026-08-05T09:30:00.000Z" }];
    const fresh = [{ id: 1, startedAt: "2026-08-04T00:00:00.000Z", name: null }] as Chapter[];
    const views: ChapterView[] = [CURRENT, { kind: "chapter", id: 0 }, { kind: "all" }, CURRENT];
    expect(views.map((v) => shownTrades(all, fresh, v).map((t) => t.id))).toEqual([[2], [1], [1, 2], [2]]);
    expect(shownTrades(all, [], CURRENT)).not.toBe(all);
  });
});
