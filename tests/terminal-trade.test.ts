import { afterEach, expect, it } from "vitest";
import { beside, handTrade, handedTrade, ownLines, type TradeView } from "../client/src/lib/terminal-trade";

const line = (price: number, title: string) => ({ price, title, color: "#fff", keep: true });
const short: TradeView = {
  key: "p-1", side: "short", source: "Propr · Auto",
  position: { from: 1, entry: 820, stop: 865, target: 735 },
  levels: [line(820, "Entry"), line(865, "SL"), line(735, "TP")],
};
afterEach(() => handTrade(null));

it("keeps the trade a chart hands over until it is cleared", () => {
  const t = { ...short, symbol: "ZEC", feed: "hyperliquid" as const, tf: "4h", frame: "full" as const };
  handTrade(t);
  expect(handedTrade()).toBe(t);
  handTrade(null);
  expect(handedTrade()).toBeNull();
});
it("draws a stop at the entry as one line", () => {
  const position = { from: 1, entry: 820, stop: 820, target: 735 };
  const levels = [line(820, "Entry"), line(820, "SL"), line(735, "TP")];
  expect(ownLines(levels, position).map((l) => l.label)).toEqual(["Entry · BE", "TP"]);
  expect(ownLines(levels, null).map((l) => l.label)).toEqual(["Entry", "SL", "TP"]);
});
it("adds the whole trade where the Terminal draws nothing of it", () => {
  const got = beside(short, [], []);
  expect(got.lines.map((l) => l.price)).toEqual([820, 865, 735]);
  expect(got.position).toBe(short.position);
  // Read only: none of them can be dragged into an order.
  expect(got.lines.every((l) => l.field === undefined)).toBe(true);
});
it("leaves out what the Terminal draws itself", () => {
  const got = beside(short, [{ price: 865 }], [{ side: "short", entry: 820 }]);
  expect(got.lines.map((l) => l.price)).toEqual([820, 735]);
  expect(got.position).toBeNull();
  // Another trade at the same entry, the other way, is not this one.
  expect(beside(short, [], [{ side: "long", entry: 820 }]).position).toBe(short.position);
});
