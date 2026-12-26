import { expect, it } from "vitest";
import { TradeRow } from "../client/src/components/call-sheet/propr";
import { queryClient } from "../client/src/lib/queryClient";
import type { LiveTrade } from "@shared/propr-live";

const trade = (id: string, x: Partial<LiveTrade> = {}): LiveTrade => ({ id, source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 2, risk: 10 }, leverage: 2, at: 1, posted: 1, plan: { entry: 100, stop: 95 }, state: "done", stop: 95, took: [], sends: [], n: 0, filledAt: 2, closedAt: 3, pnl: 4, ...x });
/** What the server answers the page's question with, parsed anew each time. */
const answer = (at: number, mark: number) => JSON.parse(JSON.stringify({ enabled: true, on: true, at, positions: [{ id: "P1", coin: "XYZ", side: "long", mark, pnl: mark - 10 }], trades: [trade("on", { state: "open", positionId: "P1", instrument: "XYZ" }), ...Array.from({ length: 300 }, (_, i) => trade(`old-${i}`))], paper: { "old-7": { entry: 100, state: "closed", r: 1 } } }));

it("draws a trade's row again only when the trade changed: the page's next answer keeps what is the same", () => {
  // The row is left when what it is given is the same as last time.
  expect((TradeRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
  // And it is: of two answers twenty seconds apart, only the price of what is on differs, and every other trade is the very object it was.
  const key = ["/api/call-sheet/propr/live", "rows-test"];
  queryClient.setQueryData(key, answer(1000, 11));
  const was = queryClient.getQueryData<ReturnType<typeof answer>>(key);
  queryClient.setQueryData(key, answer(21_000, 12));
  const now = queryClient.getQueryData<ReturnType<typeof answer>>(key);
  expect(now).not.toBe(was);
  expect(now.at).toBe(21_000);
  expect(now.positions[0]).not.toBe(was.positions[0]);
  expect(now.trades.filter((t: LiveTrade, i: number) => t !== was.trades[i])).toEqual([]);
  expect(now.paper["old-7"]).toBe(was.paper["old-7"]);
  queryClient.removeQueries({ queryKey: key });
});
