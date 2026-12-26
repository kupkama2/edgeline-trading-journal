import { expect, it } from "vitest";
import { deskOf, type DeskPx } from "../shared/propr-desk";
import type { PxPosition } from "../shared/propr-live";

const order = (orderId: string, over: object) => ({ orderId, base: "ETH", status: "open", type: "limit", side: "buy", positionSide: "long", quantity: "1", cumulativeQuantity: "0", triggerPrice: null, price: null, orderGroupId: null, ...over }) as unknown as DeskPx;
const stop = (id: string, price: string, group: string | null, quantity = "1") => order(id, { type: "stop_market", side: "sell", triggerPrice: price, orderGroupId: group, quantity, reduceOnly: true });
const position = (over: object = {}) => ({ positionId: "p1", base: "ETH", positionSide: "long", quantity: "1", entryPrice: "3000", markPrice: "3010", unrealizedPnl: "10", ...over }) as unknown as PxPosition;
const guards = (orders: DeskPx[], positions = [position()]) => Object.fromEntries(deskOf(positions, orders, () => "t1", () => "t1").orders.map((o) => [o.id, o.position]));

it("says which exits are a position's own, and leaves out those of an entry still waiting", () => {
  expect(guards([stop("own", "2900", "g1"), order("wait", { price: "2950", orderGroupId: "g2" }), stop("later", "2880", "g2")]))
    .toEqual({ own: "p1", wait: undefined, later: undefined });
});
it("gives every trade's exit to the position they share, and none to the other side", () => {
  const short = position({ positionId: "p2", positionSide: "short" });
  const cover = order("cover", { type: "stop_market", side: "buy", triggerPrice: "3100", reduceOnly: true });
  expect(guards([stop("a", "2900", null, "0.4"), stop("b", "2850", null, "0.6"), cover], [position(), short])).toEqual({ a: "p1", b: "p1", cover: "p2" });
});
it("preserves the venue bracket for a waiting entry with no tracked trade", () => {
  const orders = [order("a", {orderGroupId:"g"}), stop("s","90","g")];
  expect(deskOf([],orders,() => null,() => null).orders.map(o => o.groupId)).toEqual(["g","g"]);
});
