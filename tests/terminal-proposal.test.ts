import { describe, expect, it } from "vitest";
import { checkProposal, proposalLines, proposalRequests, type Proposal } from "../shared/terminal-proposal";

/** A long and a short together, one filling cancels the other; and a short placed if the long fails. */
const oco: Proposal = {
  coin: "BTC",
  orders: [
    { side: "long", entry: 95_000, stop: 94_000, target: 99_000 },
    { side: "short", entry: 101_000, stop: 102_000 },
  ],
  rules: [
    { if: [{ order: 0, on: "filled" }], then: [{ cancel_order: 1 }] },
    { if: [{ order: 1, on: "filled" }], then: [{ cancel_order: 0 }] },
    { if: [{ order: 0, on: "loss" }], then: [{ place: { side: "short", entry: 93_500, stop: 94_500 } }] },
  ],
};

describe("what the chat proposes", () => {
  it("is shown one line per order and per rule", () => {
    expect(proposalLines(oco)).toEqual([
      "BTC long 95,000 stop 94,000 target 99,000",
      "BTC short 101,000 stop 102,000",
      "BTC if long 95,000 fills → cancel short 101,000",
      "BTC if short 101,000 fills → cancel long 95,000",
      "BTC if long 95,000 fails → place short 93,500 stop 94,500",
    ]);
  });

  it("is armed as exactly that, with his account and risk, never the model's", () => {
    const [req] = proposalRequests(oco, { account: "HL", risk: 100 });
    expect(req).toMatchObject({ kind: "when", coin: "BTC", rules: [{ if: [{ trade: { order: 0 }, on: "filled" }], then: [{ cancel: { order: 1 } }] }, expect.anything(), { then: [{ place: { long: false, entry: 93_500, risk: 100, account: "HL" } }] }] });
    expect((req as any).orders.map((o: any) => [o.long, o.entry, o.risk])).toEqual([
      [true, 95_000, 100],
      [false, 101_000, 100],
    ]);
  });

  it("pulls a waiting order if price gets there first", () => {
    const p: Proposal = { coin: "ETH", orders: [], rules: [{ if: [{ price: 3200 }, { at: "2026-12-14T08:00:00Z" }], then: [{ cancel_trade: 42 }] }] };
    expect(checkProposal(p)).toEqual([]);
    expect(proposalLines(p)).toEqual(["ETH if 3,200 or 08:00 UTC → cancel trade 42"]);
    expect(proposalRequests(p, { account: "HL", risk: 50 })[0]).toMatchObject({ rules: [{ if: [{ price: 3200 }, { at: "2026-12-14T08:00:00.000Z" }], then: [{ cancel: 42 }] }] });
  });

  it("is refused in words the model can fix", () => {
    expect(checkProposal({ coin: "BTC", orders: [{ side: "long", entry: 95_000, stop: 96_000 }], rules: [{ if: [{ order: 3, on: "filled" }], then: [{ cancel_order: 0 }] }] })).toEqual([
      "Order 0: the stop is on the wrong side for a long.",
      "Rule 0: there is no order 3.",
    ]);
    expect(checkProposal({ coin: "BTC", orders: [], rules: [] })).toEqual(["There is nothing to set up."]);
  });

  it("can peg an order to the VWAP", () => {
    const p: Proposal = { coin: "BTC", orders: [], rules: [], peg: { side: "long", vwap: "day", stop_distance: 800 } };
    expect(proposalLines(p)).toEqual(["BTC long on VWAP, stop 800 away"]);
    expect(proposalRequests(p, { account: "HL", risk: 100 })).toEqual([{ kind: "pegged_order", account: "HL", coin: "BTC", long: true, risk: 100, source: { vwap: "day" }, stopOff: 800, targetOff: null }]);
  });
});
