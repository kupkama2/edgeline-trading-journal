import { describe, expect, it } from "vitest";
import type { Row } from "../client/src/lib/home-trade";
import { inOrder, nextSort, readSort, sortRows, valueOf, type SortBy } from "../client/src/lib/sort-rows";

const row = (key: string, x: Partial<Row> & { opened?: number } = {}): Row => ({ key, market: key, side: "long", source: "Propr", price: 100, size: 1, stop: 90, href: "/", ...x });
const keys = (rows: Row[], by: SortBy, desc: boolean, partial = false) => sortRows(rows, { by, desc }, partial).map((r) => r.key).join(" ");

describe("Home's lists in the order picked", () => {
  it("compares size in dollars, with the point value and every account and order in it", () => {
    const btc = row("BTC", { price: 90000, size: 0.01 });
    const vvv = row("VVV", { price: 3, size: 200 });
    const nq = row("NQ", { price: 20000, size: 1, multiplier: 2 });
    const both = row("ETH", { size: null, places: [row("a", { price: 3000, size: 1 }), row("b", { price: 3000, size: 2 })] });
    const ladder = row("SOL", { size: 1, entries: [row("c", { price: 100, size: 5 }), row("d", { price: 90, size: 5 })] });
    expect([btc, vvv, nq, both, ladder].map(valueOf)).toEqual([900, 600, 40000, 9000, 950]);
    expect(keys([vvv, ladder, btc, nq, both], "size", true)).toBe("NQ ETH SOL BTC VVV");
  });

  it("leaves what has no figure last, whichever way it is turned", () => {
    const rows = [row("none", { pnl: null }), row("won", { pnl: 50 }), row("lost", { pnl: -20 })];
    expect(keys(rows, "pnl", true)).toBe("won lost none");
    expect(keys(rows, "pnl", false)).toBe("lost won none");
    expect(valueOf(row("x", { places: [row("a"), row("b", { size: null })] }))).toBeNull();
  });

  it("counts a trade without a stop as the most risk, unless an account did not answer", () => {
    const rows = [row("small", { size: 1 }), row("bare", { stop: null }), row("big", { size: 9 }), row("locked", { stop: 110 })];
    expect(keys(rows, "risk", true)).toBe("bare big small locked");
    expect(keys(rows, "risk", true, true)).toBe("big small locked bare");
  });

  it("puts the nearest entry, the oldest trade and the first letter where they belong", () => {
    expect(keys([row("far", { mark: 150 }), row("near", { mark: 101 })], "entry", false)).toBe("near far");
    expect(keys([row("old", { opened: 1 }), row("new", { opened: 9 }), row("unknown")], "opened", true)).toBe("new old unknown");
    expect(keys([row("ZEC"), row("BTC")], "market", false)).toBe("BTC ZEC");
  });

  it("changes neither the list it was given nor the order of equals", () => {
    const rows = [row("b"), row("a")];
    expect(sortRows(rows, null)).toBe(rows);
    expect(keys(rows, "size", true)).toBe("b a");
    expect(rows.map((r) => r.key)).toEqual(["b", "a"]);
  });

  it("turns when picked again, and reads back only what it knows", () => {
    expect(nextSort(null, "risk")).toEqual({ by: "risk", desc: true });
    expect(nextSort({ by: "risk", desc: true }, "risk")).toEqual({ by: "risk", desc: false });
    expect(nextSort({ by: "risk", desc: true }, "market")).toEqual({ by: "market", desc: false });
    expect(readSort('{"by":"pnl","desc":true}', ["pnl"])).toEqual({ by: "pnl", desc: true });
    for (const bad of [null, "x", '{"by":"pnl"}', '{"by":"entry","desc":true}']) expect(readSort(bad, ["pnl"])).toBeNull();
  });

  it("keeps an order from before, with what is new after it", () => {
    expect(inOrder([row("new"), row("a"), row("b")], ["b", "a"]).map((r) => r.key)).toEqual(["b", "a", "new"]);
  });
});
