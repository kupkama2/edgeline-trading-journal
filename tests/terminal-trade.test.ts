import { afterEach, expect, it } from "vitest";
import { tradeView, viewOf, type Row } from "../client/src/lib/home-trade";
import { guestScale } from "../client/src/lib/position-frame";
import { beside, handTrade, handedTrade, ownLines, type TradeView } from "../client/src/lib/terminal-trade";

const line = (price: number, title: string) => ({ price, title, color: "#fff", keep: true });
const short: TradeView = {
  key: "p-1", side: "short", source: "Propr · Auto",
  parts: [{ entry: 820, stop: 865 }],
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
  expect(got.position).toMatchObject(short.position!);
  // Read only: none of them can be dragged into an order.
  expect(got.lines.every((l) => !("field" in l))).toBe(true);
});
it("leaves out what the Terminal draws itself", () => {
  expect(beside(short, [{ price: 865 }], []).lines.map((l) => l.price)).toEqual([820, 735]);
  expect(beside(short, [], [{ side: "short", entry: 820, stop: 865 }])).toEqual({ lines: [], position: null });
  // On two accounts, one of them drawn here: the average of both is not drawn over it.
  const both = { ...short, parts: [{ entry: 820.4, stop: 865 }, { entry: 819.6, stop: 865 }] };
  expect(beside(both, [], [{ side: "short", entry: 819.6, stop: 865 }]).position).toBeNull();
  // Another trade at the same entry, the other way or with its own stop, is not this one.
  expect(beside(short, [], [{ side: "long", entry: 820, stop: 865 }]).position).not.toBeNull();
  expect(beside(short, [], [{ side: "short", entry: 820, stop: 840 }]).position).not.toBeNull();
});

const row = (x: Partial<Row>): Row => ({ key: "p-1", refs: ["a"], market: "ZEC", side: "short", source: "Propr · Auto", price: 820, stop: 865, target: 735, size: 2, href: "/calls/propr", ...x });
it("follows its own row: another trade on the market is not it, and a moved stop shows", () => {
  const was = { key: "p-1", refs: ["a"] };
  const other = row({ key: "p-2", refs: ["b"], price: 700, stop: 750 });
  expect(viewOf(was, [other, row({})], [], [])).toMatchObject({ key: "p-1", stale: false, position: { entry: 820, stop: 865 } });
  expect(viewOf(was, [other, row({ stop: 840 })], [], [])?.position?.stop).toBe(840);
  expect(viewOf(was, [other], [], [])).toBeNull();
});
it("follows a waiting trade to its position when it fills", () => {
  const plan = row({ key: "plan", pending: true });
  const was = tradeView(plan, true);
  expect(was.position?.ahead).toBe(true);
  expect(viewOf(was, [], [plan], [])?.position?.ahead).toBe(true);
  expect(viewOf(was, [row({})], [], [])).toMatchObject({ key: "p-1", position: { ahead: false } });
});
it("keeps the chart's own prices when the row changes its market", () => {
  const x = { side: "long", price: 6000, stop: 5980, target: 6100 };
  const was = tradeView(row({ ...x, key: "plan", market: "xyz:SP500", pending: true }), true);
  const filled = row({ ...x, market: "ES", gap: 42 });
  const now = viewOf(was, [filled], [], [])!;
  expect(now).toMatchObject({ market: "xyz:SP500", position: { entry: 6000, stop: 5980, target: 6100 }, parts: [{ entry: 6000, stop: 5980 }] });
  expect(now.levels.map((l) => l.price)).toEqual([6000, 5980, 6100]);
  // And on: asked again from there, still the same.
  expect(viewOf(now, [filled], [], [])?.position?.stop).toBe(5980);
  // Opened on the future's chart it stays in the future's prices.
  expect(viewOf(tradeView(filled, false), [filled], [], [])?.position?.stop).toBe(6022);
});
it("knows the Terminal's own box while its stop is being moved", () => {
  const moving = { side: "short", entry: 820, stop: 850, was: { entry: 820, stop: 865 } };
  expect(beside(short, [], [moving]).position).toBeNull();
});
it("says when an account it is on did not answer", () => {
  const was = { key: "p-1", refs: ["a"] };
  expect(viewOf(was, [row({})], [], ["Propr"])?.stale).toBe(true);
  expect(viewOf(was, [row({})], [], ["Journal"])?.stale).toBe(false);
  const places = [row({}), row({ key: "journal-5", refs: ["journal:5"], source: "Main · Journal" })];
  expect(viewOf(was, [row({ places, source: "Propr + Main" })], [], ["Journal"])?.stale).toBe(true);
});
it("draws a coach's future in the chart's prices", () => {
  const v = tradeView(row({ gap: 10 }), false);
  expect(v.position).toMatchObject({ entry: 830, stop: 875, target: 745 });
  expect(v.parts).toEqual([{ entry: 830, stop: 875 }]);
});
it("draws each account's own lines, named where they differ, and the box of the one the row shows", () => {
  const places = [row({ price: 820, initialRisk: 90 }), row({ key: "journal-5", source: "Hyperliquid · Journal", price: 812, stop: 850, size: 4, initialRisk: 100 })];
  const v = tradeView(row({ places, lead: "journal-5", price: 812, stop: 850, size: 6, initialRisk: 100, source: "Propr + Hyperliquid" }), false);
  expect(v.levels.map((l) => [l.title, l.price])).toEqual([["Entry · Propr", 820], ["SL · Propr", 865], ["TP", 735], ["Entry · Hyperliquid", 812], ["SL · Hyperliquid", 850]]);
  expect(v.position).toMatchObject({ entry: 812, stop: 850, riskUnit: 25 });
  expect(tradeView(row({ places: [places[0], { ...places[1], source: "Hyperliquid Coaches" }] }), false).levels.at(-1)?.title).toBe("SL · Coaches");
  const titles = (...x: Partial<Row>[]) => tradeView(row({ places: x.map((p, i) => row({ key: `${i}`, ...p })) }), false).levels.map((l) => l.title);
  expect(titles({ stop: 820 }, { source: "Ownit", price: 812, stop: 812 })).toEqual(["Entry · BE · Propr", "TP", "Entry · BE · Ownit"]);
  expect(titles({ stop: 820 }, { source: "Ownit", stop: 820 })).toEqual(["Entry · BE", "TP"]);
  // Two positions on one account are told apart too.
  expect(titles({}, { source: "Propr · Manual", stop: 850 })).toEqual(["Entry", "SL · Propr · Auto", "TP", "SL · Propr · Manual"]);
  expect(titles({}, { stop: 850 })).toEqual(["Entry", "SL · Propr · Auto 1", "TP", "SL · Propr · Auto 2"]);
  // One without a stop: whose the other is, is said.
  expect(tradeView(row({ places: [places[0], { ...places[1], price: 820, stop: null }] }), false).levels.map((l) => l.title)).toEqual(["Entry", "SL · Propr", "TP"]);
});
it("draws an account that quotes the market itself in the future's prices", () => {
  const places = [row({ market: "ES", gap: 42, side: "long", price: 6000, stop: 5980, target: 6100 }), row({ key: "b", market: "xyz:SP500", source: "Hyperliquid", side: "long", price: 6005, stop: 5980, target: 6100 })];
  const v = tradeView(row({ market: "ES", gap: 42, places }), false);
  expect(v.levels.map((l) => l.price)).toEqual([6042, 6022, 6142, 6047]);
  // Carried to the market's own chart and back.
  expect(viewOf({ ...v, market: "xyz:SP500", gap: undefined }, [row({ market: "ES", gap: 42, places })], [], [])?.levels.map((l) => l.price)).toEqual([6000, 5980, 6100, 6005]);
});

it("frames the trade, not the chart's own far orders, and keeps a changed one in view", () => {
  const plan = { entry: 820, stop: 865, target: 735 };
  const own = beside(short, [], []).lines;
  const alone = guestScale(780, 830, plan, "full", own);
  expect(guestScale(780, 830, plan, "full", [...own, { price: 400, label: "entry" }])).toEqual(alone);
  expect(guestScale(780, 830, plan, "risk", [...own, { price: 950, label: "stop", changed: true }]).maxValue).toBe(950);
  expect(guestScale(780, 830, plan, "price", [...own, { price: 850, label: "target" }]).maxValue).toBe(850);
});
